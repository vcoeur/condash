import { createResource, createSignal, For, type JSX, Show } from 'solid-js';
import type { SettingsLine } from '@shared/settings-catalog';
import { Button } from '../actions';
import { errorMessage } from '../error-message';
import { DialogPanel } from '../modal';
import { SCOPE_FILE, SCOPE_LABEL, SCOPE_MARK, SCOPE_ORDER, type SettingsScope } from './data';
import { describeValue, scopeOf } from './setting-values';
import { useSettings } from './settings-context';
import type { UnsavedChange } from './unsaved-changes';

/** A small window over the settings. A press outside closes it. */
function Popover(props: {
  class: string;
  label: string;
  style?: JSX.CSSProperties;
  onClose: () => void;
  fallback: () => HTMLElement | undefined;
  children: JSX.Element;
}): JSX.Element {
  let panel!: HTMLDivElement;
  return (
    <div
      class="settings-popover-backdrop"
      style={props.style}
      onClick={(event) => {
        event.stopPropagation();
        props.onClose();
      }}
    >
      <DialogPanel
        ref={(element) => (panel = element)}
        class={`settings-popover ${props.class}`}
        ariaLabel={props.label}
        firstFocus={() => panel.querySelector('button') ?? undefined}
        fallback={props.fallback}
      >
        {props.children}
      </DialogPanel>
    </div>
  );
}

const PLACE_TEXTS: Record<SettingsScope, { title: string; reach: string }> = {
  global: {
    title: 'Saved on this machine',
    reach: 'Applies to every conception you open here.',
  },
  conception: { title: 'Saved in this conception', reach: 'Applies only to this conception.' },
};

/** The file and the key of a line. */
export function PlacePopover(props: {
  line: SettingsLine;
  /** Where the button that opened it is. */
  anchor: DOMRect;
  pathOf: (scope: SettingsScope) => Promise<string>;
  openFile: (scope: SettingsScope) => void;
  onClose: () => void;
  fallback: () => HTMLElement | undefined;
}): JSX.Element {
  const { drafts } = useSettings();
  const scope = scopeOf(props.line);
  const [path] = createResource(() => props.pathOf(scope));
  const [isCopied, setCopied] = createSignal(false);
  const copyKey = (): void =>
    void navigator.clipboard.writeText(props.line.key).then(
      () => setCopied(true),
      (err) => drafts.setError(errorMessage(err)),
    );
  const { anchor } = props;
  return (
    <Popover
      class="settings-place"
      label="Where this setting is saved"
      style={{
        '--anchor-top': `${anchor.bottom + 6}px`,
        '--anchor-right': `${window.innerWidth - anchor.right}px`,
      }}
      onClose={props.onClose}
      fallback={props.fallback}
    >
      <p>
        <b>{PLACE_TEXTS[scope].title}</b>
      </p>
      <p>{PLACE_TEXTS[scope].reach}</p>
      <p class="settings-place-file">
        {path() ?? SCOPE_FILE[scope]}
        <br />
        {props.line.key}
      </p>
      <div class="settings-popover-actions">
        <Button type="button" size="sm" onClick={() => props.openFile(scope)}>
          Open the file
        </Button>
        <Button type="button" size="sm" onClick={copyKey}>
          {isCopied() ? 'Copied' : 'Copy the key'}
        </Button>
      </div>
    </Popover>
  );
}

/** What changes in a line, or only that it does: a list of items has no short form. */
function ChangeValues(props: { change: UnsavedChange }): JSX.Element {
  return (
    <For each={props.change.values}>
      {({ setting, before, after }, index) => {
        const isListOfItems = setting.type === 'list' && setting.key !== 'long_lived_branches';
        return (
          <>
            {index() > 0 ? ', ' : ''}
            {props.change.line.settings.length > 1 ? `${setting.name}: ` : ''}
            <Show when={!isListOfItems} fallback="changed">
              <del>{describeValue(setting, before)}</del> → {describeValue(setting, after)}
            </Show>
          </>
        );
      }}
    </For>
  );
}

/** What is not saved yet, by file. */
export function UnsavedPopover(props: {
  goTo: (change: UnsavedChange) => void;
  onClose: () => void;
  fallback: () => HTMLElement | undefined;
}): JSX.Element {
  const { drafts } = useSettings();
  const changesOf = (scope: SettingsScope): UnsavedChange[] =>
    drafts.unsavedChanges().filter((change) => change.scope === scope);
  /** The button goes away with its change: that of the next change takes the focus. */
  const undo = (change: UnsavedChange, button: HTMLElement): void => {
    const list = button.closest('.settings-unsaved')!;
    const undoButtons = () => [...list.querySelectorAll<HTMLElement>('.settings-undo')];
    const place = undoButtons().indexOf(button);
    drafts.undoChange(change);
    const left = undoButtons();
    if (left.length === 0) props.onClose();
    else (left[place] ?? left.at(-1)).focus();
  };
  return (
    <Popover
      class="settings-unsaved"
      label="Unsaved changes"
      onClose={props.onClose}
      fallback={props.fallback}
    >
      <For each={SCOPE_ORDER}>
        {(scope) => (
          <Show when={changesOf(scope).length > 0}>
            <h3>
              {SCOPE_MARK[scope]} {SCOPE_LABEL[scope]}: <code>{SCOPE_FILE[scope]}</code>
            </h3>
            <ul>
              <For each={changesOf(scope)}>
                {(change) => (
                  <li data-setting={change.line.key}>
                    <button type="button" class="settings-link" onClick={() => props.goTo(change)}>
                      {change.line.name}
                    </button>{' '}
                    <ChangeValues change={change} /> ·{' '}
                    <button
                      type="button"
                      class="settings-link settings-undo"
                      aria-label={`Undo ${change.line.name}`}
                      disabled={drafts.pending()}
                      onClick={(event) => undo(change, event.currentTarget)}
                    >
                      Undo
                    </button>
                    <For each={change.values}>
                      {({ problem }) => (
                        <Show when={problem}>
                          <small class="settings-field-error">{problem}</small>
                        </Show>
                      )}
                    </For>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </For>
    </Popover>
  );
}
