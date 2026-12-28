import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import type { NextFields, Project } from '@shared/types';
import { ActionBar, Button, IconButton } from './actions';
import type { NextChange, NextWindow } from './hooks/use-next-change';
import type { GuardWindow } from './hooks/window-guards';
import { IconClose } from './icons';
import { Modal } from './modal';
import {
  blockingCandidates,
  hasNextDetails,
  NEXT_CHOICES,
  nextIndicator,
} from './panes/projects-parts/data';
import './new-project-modal.css';
import './next-modal.css';

/** Says who or what moves a project next, why, and which projects block it. */
export function NextModal(props: {
  request: NextWindow;
  projects: () => readonly Project[];
  onSave: NextChange['saveNext'];
  onClose: () => void;
  guardWindow: GuardWindow;
}) {
  // One window per request: it never changes while the window is open.
  const { project, seen, choice: firstChoice } = props.request;
  const [choice, setChoice] = createSignal(firstChoice);
  const [reason, setReason] = createSignal(seen.nextReason ?? '');
  const [blockers, setBlockers] = createSignal<readonly string[]>(seen.nextBlockedBy);
  const [changedTo, setChangedTo] = createSignal(props.request.changedTo);
  const [error, setError] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal('');
  const [listOpen, setListOpen] = createSignal(false);
  const [active, setActive] = createSignal(0);
  let choices!: HTMLDivElement;
  let reasonField: HTMLInputElement | undefined;
  let blockerField: HTMLInputElement | undefined;
  let saving = false;
  let pressing = false;

  props.guardWindow({
    place: 'next',
    element: () => choices,
    hasUnsaved: () =>
      choice() !== firstChoice ||
      reason() !== (seen.nextReason ?? '') ||
      blockers() !== seen.nextBlockedBy ||
      query().trim() !== '',
  });

  const bySlug = createMemo(() => new Map(props.projects().map((other) => [other.slug, other])));
  const candidates = createMemo(() =>
    blockingCandidates(props.projects(), query(), [project.slug, ...blockers()]),
  );
  const nowSays = (current: NextFields): string =>
    nextIndicator({ ...project, ...current }, bySlug())?.tooltip ?? 'Waits for nothing';
  const loss = (): string | null => {
    const lost = [];
    if (choice() === null && reason().trim()) lost.push('the reason');
    if (choice() !== 'blocked' && blockers().length > 0) lost.push('the blocking projects');
    return lost.length > 0 ? `Saving removes ${lost.join(' and ')}.` : null;
  };

  const save = async (): Promise<void> => {
    if (saving) return;
    saving = true;
    setError(null);
    const fields: NextFields = {
      next: choice(),
      nextReason: choice() === null ? null : reason().trim() || null,
      nextBlockedBy: choice() === 'blocked' ? [...blockers()] : [],
    };
    const result = await props.onSave(project.path, fields, changedTo() ?? seen);
    saving = false;
    if (result.outcome === 'saved') props.onClose();
    else if (result.outcome === 'changed') setChangedTo(result.current);
    else setError(result.message);
  };
  const clear = (): void => {
    setChoice(null);
    void save();
  };

  const search = (text: string): void => {
    setQuery(text);
    setActive(0);
    setListOpen(text.trim() !== '');
  };
  const add = (blocker: Project | undefined): void => {
    if (!blocker) return;
    setBlockers((slugs) => [...slugs, blocker.slug]);
    search('');
  };
  const remove = (slug: string): void => {
    setBlockers((slugs) => slugs.filter((other) => other !== slug));
    blockerField?.focus();
  };

  // Closing the list moves the buttons, so a press closes it only once its click
  // is over: a click counts only when both its ends are on the same button.
  const onPress = (): void => {
    pressing = true;
  };
  const onRelease = (): void => {
    pressing = false;
    setTimeout(() => {
      if (document.activeElement !== blockerField) setListOpen(false);
    });
  };
  onMount(() => {
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('pointerup', onRelease, true);
    window.addEventListener('pointercancel', onRelease, true);
  });
  onCleanup(() => {
    window.removeEventListener('pointerdown', onPress, true);
    window.removeEventListener('pointerup', onRelease, true);
    window.removeEventListener('pointercancel', onRelease, true);
  });

  const onBlockerKey = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      event.preventDefault();
      const count = candidates().length;
      if (!listOpen()) setListOpen(query().trim() !== '');
      else if (count > 0) setActive((active() + step + count) % count);
    } else if (event.key === 'Enter' && !event.repeat && listOpen()) {
      event.preventDefault();
      add(candidates()[active()]);
    }
  };

  return (
    <Modal
      class="next-modal"
      title="Waits for"
      ariaLabel={`Waits for: ${project.title}`}
      firstFocus={() =>
        (firstChoice === 'user' ? reasonField : undefined) ??
        (firstChoice === 'blocked' ? blockerField : undefined) ??
        choices.querySelector<HTMLInputElement>('input:checked') ??
        choices.querySelector('input') ??
        undefined
      }
      // Escape closes the list first; a click elsewhere has taken the focus from it.
      onClose={() =>
        listOpen() && document.activeElement === blockerField ? setListOpen(false) : props.onClose()
      }
    >
      <div class="next-body">
        <p class="next-project">{project.title}</p>
        <div class="new-project-radio-group" role="radiogroup" aria-label="State" ref={choices}>
          <For each={NEXT_CHOICES}>
            {(option) => (
              <label class="new-project-radio">
                <input
                  type="radio"
                  name="next-choice"
                  checked={choice() === option.value}
                  onChange={() => setChoice(option.value)}
                />
                <span>{option.label}</span>
              </label>
            )}
          </For>
        </div>

        <Show when={choice() !== null}>
          <label class="new-project-field">
            <span class="new-project-label">Reason</span>
            <input
              ref={reasonField}
              class="new-project-input"
              type="text"
              value={reason()}
              onInput={(event) => setReason(event.currentTarget.value)}
              onKeyDown={(event) => {
                // A key still held from the menu saves nothing, nor does one typed
                // before the change of the README was read.
                if (event.key !== 'Enter' || event.repeat || changedTo()) return;
                event.preventDefault();
                void save();
              }}
            />
          </label>
        </Show>

        <Show when={choice() === 'blocked'}>
          <div class="new-project-field">
            <label class="new-project-label" for="next-blocker">
              Blocking projects
            </label>
            <Show when={blockers().length > 0}>
              <ul class="next-blockers" aria-label="Blocking projects">
                <For each={blockers()}>
                  {(slug) => {
                    const title = (): string => bySlug().get(slug)?.title ?? slug;
                    const note = (): string | null => {
                      const blocker = bySlug().get(slug);
                      if (!blocker) return '(not found)';
                      return blocker.status === 'done' ? '(done)' : null;
                    };
                    return (
                      <li>
                        <span class="next-blocker-title">
                          {title()} <span class="next-note">{note()}</span>
                        </span>
                        <IconButton
                          type="button"
                          variant="ghost"
                          size="sm"
                          title="Remove"
                          aria-label={`Remove ${title()}`}
                          onClick={() => remove(slug)}
                        >
                          <IconClose />
                        </IconButton>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
            <input
              id="next-blocker"
              ref={blockerField}
              class="new-project-input"
              type="text"
              placeholder="Type a part of a project's name"
              autocomplete="off"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={listOpen()}
              aria-controls="next-candidates"
              aria-activedescendant={
                listOpen() && candidates().length > 0 ? `next-candidate-${active()}` : undefined
              }
              value={query()}
              onInput={(event) => search(event.currentTarget.value)}
              onKeyDown={onBlockerKey}
              onBlur={() => !pressing && setListOpen(false)}
            />
            <Show when={listOpen()}>
              <div
                id="next-candidates"
                class="next-candidates"
                role="listbox"
                aria-label="Projects"
                // The field keeps the focus, or the list would close before the click.
                onMouseDown={(event) => event.preventDefault()}
              >
                <For
                  each={candidates()}
                  fallback={<div class="next-note">No other open project has this name</div>}
                >
                  {(candidate, index) => (
                    <div
                      id={`next-candidate-${index()}`}
                      class="next-candidate"
                      role="option"
                      aria-selected={active() === index()}
                      title={candidate.slug}
                      onClick={() => add(candidate)}
                    >
                      <span class="next-candidate-title">{candidate.title}</span>
                      <span class="next-note">{candidate.status}</span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={loss()}>
          <p class="next-note">{loss()}</p>
        </Show>
        <Show when={changedTo()}>
          {(current) => (
            <div class="new-project-error" role="alert">
              The README changed meanwhile, and nothing was written. It now says:
              <p class="next-now">{nowSays(current())}</p>
              Replace it with your choice?
            </div>
          )}
        </Show>
        <Show when={error()}>
          <p class="new-project-error" role="alert">
            {error()}
          </p>
        </Show>

        <ActionBar class="next-actions">
          <Show when={!changedTo() && (seen.next !== null || hasNextDetails(seen))}>
            <Button type="button" variant="danger" class="next-clear" onClick={clear}>
              Clear
            </Button>
          </Show>
          <Button type="button" variant="default" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="button" variant="primary" onClick={() => void save()}>
            {changedTo() ? 'Replace' : 'Save'}
          </Button>
        </ActionBar>
      </div>
    </Modal>
  );
}
