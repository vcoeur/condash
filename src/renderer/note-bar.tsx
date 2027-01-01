import { createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Button } from './actions';
import { createDropdownMenu } from './dropdown-menu';
import { MoreIcon } from './icons';
import { keepFocusInField } from './modal-helpers';
import { COPY_MARK } from './modal-types';
import './note-bar.css';

/** Every entry of the menu, in the only order there is. A line parts the groups. */
const MENU_ENTRIES = [
  { name: 'reload', label: 'Reload', group: 'text' },
  { name: 'showSource', label: 'Show source', group: 'text' },
  { name: 'hideSource', label: 'Hide source', group: 'text' },
  { name: 'copyAnswers', label: 'Copy answers', group: 'text' },
  { name: 'pasteAnswers', label: 'Paste answers…', group: 'text' },
  { name: 'undoAll', label: 'Undo all changes', group: 'text' },
  { name: 'exportPdf', label: 'Export as PDF…', group: 'export' },
  { name: 'exportHtml', label: 'Export as HTML…', group: 'export' },
  { name: 'openInEditor', label: 'Open in editor', group: 'file' },
  { name: 'openInDefaultApp', label: 'Open in default app', group: 'file' },
  { name: 'showInFolder', label: 'Show in folder', group: 'file' },
  { name: 'copyPath', label: 'Copy path', group: 'file' },
] as const;

type EntryName = (typeof MENU_ENTRIES)[number]['name'];

interface BarAction {
  run: () => void;
  isDisabled?: boolean;
}

/** What a window can do with its file: an entry that is left out does not show. */
type BarActions = Partial<Record<Exclude<EntryName, 'copyPath'>, BarAction | false>>;

const COPY_MARK_MS = 1500;

const SAVE_STATES = { saving: 'Saving…', saved: 'Saved', failed: 'Not saved' } as const;

/** The top bar of every note and file window, without its Close button. */
export function NoteBar(props: {
  title: string;
  /** Shown as the tooltip of the title, and copied by the menu. */
  path: string;
  /** The note that the reader came from. */
  back?: { label: string; onBack: () => void };
  isReadOnly?: boolean;
  /** Says that the file is not what is on show. */
  diskNotice?: JSX.Element;
  /** Whether the text is on disk, in a window that saves by itself. */
  saveState?: 'saving' | 'saved' | 'failed' | null;
  /** What was just done, such as "PDF exported". */
  done?: string | null;
  /** Saves and keeps the window open. Only given while something is unsaved, in a window that
   *  does not save by itself. */
  onSave?: () => void;
  isSaveDisabled?: boolean;
  actions: BarActions;
  /** Controls that stay visible, before the menu. */
  children?: JSX.Element;
}): JSX.Element {
  const [copied, setCopied] = createSignal<'Path copied' | 'Could not copy the path' | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));
  const copyPath = async (): Promise<void> => {
    const outcome = await navigator.clipboard.writeText(props.path).then(
      () => 'Path copied' as const,
      () => 'Could not copy the path' as const,
    );
    clearTimeout(copiedTimer);
    setCopied(outcome);
    copiedTimer = setTimeout(() => setCopied(null), COPY_MARK_MS);
  };

  /** What was typed since the save is not saved. */
  const done = (): string | null | undefined =>
    props.onSave && props.done === 'Saved' ? null : props.done;

  return (
    <div class="note-bar">
      <Show when={props.back}>
        {(back) => (
          <button
            class="modal-back-button"
            onClick={() => back().onBack()}
            title={`Back to ${back().label}`}
            aria-label={`Back to ${back().label}`}
          >
            <span class="modal-back-arrow" aria-hidden="true">
              ←
            </span>
            <span class="modal-back-label">Back</span>
          </button>
        )}
      </Show>
      <span class="modal-title" title={props.path}>
        <Show when={props.title.endsWith(COPY_MARK)} fallback={props.title}>
          <span class="note-bar-name">{props.title.slice(0, -COPY_MARK.length)}</span>
          <span class="note-bar-copy-mark">{COPY_MARK}</span>
        </Show>
      </span>
      <Show when={props.isReadOnly}>
        <span class="modal-readonly-tag" title="Read-only — open in editor to change it">
          read-only
        </span>
      </Show>
      <span class="modal-head-spacer" />
      {props.diskNotice}
      <Show when={props.saveState}>
        {(state) => (
          <span
            class="modal-saved"
            classList={{ 'note-bar-failed': state() === 'failed' }}
            role="status"
          >
            {SAVE_STATES[state()]}
          </span>
        )}
      </Show>
      <Show when={done() ?? copied()}>
        {(what) => (
          <span
            class="modal-saved"
            classList={{ 'note-bar-failed': what() === 'Could not copy the path' }}
            role="status"
          >
            {what()}
          </span>
        )}
      </Show>
      <Show when={props.onSave}>
        <Button
          variant="primary"
          class="note-bar-save"
          onMouseDown={keepFocusInField}
          onClick={() => props.onSave?.()}
          disabled={props.isSaveDisabled}
          title="Save (Ctrl+S)"
        >
          Save
        </Button>
      </Show>
      {props.children}
      <BarMenu actions={{ ...props.actions, copyPath: { run: () => void copyPath() } }} />
    </div>
  );
}

function BarMenu(props: { actions: Partial<Record<EntryName, BarAction | false>> }): JSX.Element {
  const menu = createDropdownMenu();
  const entries = () => MENU_ENTRIES.filter(({ name }) => props.actions[name]);
  const isDisabled = (name: EntryName): boolean => {
    const action = props.actions[name];
    return Boolean(action && action.isDisabled);
  };
  const choose = (name: EntryName): void => {
    const action = props.actions[name];
    // First, so that a window which the entry opens finds the focus on the menu button.
    menu.close();
    if (action) action.run();
  };
  return (
    <>
      <Button
        ref={menu.setTrigger}
        variant="default"
        class="btn--modal-head note-bar-more"
        title="More"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={menu.isOpen()}
        onClick={menu.toggle}
      >
        <MoreIcon />
      </Button>
      <Show when={menu.isOpen() && menu.anchor()}>
        <Portal>
          <div
            ref={menu.setMenu}
            class="action-dropdown-menu note-bar-menu"
            role="menu"
            style={{ top: `${menu.anchor()!.top}px`, left: `${menu.anchor()!.left}px` }}
          >
            <For each={entries()}>
              {(entry, index) => (
                <>
                  <Show when={index() > 0 && entries()[index() - 1].group !== entry.group}>
                    <div class="action-dropdown-menu-divider" role="separator" />
                  </Show>
                  <button
                    type="button"
                    role="menuitem"
                    class="action-dropdown-menu-item"
                    disabled={isDisabled(entry.name)}
                    onClick={() => choose(entry.name)}
                  >
                    {entry.label}
                  </button>
                </>
              )}
            </For>
          </div>
        </Portal>
      </Show>
    </>
  );
}
