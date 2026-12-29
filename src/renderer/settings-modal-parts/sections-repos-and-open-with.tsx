/**
 * Repositories + Open-with sections of the Settings modal. Repositories is a
 * per-conception setting (this tree's repo list); Open with is personal (the
 * IDE/terminal launch commands on this machine). Each renders a list driven by
 * closures from the modal shell, with its own list-mutation helpers (pure
 * patch wrappers).
 */

import { createEffect, createSignal, For, on, Show, type JSX } from 'solid-js';
import { isSectionMarker, type RawRepo } from '@shared/config-types';
import { type BindTextFn, OPEN_WITH_SLOTS, type RawConfig } from './data';
import { EditableRows } from './editable-rows';
import { RepoRow } from './repo-row';
import { SectionRow } from './section-row';
import { SectionShell } from './section-shell';
import { Button } from '../actions';

interface RepositoriesSectionProps {
  parsed: () => RawConfig;
  bindText: BindTextFn;
  patch: (mutator: (config: RawConfig) => void) => Promise<void>;
  /** Told when the drag of a row starts and ends. */
  onDragging: (isDragging: boolean) => void;
}

export function RepositoriesSection(props: RepositoriesSectionProps): JSX.Element {
  const repos = (): RawRepo[] => props.parsed().repositories ?? [];

  const updateRepos = (mutate: (entries: RawRepo[]) => RawRepo[]): Promise<void> =>
    props.patch((c) => {
      const current = (c.repositories ?? []).slice();
      c.repositories = mutate(current);
    });

  const addRepo = (): Promise<void> => updateRepos((entries) => [...entries, { name: '' }]);

  const addSection = (): Promise<void> =>
    updateRepos((entries) => [...entries, { section: 'New section' }]);

  const removeRepo = (index: number): Promise<void> =>
    updateRepos((entries) => entries.filter((_, i) => i !== index));

  const moveRepo = (index: number, delta: -1 | 1): Promise<void> =>
    updateRepos((entries) => {
      const target = index + delta;
      if (target < 0 || target >= entries.length) return entries;
      const next = entries.slice();
      const [removed] = next.splice(index, 1);
      next.splice(target, 0, removed);
      return next;
    });

  /** Move the dropped row `from` to the position `to`. */
  const moveRepoTo = (from: number, to: number): void => {
    const isInList = (index: number): boolean => index >= 0 && index < repos().length;
    if (from === to || !isInList(from) || !isInList(to)) return;
    void updateRepos((entries) => {
      const next = entries.slice();
      const [removed] = next.splice(from, 1);
      next.splice(to, 0, removed);
      return next;
    });
  };

  const updateRepoEntry = (index: number, patch: (entry: RawRepo) => RawRepo): Promise<void> =>
    updateRepos((entries) => entries.map((e, i) => (i === index ? patch(e) : e)));

  // Drag-and-drop state. `dragIndex` is the row currently being dragged;
  // `dropIndex` is the gap we'd insert before if the user released now.
  // Both reset on dragend so a cancelled drag doesn't leave stale outlines.
  const [dragIndex, setDragIndex] = createSignal<number | null>(null);
  const [dropIndex, setDropIndex] = createSignal<number | null>(null);
  const endDrag = (): void => {
    setDragIndex(null);
    setDropIndex(null);
  };
  createEffect(() => props.onDragging(dragIndex() !== null));
  // A save that ends during a drag may bring another list, where the position is that of
  // another row. The dragged row may be gone, and then no `dragend` comes.
  createEffect(on(repos, endDrag));
  const dnd = {
    onDragStart: (index: number) => {
      setDragIndex(index);
    },
    onDragOver: (index: number) => {
      if (dragIndex() === null) return;
      setDropIndex(index);
    },
    onDrop: (index: number) => {
      const from = dragIndex();
      if (from === null) return;
      endDrag();
      // When dragging downward, the source slot moved up by 1 once we
      // remove it; compensate so "drop above row 5" lands at index 4 (not
      // index 5 — which would skip over the source's old neighbour).
      const target = from < index ? index - 1 : index;
      moveRepoTo(from, target);
    },
    onDragEnd: endDrag,
    isDragging: (index: number): boolean => dragIndex() === index,
    isDropTarget: (index: number): boolean => dropIndex() === index && dragIndex() !== index,
  };

  return (
    <SectionShell
      id="repositories"
      title="Repositories"
      scope="conception"
      hint={
        <p class="settings-hint">
          Each entry is either just a name (resolved against <code>workspace_path</code>) or an
          object with optional <code>label</code>, <code>run</code>, <code>force_stop</code>,{' '}
          <code>install</code>, <code>env</code>, and <code>submodules</code>. A{' '}
          <code>{'{ "section": "…" }'}</code> entry inserts a header above the repos that follow it,
          in this list and in the Code pane.
        </p>
      }
    >
      <div class="settings-bucket">
        <EditableRows each={repos()}>
          {(entry, index, key) => (
            <Show
              when={!isSectionMarker(entry())}
              fallback={
                <SectionRow
                  entry={entry() as { section: string }}
                  rowKey={key}
                  index={index()}
                  total={repos().length}
                  bindText={props.bindText}
                  onMove={(delta) => void moveRepo(index(), delta)}
                  onRemove={() => void removeRepo(index())}
                  onPatch={(next) => updateRepoEntry(index(), () => next)}
                  dnd={dnd}
                />
              }
            >
              <RepoRow
                entry={entry() as Exclude<RawRepo, { section: string }>}
                rowKey={key}
                idPrefix={`repo[${index()}]`}
                index={index()}
                total={repos().length}
                bindText={props.bindText}
                onMove={(delta) => void moveRepo(index(), delta)}
                onRemove={() => void removeRepo(index())}
                onPatch={(next) => updateRepoEntry(index(), () => next)}
                dnd={dnd}
              />
            </Show>
          )}
        </EditableRows>
        <div class="settings-list-actions">
          <Button variant="default" onClick={() => void addRepo()}>
            + Add repo
          </Button>
          <Button variant="default" onClick={() => void addSection()}>
            + Add section
          </Button>
        </div>
      </div>
    </SectionShell>
  );
}

interface OpenWithSectionProps {
  parsed: () => RawConfig;
  bindText: BindTextFn;
  patch: (mutator: (config: RawConfig) => void) => Promise<void>;
}

export function OpenWithSection(props: OpenWithSectionProps): JSX.Element {
  const updateOpenWithSlot = (
    key: 'main_ide' | 'secondary_ide' | 'terminal',
    patch: { label?: string; command?: string },
  ): Promise<void> =>
    props.patch((c) => {
      const openWith = (c.open_with ?? {}) as Record<string, { label?: string; command?: string }>;
      const current = openWith[key] ?? {};
      const merged = { ...current, ...patch };
      if (!merged.command) {
        delete openWith[key];
      } else {
        openWith[key] = merged;
      }
      c.open_with = openWith;
    });

  return (
    <SectionShell
      id="open-with"
      title="Open with"
      scope="global"
      hint={
        <p class="settings-hint">
          The IDE / terminal commands behind the per-folder &quot;Open in…&quot; menu — per-machine,
          since they point at binaries on this computer. <code>{'{path}'}</code> is substituted with
          the absolute path.
        </p>
      }
    >
      <div class="settings-grid settings-grid--wide">
        <For each={OPEN_WITH_SLOTS}>
          {(slot) => {
            const current = (): { label?: string; command?: string } =>
              props.parsed().open_with?.[slot.key] ?? {};
            const hasContent = (): boolean => Boolean(current().label || current().command);
            return (
              <div class="settings-open-with">
                <div class="settings-open-with-head">
                  <span class="settings-field-label">{slot.label}</span>
                  <Show when={hasContent()}>
                    <button
                      type="button"
                      class="settings-open-with-remove"
                      title={`Remove ${slot.label} slot`}
                      aria-label={`Remove ${slot.label} slot`}
                      onClick={() => void updateOpenWithSlot(slot.key, { command: '', label: '' })}
                    >
                      ×
                    </button>
                  </Show>
                </div>
                <input
                  type="text"
                  placeholder={`Open in ${slot.label.toLowerCase()}`}
                  {...props.bindText(
                    `global.open_with.${slot.key}.label`,
                    () => current().label,
                    (v) => updateOpenWithSlot(slot.key, { label: v }),
                  )}
                />
                <input
                  type="text"
                  placeholder="idea {path}"
                  {...props.bindText(
                    `global.open_with.${slot.key}.command`,
                    () => current().command,
                    (v) => updateOpenWithSlot(slot.key, { command: v }),
                  )}
                />
              </div>
            );
          }}
        </For>
      </div>
    </SectionShell>
  );
}
