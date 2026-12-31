import {
  batch,
  createEffect,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { highlightCode, renderMarkdown, runMermaidIn } from './markdown';
import { routeMarkdownClick, scrollToAnchor } from './md-link-router';
import type { MountedEditor } from './editor';
import type { Deliverable, TreeEvent } from '@shared/types';
import { parseJson } from '@shared/parse-json';
import type { ModalState } from './modal-types';
import { DiscardEditsModal, type DiscardVerb } from './confirm-modal';
import type { GuardWindow } from './hooks/window-guards';
import { DialogPanel, UnsavedQuestion } from './modal';
import { isEnterOnControl, ownsKey, useModalEscHandler } from './modal-helpers';
import { Button } from './actions';
import { IconClose, IconExternal } from './icons';
import { IconEdit, IconPdf, IconSave, IconView } from './note-modal-parts/icons';
import {
  clearFindHighlights,
  focusFindMatch,
  highlightFindMatches,
  matchFrom,
  placeOfCurrentMatch,
  FIND_HIGHLIGHT_CLASS,
  FIND_CURRENT_CLASS,
} from './note-modal-parts/find';
import { RenderedHtml } from './note-modal-parts/rendered-html';
import { DeletedUnderEdits, isMissing } from './disk-state';
import { OutsideBanner } from './outside-banner';
import { followImages } from './live-images';
import { followPath } from './path-changes';
import { ConfigSummaryPanel } from './note-modal-parts/config-summary';
import { buildNotePdfHtml } from './note-modal-parts/export-pdf';
import './note-modal.css';
import './code-theme.css';

let editorModulePromise: Promise<typeof import('./editor')> | null = null;
function loadEditor(): Promise<typeof import('./editor')> {
  if (!editorModulePromise) editorModulePromise = import('./editor');
  return editorModulePromise;
}

type Mode = 'view' | 'edit';

function inferLanguage(path: string): 'markdown' | 'json' {
  return path.toLowerCase().endsWith('.json') ? 'json' : 'markdown';
}

function isMarkdown(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

function isConceptionConfig(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('/condash.json') || lower.endsWith('/configuration.json');
}

export function NoteModal(props: {
  conceptionPath?: string | null;
  treeEvents?: TreeEvent[];
  state: ModalState;
  /** Those the README on show lists now. */
  deliverables?: Deliverable[];
  onClose: () => void;
  onOpenInEditor: (path: string) => void;
  onOpenDeliverable: (deliverable: Deliverable) => void;
  onWikilink: (slug: string) => void;
  /** Open a markdown file referenced by a relative `[text](path.md)` link in
   * the rendered body — replaces the current note in the same modal. */
  onOpenMarkdown: (path: string) => void;
  /** Open a PDF referenced by a relative link in the rendered body. */
  onOpenPdf: (path: string) => void;
  onOpenMdx: (path: string) => void;
  onOpenHtmlNote: (path: string) => void;
  /** Open a bundled help doc — used by the condash.json reference panel
   * to expand into the full doc. */
  onOpenHelp?: (doc: 'configuration' | 'welcome') => void;
  /** Pop one entry off the in-modal navigation history. When provided, the
   * back-button click routes here instead of straight to onClose, so the
   * user steps back through the chain instead of dismissing the whole stack. */
  onBack?: () => void;
  /** What takes the note away asks about unsaved edits first. */
  guardWindow: GuardWindow;
  /** Resolved dark/light flag for the active app theme. Drives the
   *  CodeMirror theme compartment so the cursor/selection/gutter colours
   *  flip live when the user toggles theme without remounting the editor. */
  dark?: boolean;
}) {
  const [mode, setMode] = createSignal<Mode>(
    props.state?.readOnly ? 'view' : (props.state?.initialMode ?? 'view'),
  );

  // Key the mode-reset on the specific state fields that drive it. Without
  // `on`, this effect tracks every property read on `props.state` and
  // re-fires whenever the host hands us a reference-equal-but-new state
  // object (which it does freely on unrelated re-renders) — silently
  // clobbering the user's current view/edit choice.
  createEffect(
    on(
      [
        () => props.state?.readOnly ?? false,
        () => props.state?.initialMode,
        () => props.state?.path,
      ],
      ([readOnly, initialMode, path]) => {
        if (readOnly) {
          setMode('view');
          return;
        }
        if (initialMode) setMode(initialMode);
        else if (path && !isMarkdown(path)) setMode('edit');
      },
    ),
  );
  const [draft, setDraft] = createSignal('');
  const [dirty, setDirty] = createSignal(false);
  const [reloading, setReloading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  /** The file against the text it was opened with. A deleted one keeps that text on screen. */
  const [diskState, setDiskState] = createSignal<'same' | 'changed' | 'deleted'>('same');
  let disposed = false;
  let owner = 0;
  let requestGeneration = 0;
  let draftRevision = 0;
  let reseeding = false;
  const [error, setError] = createSignal<string | null>(null);
  const [savedAt, setSavedAt] = createSignal<number | null>(null);
  const [findOpen, setFindOpen] = createSignal(false);
  const [findQuery, setFindQuery] = createSignal('');
  const [findMatch, setFindMatch] = createSignal<{ index: number; total: number } | null>(null);
  // Toggling out of edit mode tears down the CodeMirror instance, so any
  // unsaved draft is gone the moment we flip to view. Hold the request in this
  // signal until the user picks Save or Discard.
  const [pendingViewSwitch, setPendingViewSwitch] = createSignal(false);

  /** Pending dirty-discard prompt — set when the user attempts a navigation
   * (Esc-close, backdrop-click, back-button) on a dirty note. The
   * stacked DiscardEditsModal renders while this is non-null; on confirm, runs
   * the captured action; on cancel, clears. Replaces the three
   * window.confirm() sites that pass-9 deferred. */
  const [pendingDirtyAction, setPendingDirtyAction] = createSignal<{
    verb: DiscardVerb;
    run: () => void;
  } | null>(null);

  const guardDirty = (verb: DiscardVerb, run: () => void): void => {
    if (!dirty()) {
      run();
      return;
    }
    setPendingDirtyAction({ verb, run });
  };
  props.guardWindow({
    place: 'markdown',
    element: () => bodyRef,
    hasUnsaved: dirty,
    question: {
      ask: (leave) => setPendingDirtyAction({ verb: 'close', run: leave }),
      isAsking: () => pendingDirtyAction() !== null,
    },
  });
  let savedAtTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSavedAtClear = (): void => {
    if (savedAtTimer !== null) clearTimeout(savedAtTimer);
    savedAtTimer = setTimeout(() => {
      setSavedAt((t) => (t && Date.now() - t > 1200 ? null : t));
      savedAtTimer = null;
    }, 1500);
  };
  onCleanup(() => {
    if (savedAtTimer !== null) clearTimeout(savedAtTimer);
  });

  // PDF export: busy flag (debounces the button) + a transient exported-✓
  // pill mirroring the saved-✓ one.
  const [exporting, setExporting] = createSignal(false);
  const [exportedAt, setExportedAt] = createSignal<number | null>(null);
  let exportedAtTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleExportedAtClear = (): void => {
    if (exportedAtTimer !== null) clearTimeout(exportedAtTimer);
    exportedAtTimer = setTimeout(() => {
      setExportedAt(null);
      exportedAtTimer = null;
    }, 1500);
  };
  onCleanup(() => {
    if (exportedAtTimer !== null) clearTimeout(exportedAtTimer);
  });

  // Switching to a different file (back/forward, in-modal navigation) must
  // reset the per-file local state — otherwise an unsaved-edit pill from the
  // previous file leaks onto the next, and the dirty diff compares against
  // the wrong base content. The path-keyed createResource above already
  // re-fetches `content`; we reset everything else explicitly here.
  let lastPath: string | null = null;
  let bodyRef: HTMLDivElement | undefined;
  let editorParent: HTMLDivElement | undefined;
  let findInput: HTMLInputElement | undefined;
  let editor: MountedEditor | null = null;
  const resetDocument = (): void => {
    const key = `${props.conceptionPath ?? ''}:${props.state?.readWith ?? 'note'}:${props.state?.path ?? ''}`;
    if (key === lastPath) return;
    lastPath = key;
    owner++;
    requestGeneration++;
    draftRevision++;
    setDiskState('same');
    setReloading(false);
    setSaving(false);
    setPendingDirtyAction(null);
    setDraft('');
    setDirty(false);
    setError(null);
    setSavedAt(null);
    setExportedAt(null);
    setFindOpen(false);
    setFindQuery('');
    setFindMatch(null);
    setPendingViewSwitch(false);
    // Tear down any live CodeMirror instance so the mount effect re-seeds it
    // from the new file's content. Without this, navigating to another file
    // while staying in edit mode keeps the previous editor (and its text)
    // alive under the new path — one keystroke + Save then writes the old
    // file's content into the new one. Any unsaved edits were already
    // resolved by the dirty guard on the navigation that changed the path.
    if (editor) {
      editor.destroy();
      editor = null;
    }
  };

  const readContent = (path: string, kind?: string) =>
    kind === 'skill' ? window.condash.readSkillFile(path) : window.condash.readNote(path);
  /** Null when the file is gone, which reads as an empty text. */
  const readDisk = async (path: string, kind?: string): Promise<string | null> => {
    const text = await readContent(path, kind).catch(async (error) => {
      if (await isMissing(path)) return '';
      throw error;
    });
    return text === '' && (await isMissing(path)) ? null : text;
  };
  const [content, { mutate: mutateContent, refetch: refetchContent }] = createResource(
    () => {
      resetDocument();
      return { path: props.state?.path, kind: props.state?.readWith, root: props.conceptionPath };
    },
    async ({ path, kind }) => {
      if (!path) return null;
      const readOwner = owner;
      const text = props.state?.outsideText ?? (await readContent(path, kind));
      return !disposed && readOwner === owner ? text : null;
    },
  );

  /** Null too when the file could not be read: `content()` then throws. */
  const readableContent = (): string | null | undefined => (content.error ? null : content());

  // markdown-it + highlight.js are lazy-loaded (out of the boot chunk), so the
  // rendered HTML is a resource keyed on the loaded text rather than a memo.
  const [html] = createResource(readableContent, async (text) => {
    if (text == null) return '';
    const path = props.state?.path ?? null;
    const baseDir = path ? path.replace(/\/[^/]*$/, '') : undefined;
    const isOutside = props.state?.outsideText !== undefined;
    return renderMarkdown(text, { baseDir, isOutside });
  });

  // Read view for a non-markdown file: syntax-highlight the source by extension.
  const [codeHtml] = createResource(readableContent, async (text) =>
    text == null ? '' : highlightCode(text, props.state?.path ?? ''),
  );

  // Mount / unmount the CodeMirror editor when entering / leaving edit mode.
  // CodeMirror lives in a dynamically-imported chunk so the renderer's initial
  // load only pays for it once the user opens an editor.
  const [mounting, setMounting] = createSignal(false);
  createEffect(() => {
    const m = mode();
    const text = readableContent();
    // `content()` keeps the previous file's value while a new path's read is
    // in flight, so gate on `content.loading` — otherwise a path change in
    // edit mode would seed the fresh editor with the *old* file's text.
    if (
      m === 'edit' &&
      editorParent &&
      text != null &&
      !content.loading &&
      !editor &&
      !mounting()
    ) {
      setMounting(true);
      const parent = editorParent;
      const initial = text;
      const pathAtMount = props.state?.path;
      const mountOwner = owner;
      const mountRequest = requestGeneration;
      const mountDraft = draftRevision;
      const language = props.state ? inferLanguage(props.state.path) : 'markdown';
      void loadEditor()
        .then(({ mountEditor }) => {
          // Bail if the user left edit mode or navigated to another file
          // while the chunk was loading.
          if (
            disposed ||
            mode() !== 'edit' ||
            props.state?.path !== pathAtMount ||
            owner !== mountOwner ||
            requestGeneration !== mountRequest ||
            draftRevision !== mountDraft
          ) {
            if (!disposed) setMounting(false);
            return;
          }
          editor = mountEditor({
            parent,
            initial,
            language,
            dark: props.dark,
            onSave: () => void save(),
            onChange: (next) => {
              if (reseeding || disposed || mountOwner !== owner) return;
              draftRevision++;
              setDraft(next);
              setDirty(next !== content());
            },
          });
          setDraft(initial);
          setDirty(false);
          setMounting(false);
          // The text gives way to the editor; a button keeps the focus, since a
          // held Enter would type in the note.
          if (document.activeElement === bodyRef) editor.view.focus();
        })
        .catch((err) => {
          if (!disposed && owner === mountOwner) {
            setError(`Failed to load editor: ${(err as Error).message}`);
            // Do not retry a failed import until the next explicit mode/path change.
          }
        });
    }
    if (m !== 'edit' && editor) {
      editor.destroy();
      editor = null;
    }
  });

  // Live theme flip without remount: reconfigure the per-mount theme
  // compartment when the host's `dark` prop changes.
  createEffect(() => {
    const dark = props.dark === true;
    if (editor) editor.setDark(dark);
  });

  // Re-render Mermaid blocks any time the rendered HTML changes (view mode only).
  createEffect(() => {
    void html();
    if (mode() === 'view' && bodyRef) {
      void runMermaidIn(bodyRef);
    }
  });

  const handleBodyClick = (e: MouseEvent) => {
    const currentPath = props.state?.path ?? null;
    routeMarkdownClick(e, currentPath ? { path: currentPath } : null, {
      onWikilink: (slug) => props.onWikilink(slug),
      onExternal: (url) => void window.condash.openExternal(url),
      onAnchor: (id) => {
        if (bodyRef) scrollToAnchor(bodyRef, id);
      },
      onMarkdown: (path) => props.onOpenMarkdown(path),
      onPdf: (path) => props.onOpenPdf(path),
      onMdx: (path) => props.onOpenMdx(path),
      onHtmlNote: (path) => props.onOpenHtmlNote(path),
      onOtherFile: (path) => props.onOpenInEditor(path),
    });
  };

  // Re-run find whenever the view-mode HTML or the query changes. A
  // 100 ms debounce keeps `runFind` off the keystroke critical path: every
  // letter typed in the find bar would otherwise walk the DOM, splice text
  // nodes, and re-highlight in line with the typing.
  let findTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFindQuery = '';
  createEffect(() => {
    const query = findQuery();
    const navigate = query !== lastFindQuery;
    lastFindQuery = query;
    void findOpen();
    void html();
    void codeHtml();
    void html.loading;
    void codeHtml.loading;
    if (mode() !== 'view') return;
    if (findTimer !== null) clearTimeout(findTimer);
    findTimer = setTimeout(() => {
      findTimer = null;
      runFind(navigate);
    }, 100);
  });
  onCleanup(() => {
    if (findTimer !== null) clearTimeout(findTimer);
  });

  const runFind = (navigate = true) => {
    if (!bodyRef) return;
    const place = navigate ? null : placeOfCurrentMatch(bodyRef);
    clearFindHighlights(bodyRef);
    const query = findQuery();
    if (!findOpen() || query.length === 0) {
      setFindMatch(null);
      return;
    }
    const total = highlightFindMatches(bodyRef, query);
    // The match the reader is on, which may have another number now.
    const same = place === null ? (findMatch()?.index ?? 0) : matchFrom(bodyRef, place);
    const index = navigate ? 0 : Math.min(same, Math.max(0, total - 1));
    setFindMatch({ index, total });
    if (total > 0) {
      if (navigate) focusFindMatch(bodyRef, index);
      else
        bodyRef
          .querySelectorAll(`.${FIND_HIGHLIGHT_CLASS}`)
          .forEach((element, ordinal) =>
            element.classList.toggle(FIND_CURRENT_CLASS, ordinal === index),
          );
    }
  };

  const stepFind = (delta: number) => {
    if (!bodyRef) return;
    const m = findMatch();
    if (!m || m.total === 0) return;
    const next = (m.index + delta + m.total) % m.total;
    setFindMatch({ ...m, index: next });
    focusFindMatch(bodyRef, next);
  };

  const save = async (): Promise<boolean> => {
    if (
      !props.state ||
      props.state.readOnly ||
      disposed ||
      reloading() ||
      saving() ||
      content.loading ||
      readableContent() == null ||
      (mode() === 'edit' && !editor)
    )
      return false;
    const saveOwner = owner;
    const saveRequest = ++requestGeneration;
    const saveDraft = draftRevision;
    const path = props.state.path;
    const expected = content() ?? '';
    const next = draft();
    setError(null);

    if (props.state.path.toLowerCase().endsWith('.json')) {
      try {
        parseJson(next);
      } catch (err) {
        setError(`Not saved: ${(err as Error).message}`);
        return false;
      }
    }

    try {
      setSaving(true);
      await window.condash.writeNote(path, expected, next);
      if (disposed || saveOwner !== owner || saveRequest !== requestGeneration) return false;
      mutateContent(next);
      setDiskState('same');
      const stillSubmitted = saveDraft === draftRevision && draft() === next;
      setDirty(!stillSubmitted);
      setSavedAt(Date.now());
      // Snap the saved-at flag back after a moment so the indicator is
      // transient. Track the timer ID and clear in onCleanup so a modal
      // closed mid-grace doesn't fire setSavedAt on a disposed scope.
      scheduleSavedAtClear();
      return stillSubmitted;
    } catch (err) {
      const isGone = await isMissing(path).catch(() => false);
      if (!disposed && owner === saveOwner && requestGeneration === saveRequest) {
        if (isGone) setDiskState('deleted');
        else {
          if (diskState() === 'deleted') setDiskState('changed');
          setError((err as Error).message);
        }
      }
      return false;
    } finally {
      if (!disposed && owner === saveOwner && requestGeneration === saveRequest) setSaving(false);
    }
  };

  // Export the current note as a PDF: build the self-contained document
  // (fresh render + inline print CSS) and hand it to the main process, which
  // owns the save dialog and the hidden print window. A `null` result means
  // the user cancelled the dialog — only a real save shows the ✓ pill.
  const exportPdf = async (): Promise<void> => {
    const state = props.state;
    const text = readableContent();
    if (!state || text == null || exporting()) return;
    setError(null);
    setExporting(true);
    try {
      const baseDir = state.path.replace(/\/[^/]*$/, '');
      const title = state.title ?? state.path.split('/').pop() ?? 'note';
      const isOutside = state.outsideText !== undefined;
      const doc = await buildNotePdfHtml(text, { baseDir, isOutside, title });
      const saved = await window.condash.exportNotePdf(state.path, doc);
      if (saved) {
        setExportedAt(Date.now());
        scheduleExportedAtClear();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  // Request a switch to view mode. If the editor is dirty, defer until the
  // user resolves the Save / Discard / Cancel dialog so edits aren't silently
  // lost when CodeMirror unmounts.
  const requestViewMode = () => {
    if (props.state?.readOnly || saving() || reloading()) return;
    if (mode() !== 'edit') {
      setMode('edit');
      setFindOpen(false);
      return;
    }
    if (dirty()) {
      setPendingViewSwitch(true);
      return;
    }
    setMode('view');
    setFindOpen(false);
  };

  const confirmSaveAndSwitch = async () => {
    const ok = await save();
    if (!ok) return;
    setPendingViewSwitch(false);
    setMode('view');
    setFindOpen(false);
  };

  const confirmDiscardAndSwitch = () => {
    setDraft('');
    setDirty(false);
    setPendingViewSwitch(false);
    setMode('view');
    setFindOpen(false);
  };

  const cancelViewSwitch = () => {
    setPendingViewSwitch(false);
  };

  /** @param isUndoable The editor's undo can bring the text before back. */
  const showText = (text: string, isUndoable: boolean): void => {
    reseeding = true;
    try {
      mutateContent(text);
      editor?.setValue(text, { isUndoable, scroller: bodyRef });
    } finally {
      reseeding = false;
    }
    setDraft(text);
    draftRevision++;
    setDirty(false);
  };

  const reload = async () => {
    if (!props.state || disposed || reloading() || saving()) return;
    if (content.error) {
      // Nothing is on screen yet, and only its own read clears that error.
      await refetchContent();
      return;
    }
    const reloadOwner = owner;
    const request = ++requestGeneration;
    const revision = draftRevision;
    const { path, readWith } = props.state;
    setError(null);
    setReloading(true);
    try {
      const text = await readDisk(path, readWith);
      if (disposed || owner !== reloadOwner || requestGeneration !== request) return;
      if (text === null) setDiskState('deleted');
      else if (draftRevision !== revision) setDiskState('changed');
      else {
        setDiskState('same');
        showText(text, true);
      }
    } catch (error) {
      if (!disposed && owner === reloadOwner && requestGeneration === request)
        setError((error as Error).message);
    } finally {
      if (!disposed && owner === reloadOwner && requestGeneration === request) setReloading(false);
    }
  };

  /** Show what is on disk now, or only say so over unsaved edits. */
  const followDisk = async (): Promise<void> => {
    if (!props.state) return;
    const readOwner = owner;
    const request = requestGeneration;
    // When it cannot be read, Reload tells why.
    const text = await readDisk(props.state.path, props.state.readWith).catch(() => undefined);
    if (disposed || owner !== readOwner) return;
    if (requestGeneration !== request) {
      // A save or a Reload started meanwhile: this answer may be older than its result.
      markOutOfDate();
    } else if (text === null) setDiskState('deleted');
    else if (text === content()) setDiskState('same');
    else if (text === undefined || dirty()) setDiskState('changed');
    else {
      setDiskState('same');
      showText(text, false);
    }
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    // The watcher knows nothing of a file outside the conception.
    path: () => (props.state?.outsideText === undefined ? (props.state?.path ?? null) : null),
    mayRead: () => !content.loading && !content.error && !saving() && !reloading(),
    read: followDisk,
  });
  createEffect(
    on(dirty, (isDirty) => {
      if (!isDirty && diskState() === 'changed') markOutOfDate();
    }),
  );
  const [body, setBody] = createSignal<HTMLElement>();
  followImages({
    events: () => props.treeEvents,
    root: () => (props.state?.outsideText === undefined ? body() : undefined),
  });
  /** The edits have no file to go to, and Reload has none to read. */
  const isDeletedUnderEdits = (): boolean => dirty() && diskState() === 'deleted';
  const requestReload = (): void => {
    if (reloading() || saving() || pendingDirtyAction()) return;
    const reloadOwner = owner;
    guardDirty('reload', () => {
      if (!disposed && owner === reloadOwner) void reload();
    });
  };

  /** The focus goes back to the text that was searched. */
  const closeFind = (): void => {
    setFindOpen(false);
    setFindQuery('');
    bodyRef?.focus();
  };

  useModalEscHandler(
    () => {
      if (pendingViewSwitch()) cancelViewSwitch();
      else if (findOpen()) closeFind();
      else guardDirty('close', () => props.onClose());
    },
    () => bodyRef,
  );

  const handleKeydown = (e: KeyboardEvent) => {
    if (!props.state) return;
    if (pendingDirtyAction()) return;
    if (!ownsKey(e, bodyRef)) return;

    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      // The editor takes the focus over from the text once it is there.
      if (mode() === 'view') bodyRef?.focus();
      requestViewMode();
      return;
    }

    if (mod && e.key.toLowerCase() === 'f' && mode() === 'view') {
      e.preventDefault();
      setFindOpen(true);
      queueMicrotask(() => findInput?.focus());
      return;
    }

    if (mod && e.key.toLowerCase() === 's' && mode() === 'edit') {
      e.preventDefault();
      void save();
      return;
    }

    const isEnter = e.key === 'Enter' && !isEnterOnControl(e);
    if (findOpen() && (isEnter || e.key === 'F3')) {
      e.preventDefault();
      stepFind(e.shiftKey ? -1 : 1);
    }
  };

  onMount(() => document.addEventListener('keydown', handleKeydown, true));

  onCleanup(() => {
    disposed = true;
    owner++;
    requestGeneration++;
    document.removeEventListener('keydown', handleKeydown, true);
    if (editor) editor.destroy();
  });

  const handleBackdropClose = () => {
    guardDirty('close', () => props.onClose());
  };

  const handleBackClick = () => {
    guardDirty('leave', () => {
      // The note that comes back takes the place of this one, which has asked.
      setDirty(false);
      if (props.onBack) props.onBack();
      else props.onClose();
    });
  };

  return (
    <div
      class="modal-backdrop"
      onClick={(event) => {
        // The first click of a double click may have closed a message drawn there.
        if (event.target === event.currentTarget && event.detail < 2) handleBackdropClose();
      }}
    >
      <DialogPanel
        class="modal note-modal"
        ariaLabel={props.state?.title ?? props.state?.path}
        firstFocus={() => editor?.view.contentDOM ?? bodyRef}
        shows={() => props.state?.path}
      >
        <header class="modal-head">
          <Show when={props.state?.backLabel}>
            <button
              class="modal-back-button"
              onClick={handleBackClick}
              title="Back"
              aria-label={`Back to ${props.state?.backLabel}`}
            >
              <span class="modal-back-arrow" aria-hidden="true">
                ←
              </span>
              <span class="modal-back-label">Back to {props.state?.backLabel}</span>
            </button>
          </Show>
          <span class="modal-title">{props.state?.title ?? props.state?.path ?? ''}</span>
          <Show when={props.state?.readOnly}>
            <span class="modal-readonly-tag" title="Read-only — open in IDE to edit">
              read-only
            </span>
          </Show>
          <span class="modal-head-spacer" />
          <Show when={diskState() !== 'same'}>
            <span
              class="modal-banner--warn"
              role="status"
              title={
                diskState() === 'deleted' ? 'The window keeps the last text it had' : undefined
              }
            >
              {diskState() === 'deleted' ? 'Deleted on disk' : 'Changed on disk'}
            </span>
          </Show>
          <Show when={props.state?.outsideText === undefined}>
            <Button
              variant="default"
              class="btn--modal-head btn--modal-head-text"
              onClick={requestReload}
              disabled={reloading() || saving() || content.loading || isDeletedUnderEdits()}
              aria-label="Reload"
              title="Reload from disk"
            >
              {reloading() ? 'Reloading…' : 'Reload'}
            </Button>
          </Show>
          <Show when={dirty()}>
            <span class="modal-dirty" title="Unsaved changes" aria-label="Unsaved changes">
              ●
            </span>
          </Show>
          <Show when={savedAt() !== null}>
            <span class="modal-saved" title="Saved" aria-label="Saved">
              ✓
            </span>
          </Show>
          <Show when={exportedAt() !== null}>
            <span class="modal-saved" title="PDF exported" aria-label="PDF exported">
              ✓
            </span>
          </Show>
          <Show when={!props.state?.readOnly}>
            <Button
              variant="default"
              class="btn--modal-head"
              classList={{ active: mode() === 'edit' }}
              onClick={requestViewMode}
              title={mode() === 'edit' ? 'View (Ctrl+E)' : 'Edit (Ctrl+E)'}
              aria-label={mode() === 'edit' ? 'Switch to view mode' : 'Switch to edit mode'}
            >
              {mode() === 'edit' ? <IconView /> : <IconEdit />}
            </Button>
          </Show>
          <Show when={mode() === 'edit' && !props.state?.readOnly}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => void save()}
              disabled={!dirty() || reloading() || saving()}
              title="Save (Ctrl+S)"
              aria-label="Save"
            >
              <IconSave />
            </Button>
          </Show>
          <Show when={mode() === 'view' && props.state && isMarkdown(props.state.path)}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => void exportPdf()}
              disabled={exporting()}
              title="Export as PDF"
              aria-label="Export as PDF"
            >
              <IconPdf />
            </Button>
          </Show>
          <Button
            variant="default"
            tone="open"
            class="btn--modal-head"
            onClick={() => props.state && props.onOpenInEditor(props.state.path)}
            title="Open in $EDITOR"
            aria-label="Open in external editor"
          >
            <IconExternal />
          </Button>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={handleBackdropClose}
            title="Close (Esc)"
            aria-label="Close"
          >
            <IconClose />
          </Button>
        </header>

        <Show when={findOpen() && mode() === 'view'}>
          <div class="find-bar">
            <input
              ref={(el) => (findInput = el)}
              class="find-input"
              type="text"
              placeholder="Find in note…"
              value={findQuery()}
              onInput={(e) => setFindQuery(e.currentTarget.value)}
            />
            <Show when={findMatch()}>
              <span class="find-count">
                {findMatch()!.total === 0
                  ? '0 / 0'
                  : `${findMatch()!.index + 1} / ${findMatch()!.total}`}
              </span>
            </Show>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => stepFind(-1)}
              title="Previous (Shift+Enter)"
            >
              ↑
            </Button>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => stepFind(1)}
              title="Next (Enter)"
            >
              ↓
            </Button>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={closeFind}
              title="Close (Esc)"
            >
              ×
            </Button>
          </div>
        </Show>

        <Show when={!isDeletedUnderEdits() && error()}>
          <div class="modal-error">{error()}</div>
        </Show>
        <Show when={isDeletedUnderEdits()}>
          <DeletedUnderEdits />
        </Show>

        <Show when={props.state?.outsideText !== undefined}>
          <OutsideBanner />
        </Show>
        <Show when={props.state?.bannerKind === 'shipped'}>
          <div class="modal-banner modal-banner--info" role="status">
            Shipped by condash. The on-disk content matches the version installed by{' '}
            <code>condash skills install</code>.
          </div>
        </Show>
        <Show when={props.state?.bannerKind === 'shipped-diverged'}>
          <div class="modal-banner modal-banner--warn" role="status">
            Shipped by condash, but locally edited. Running <code>condash skills install</code> will
            flag this divergence.
          </div>
        </Show>

        <Show when={pendingViewSwitch()}>
          <UnsavedQuestion
            ariaLabel="Unsaved changes"
            message="Unsaved changes — switch to view mode?"
            onCancel={cancelViewSwitch}
            cancelTitle="Stay in edit mode"
          >
            <Button
              variant="default"
              onClick={() => void confirmSaveAndSwitch()}
              disabled={saving() || reloading()}
              title="Save and switch to view"
            >
              Save
            </Button>
            <Button
              variant="default"
              onClick={confirmDiscardAndSwitch}
              title="Discard changes and switch to view"
            >
              Discard
            </Button>
          </UnsavedQuestion>
        </Show>

        <div
          class="modal-body"
          ref={(el) => setBody((bodyRef = el))}
          tabIndex={mode() === 'view' ? 0 : -1}
          onClick={handleBodyClick}
        >
          <Show when={props.state && isConceptionConfig(props.state.path)}>
            <ConfigSummaryPanel onOpenFullDoc={() => props.onOpenHelp?.('configuration')} />
          </Show>
          <Show when={content.loading}>
            <div class="empty">Loading…</div>
          </Show>
          <Show when={content.error}>
            <div class="empty warn">
              Failed to read: {(content.error as Error).message}
              <Button variant="default" onClick={requestReload}>
                Reload
              </Button>
            </div>
          </Show>
          <Show
            when={
              !content.loading &&
              !content.error &&
              mode() === 'view' &&
              props.state &&
              isMarkdown(props.state.path)
            }
          >
            <Show when={(props.deliverables?.length ?? 0) > 0}>
              <section class="deliverables-strip">
                <h3>Deliverables</h3>
                <ul>
                  <For each={props.deliverables!}>
                    {(d) => (
                      <li>
                        <button
                          class="deliverable-link"
                          onClick={() => props.onOpenDeliverable(d)}
                          title={d.path}
                        >
                          ⬇ {d.label}
                        </button>
                        <Show when={d.description}>
                          <span class="deliverable-desc"> — {d.description}</span>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            </Show>
            <RenderedHtml class="md-rendered" html={html() ?? ''} />
          </Show>
          <Show
            when={
              !content.loading &&
              !content.error &&
              mode() === 'view' &&
              props.state &&
              !isMarkdown(props.state.path)
            }
          >
            <RenderedHtml class="md-rendered raw-code" html={codeHtml() ?? ''} />
          </Show>
          <Show when={!content.loading && !content.error && mode() === 'edit'}>
            <div class="cm-host" ref={(el) => (editorParent = el)} />
          </Show>
        </div>
      </DialogPanel>
      <Show when={pendingDirtyAction()}>
        {(action) => (
          <DiscardEditsModal
            verb={action().verb}
            onCancel={() => setPendingDirtyAction(null)}
            onConfirm={() => {
              const { run } = action();
              batch(() => {
                setPendingDirtyAction(null);
                run();
              });
            }}
          />
        )}
      </Show>
    </div>
  );
}
