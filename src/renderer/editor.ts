import {
  EditorSelection,
  EditorState,
  Compartment,
  Transaction,
  type Extension,
} from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  drawSelection,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
} from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching } from '@codemirror/language';
import { textChanges } from './text-difference';

export type EditorLanguage = 'markdown' | 'json';

export interface MountOptions {
  parent: HTMLElement;
  initial: string;
  language: EditorLanguage;
  /** Initial dark/light hint for the CodeMirror theme. The host can flip
   *  this later via `setDark()` without remounting the editor. */
  dark?: boolean;
  onSave: () => void;
  onChange: (next: string) => void;
}

export interface MountedEditor {
  view: EditorView;
  destroy: () => void;
  /** Change the text to `next`, only where it differs: the caret, and the line at the top
   *  of `scroller`, stay on the same text.
   *  @param isUndoable Whether undo brings the text before back. */
  setValue: (next: string, options: { isUndoable: boolean; scroller?: HTMLElement }) => void;
  setDark: (dark: boolean) => void;
}

function languageExtension(lang: EditorLanguage): Extension {
  return lang === 'json' ? json() : markdown();
}

/**
 * Mount a CodeMirror editor into the given parent — the public entry point of
 * this module.
 *
 * @public Lazily loaded by `note-modal.tsx` via
 *   `import('./editor').then(({ mountEditor }) => …)`; knip can't trace a
 *   destructured dynamic import, so mark it public to keep the deadcode gate
 *   honest rather than delete a live export.
 */
export function mountEditor(opts: MountOptions): MountedEditor {
  // Per-mount compartment: reconfigure() targets the View instance, so a
  // module-level singleton would have all open editors share one mutation
  // stream and an EditorView removed from the DOM would still receive
  // dispatches. Per-instance keeps the wiring local.
  const themeCompartment = new Compartment();
  const saveKey = {
    key: 'Mod-s',
    preventDefault: true,
    run: () => {
      opts.onSave();
      return true;
    },
  };

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      opts.onChange(update.state.doc.toString());
    }
  });

  const state = EditorState.create({
    doc: opts.initial,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      drawSelection(),
      bracketMatching(),
      history(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      keymap.of([saveKey, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      languageExtension(opts.language),
      themeCompartment.of(EditorView.theme({}, { dark: opts.dark === true })),
      EditorView.lineWrapping,
      updateListener,
    ],
  });

  const view = new EditorView({
    state,
    parent: opts.parent,
  });

  return {
    view,
    destroy: () => view.destroy(),
    setValue: (next, { isUndoable, scroller }) => {
      const changes = view.state.changes(
        textChanges(view.state.doc.toString(), next.replace(/\r\n?/g, '\n')),
      );
      const { main } = view.state.selection;
      // Lines added just above the caret would leave it on the first of them.
      const isBeforeText =
        main.empty &&
        main.head < view.state.doc.length &&
        view.state.doc.lineAt(main.head).from === main.head;
      const scrollTop = scroller?.scrollTop ?? 0;
      const topLine =
        scroller &&
        scrollTop > 0 &&
        view.lineBlockAtHeight(scroller.getBoundingClientRect().top - view.documentTop);
      view.dispatch({
        changes,
        selection: isBeforeText ? EditorSelection.cursor(changes.mapPos(main.head, 1)) : undefined,
        // Apart from what was typed just before: one undo would take both back.
        annotations: [Transaction.addToHistory.of(isUndoable), isolateHistory.of('full')],
      });
      if (topLine) {
        // Not relative to the scroll now: CodeMirror moves it too, while it has the focus.
        const moved = view.lineBlockAt(changes.mapPos(topLine.from, 1));
        scroller.scrollTop = scrollTop + moved.top - topLine.top;
      }
    },
    setDark: (dark: boolean) => {
      view.dispatch({
        effects: themeCompartment.reconfigure(EditorView.theme({}, { dark })),
      });
    },
  };
}
