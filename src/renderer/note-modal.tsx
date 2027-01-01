import {
  batch,
  createEffect,
  createMemo,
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
import { requireUtf8Text } from '@shared/utf8-text';
import type { ModalState } from './modal-types';
import { DiscardEditsModal, type DiscardVerb } from './confirm-modal';
import type { GuardWindow } from './hooks/window-guards';
import { DialogPanel } from './modal';
import { isEnterOnControl, leaveField, ownsKey, useModalEscHandler } from './modal-helpers';
import { Button } from './actions';
import { IconClose } from './icons';
import { NoteBar } from './note-bar';
import { createNoteSaving, SavingNotices, type CopyListener } from './note-saving';
import {
  clearFindHighlights,
  focusFindMatch,
  highlightFindMatches,
  matchFrom,
  placeOfCurrentMatch,
  FIND_HIGHLIGHT_CLASS,
  FIND_CURRENT_CLASS,
} from './note-modal-parts/find';
import { KeptVersionLine, keepVersion, type KeptVersion } from './note-modal-parts/kept-versions';
import { withLineEndsOf } from './note-modal-parts/line-ends';
import {
  isTypedLineLost,
  typedLinesAfterSave,
  typedLinesIn,
  type LineCounts,
} from './note-modal-parts/typed-lines';
import { RenderedHtml } from './note-modal-parts/rendered-html';
import {
  DeletedUnderEdits,
  DiskNotice,
  isBeingWritten,
  isMissing,
  savedOnDisk,
} from './disk-state';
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

const MODES = [
  { name: 'view', label: 'Read' },
  { name: 'edit', label: 'Edit' },
] as const;

function inferLanguage(path: string): 'markdown' | 'json' {
  return path.toLowerCase().endsWith('.json') ? 'json' : 'markdown';
}

function isMarkdown(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

/** Half a character, which a file cannot hold: it would read back as another text. */
function asInFile(text: string): string {
  return text.replace(/\p{Surrogate}/gu, '\ufffd');
}

/** The editor turns every line break into one kind. */
function isSameText(one: string, other: string): boolean {
  return asInFile(one).replace(/\r\n?/g, '\n') === asInFile(other).replace(/\r\n?/g, '\n');
}

/** A settings file that is half typed would break what reads it: the user says when to save. */
function isSavedByHand(path: string): boolean {
  return path.toLowerCase().endsWith('.json');
}

function isConceptionConfig(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('/condash.json') || lower.endsWith('/configuration.json');
}

const DONE_MARK_MS = 1500;

interface ReadRequest {
  path: string;
  kind: 'note' | 'skill' | undefined;
  root: string | null | undefined;
}

interface NoteModalProps extends CopyListener {
  conceptionPath?: string | null;
  treeEvents?: TreeEvent[];
  state: ModalState;
  /** Those the README on show lists now. */
  deliverables?: Deliverable[];
  onClose: () => void;
  /** A program replaced typed text just as the note goes: no line can tell about it here. */
  onLeaveKept?: (version: KeptVersion) => void;
  onOpenInEditor: (path: string) => void;
  onReveal?: (path: string) => void;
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
}

export function NoteModal(props: NoteModalProps) {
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
  /** The text of the editor, and null without one: outside Edit there is nothing to save. */
  const [draft, setDraft] = createSignal<string | null>(null);
  /** The last text that came from the disk and not from this window. */
  const [textBefore, setTextBefore] = createSignal<string | null>(null);
  /** What the user typed in this note and is in the file. */
  let typedLines: LineCounts = new Map();
  /** The user's versions that a program replaced, the oldest first. They stay when the window
   *  shows another note: one may be nowhere else. */
  const [keptVersions, setKeptVersions] = createSignal<KeptVersion[]>([]);
  const [isKeptShown, setKeptShown] = createSignal(false);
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
  const [done, setDone] = createSignal<string | null>(null);
  const [findOpen, setFindOpen] = createSignal(false);
  const [findQuery, setFindQuery] = createSignal('');
  const [findMatch, setFindMatch] = createSignal<{ index: number; total: number } | null>(null);
  /** Asked before the unsaved edits of a file that is saved by hand are thrown away. */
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
  let doneTimer: ReturnType<typeof setTimeout> | undefined;
  const showDone = (what: string): void => {
    clearTimeout(doneTimer);
    setDone(what);
    doneTimer = setTimeout(() => setDone(null), DONE_MARK_MS);
  };
  onCleanup(() => clearTimeout(doneTimer));
  const [exporting, setExporting] = createSignal(false);

  const savesItself = (): boolean => !isSavedByHand(props.state?.path ?? '');
  const { saver, opened, copy, leaveThen, question } = createNoteSaving<ReadRequest>({
    request: () => ({
      path: props.state?.path ?? '',
      kind: props.state?.readWith,
      root: props.conceptionPath,
    }),
    host: props,
    isChanged: () => savesItself() && dirty(),
    texts: (): { saved: string; current: string } => {
      requireUtf8Text(textBefore() ?? '');
      const saved = content() ?? '';
      const current = dirty() ? withLineEndsOf(saved, asInFile(draft()!)) : saved;
      return { saved, current };
    },
    onSaved: (text) => {
      typedLines = typedLinesAfterSave(typedLines, content() ?? '', text);
      mutateContent(text);
      setDiskState('same');
    },
    // Two versions of a text have no questions to keep apart.
    merge: async (theirs): Promise<boolean> => {
      if (dirty()) return false;
      if (!(await keepBefore(theirs))) {
        markOutOfDate();
        // A window that goes cannot hold what was not written: a copy can.
        return !dirty() && !saver.isLeaving();
      }
      setDiskState('same');
      showText(theirs, false);
      return true;
    },
    onCopied: ({ text }) => {
      typedLines = typedLinesAfterSave(typedLines, content() ?? '', text);
      mutateContent(text);
      setDiskState('same');
    },
  });
  props.guardWindow({
    place: 'markdown',
    element: () => bodyRef,
    hasUnsaved: () => (savesItself() ? saver.isUnsaved() : dirty()),
    question: {
      ask: (leave, reportFailedSave) => {
        if (savesItself()) question.ask(leave, reportFailedSave);
        else setPendingDirtyAction({ verb: 'close', run: leave });
      },
      isAsking: () => pendingDirtyAction() !== null || question.isAsking(),
      mayBeReplaced: savesItself,
    },
  });
  /** Save what is unsaved, or ask about it when it is saved by hand, then go on. */
  const saveThen = (verb: DiscardVerb, run: () => void): void => {
    if (savesItself()) leaveThen(run);
    else guardDirty(verb, run);
  };

  let lastDocument: string | null = null;
  let bodyRef: HTMLDivElement | undefined;
  let findInput: HTMLInputElement | undefined;
  let editor: MountedEditor | null = null;
  /** Another file keeps nothing of the last one. */
  const resetDocument = (): void => {
    const { path, kind, root } = opened();
    const key = `${root ?? ''}:${kind ?? 'note'}:${path}`;
    if (key === lastDocument) return;
    lastDocument = key;
    owner++;
    requestGeneration++;
    draftRevision++;
    setDiskState('same');
    setReloading(false);
    setSaving(false);
    setPendingDirtyAction(null);
    setTextBefore(null);
    typedLines = new Map();
    setError(null);
    setDone(null);
    setFindOpen(false);
    setFindQuery('');
    setFindMatch(null);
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
  /**
   * Keep the user's version when text that the user typed is not in the version of a program.
   *
   * @param isWanted Asked again after the write, which takes a moment.
   * @returns Whether the version of the program may take its place now.
   */
  const keepAside = async (
    mine: string,
    theirs: string,
    isWanted: () => boolean,
  ): Promise<boolean> => {
    if (!isTypedLineLost(typedLines, mine, theirs)) return true;
    const version = await keepVersion(props.state?.path ?? '', mine);
    if (!isWanted()) return false;
    if (saver.isLeaving()) {
      if (version.file === null) return false;
      props.onLeaveKept?.(version);
    }
    setKeptVersions((versions) => [...versions, version]);
    return true;
  };
  const [content, { mutate: mutateContent, refetch: refetchContent }] = createResource<
    string | null,
    ReadRequest
  >(
    () => {
      resetDocument();
      return opened();
    },
    async ({ path, kind }, { value: shown }) => {
      if (!path) return null;
      const readOwner = owner;
      const text = props.state?.outsideText ?? (await readContent(path, kind));
      const isWanted = (): boolean => !disposed && readOwner === owner;
      if (!isWanted() || !(await keepAside(shown ?? '', text, isWanted))) return null;
      setTextBefore(text);
      typedLines = typedLinesIn(typedLines, text);
      return text;
    },
  );

  /** Null too when the file could not be read: `content()` then throws. */
  const readableContent = (): string | null | undefined => (content.error ? null : content());

  /** Compared and never set, so that a save which ends late cannot bring it back. */
  const dirty = createMemo(() => {
    const typed = draft();
    return typed !== null && !isSameText(typed, readableContent() ?? '');
  });

  /** Only for Read: in Edit, every save would draw the note again under the typing. */
  const textToRead = (): string | null | undefined =>
    mode() === 'view' ? readableContent() : undefined;

  // markdown-it + highlight.js are lazy-loaded (out of the boot chunk), so the
  // rendered HTML is a resource keyed on the loaded text rather than a memo.
  const [html] = createResource(textToRead, async (text) => {
    if (text == null) return '';
    const path = props.state?.path ?? null;
    const baseDir = path ? path.replace(/\/[^/]*$/, '') : undefined;
    const isOutside = props.state?.outsideText !== undefined;
    return renderMarkdown(text, { baseDir, isOutside });
  });

  // Read view for a non-markdown file: syntax-highlight the source by extension.
  const [codeHtml] = createResource(textToRead, async (text) =>
    text == null ? '' : highlightCode(text, props.state?.path ?? ''),
  );

  /**
   * The editor lives exactly as long as its place on the screen, which goes with Edit and
   * with each read of the file: a kept editor would offer to save an old text over a newer
   * one. CodeMirror comes in a chunk of its own, loaded with the first editor.
   */
  const mountEditorIn = (parent: HTMLDivElement): void => {
    let isGone = false;
    onCleanup(() => {
      isGone = true;
      editor?.destroy();
      editor = null;
      setDraft(null);
    });
    void loadEditor()
      .then(({ mountEditor }) => {
        const initial = readableContent();
        if (isGone || !props.state || initial == null) return;
        editor = mountEditor({
          parent,
          initial,
          language: inferLanguage(props.state.path),
          dark: props.dark,
          onSave: saveNow,
          onChange: (next) => {
            if (reseeding || isGone) return;
            draftRevision++;
            setDraft(next);
            if (savesItself()) saver.touch();
          },
        });
        setDraft(initial);
        // The text gives way to the editor; a button keeps the focus, since a
        // held Enter would type in the note.
        if (document.activeElement === bodyRef) editor.view.focus();
      })
      .catch((err) => {
        if (!isGone) setError(`Failed to load editor: ${(err as Error).message}`);
      });
  };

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

  const saveNow = (): void => {
    if (savesItself()) void saver.save();
    else void saveByHand();
  };
  const copyText = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      showDone('Text copied');
    } catch (cause) {
      setError(`Could not copy the text: ${(cause as Error).message}`);
    }
  };

  const saveByHand = async (): Promise<void> => {
    const next = draft();
    if (
      !props.state ||
      props.state.readOnly ||
      disposed ||
      reloading() ||
      saving() ||
      content.loading ||
      readableContent() == null ||
      next === null
    )
      return;
    const saveOwner = owner;
    const saveRequest = ++requestGeneration;
    const path = props.state.path;
    const expected = content() ?? '';
    setError(null);

    try {
      parseJson(next);
    } catch (err) {
      setError(`Not saved: ${(err as Error).message}`);
      return;
    }

    try {
      setSaving(true);
      await window.condash.writeNote(path, expected, next);
      if (disposed || saveOwner !== owner || saveRequest !== requestGeneration) return;
      mutateContent(next);
      setDiskState('same');
      showDone('Saved');
    } catch (err) {
      const isGone = await isMissing(path).catch(() => false);
      if (!disposed && owner === saveOwner && requestGeneration === saveRequest) {
        if (isGone) setDiskState('deleted');
        else {
          if (diskState() === 'deleted') setDiskState('changed');
          setError((err as Error).message);
        }
      }
    } finally {
      if (!disposed && owner === saveOwner && requestGeneration === saveRequest) setSaving(false);
    }
  };

  // Export the current note as a PDF: build the self-contained document
  // (fresh render + inline print CSS) and hand it to the main process, which
  // owns the save dialog and the hidden print window. A `null` result means
  // the user cancelled the dialog — only a real save says so in the bar.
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
      if (saved) showDone('PDF exported');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  /** Edit goes with its text: that is saved first. */
  const requestMode = (wanted: Mode) => {
    if (props.state?.readOnly || saving() || reloading() || wanted === mode()) return;
    if (wanted === 'edit') {
      setMode('edit');
      setFindOpen(false);
      return;
    }
    saveThen('leave', () => {
      dropUnsaved();
      setMode('view');
      setFindOpen(false);
    });
  };
  /** The user may leave without the text that could not be saved. */
  const dropUnsaved = (): void => {
    if (saver.isUnsaved()) saver.reset();
    setDraft(null);
  };

  /** {@link keepAside} for what the window shows, which the user may change meanwhile. */
  const keepBefore = (theirs: string): Promise<boolean> => {
    const [shownOwner, shown, typed] = [owner, content(), draft()];
    return keepAside(
      shown ?? '',
      theirs,
      () => !disposed && owner === shownOwner && content() === shown && draft() === typed,
    );
  };

  /** @param isUndoable The editor's undo can bring the text before back. */
  const showText = (text: string, isUndoable: boolean): void => {
    // At once, or the text would count as unsaved between the two.
    batch(() => {
      reseeding = true;
      try {
        mutateContent(text);
        editor?.setValue(text, { isUndoable, scroller: bodyRef });
      } finally {
        reseeding = false;
      }
      setTextBefore(text);
      typedLines = typedLinesIn(typedLines, text);
      if (editor) setDraft(text);
    });
    draftRevision++;
  };

  const title = (): string => props.state?.title ?? props.state?.path.split('/').pop() ?? '';

  const isAnythingToUndo = (): boolean => {
    const text = textBefore();
    const typed = draft();
    return typed !== null && text !== null && !isSameText(typed, text);
  };
  const undoAll = (): void => {
    const text = textBefore();
    if (text !== null) editor?.setValue(text, { isUndoable: true, scroller: bodyRef });
    if (savesItself()) void saver.save();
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
      else if (!(await keepBefore(text))) markOutOfDate();
      else {
        setDiskState('same');
        showText(text, true);
        // What the user gave up for this text.
        if (saver.isUnsaved()) saver.reset();
      }
    } catch (error) {
      if (!disposed && owner === reloadOwner && requestGeneration === request)
        setError((error as Error).message);
    } finally {
      if (!disposed && owner === reloadOwner && requestGeneration === request) {
        setReloading(false);
        // Still there, since there was no text to take its place.
        if (savesItself() && dirty()) saver.resume();
      }
    }
  };

  /** Show what is on disk now, or only say so over unsaved edits. */
  const followDisk = async (): Promise<void> => {
    if (!props.state) return;
    const readOwner = owner;
    const request = requestGeneration;
    const shown = content();
    // When it cannot be read, Reload tells why.
    const text = await readDisk(props.state.path, props.state.readWith).catch(() => undefined);
    if (disposed || owner !== readOwner) return;
    if (requestGeneration !== request || saver.isSaving() || content() !== shown) {
      // A save or a Reload started meanwhile: this answer may be older than its result.
      markOutOfDate();
    } else if (text === content()) setDiskState('same');
    else if (isBeingWritten(text ?? undefined, shown ?? undefined)) setDiskState('changed');
    // The save finds the change, and keeps both versions.
    else if (text !== undefined && savesItself() && dirty()) {
      void saver.saveByItself().then((isSaved) => {
        if (!isSaved && owner === readOwner) setDiskState(text === null ? 'deleted' : 'changed');
      });
    } else if (text === null) setDiskState('deleted');
    else if (text === undefined || dirty()) setDiskState('changed');
    else if (!(await keepBefore(text))) markOutOfDate();
    else {
      setDiskState('same');
      showText(text, false);
    }
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    // The watcher knows nothing of a file outside the conception.
    path: () => (props.state?.outsideText === undefined ? (props.state?.path ?? null) : null),
    mayRead: () =>
      !content.loading && !content.error && !saving() && !saver.isSaving() && !reloading(),
    read: followDisk,
  });
  createEffect(
    on(dirty, (isDirty) => {
      if (!isDirty) setPendingDirtyAction(null);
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
    saveThen('reload', () => {
      if (!disposed && owner === reloadOwner) void reload();
    });
  };

  /** The focus goes back to the text that was searched. */
  const closeFind = (): void => {
    setFindOpen(false);
    setFindQuery('');
    bodyRef?.focus();
  };

  let keptLine: HTMLDivElement | undefined;
  /** What had the focus there may go with the change. */
  const changeKept = (change: () => void): void => {
    const hadFocus = keptLine?.contains(document.activeElement);
    change();
    if (hadFocus && !keptLine?.contains(document.activeElement)) bodyRef?.focus();
  };
  const hideKept = (): void => changeKept(() => setKeptShown(false));
  const dismissKept = (): void =>
    changeKept(() =>
      batch(() => {
        setKeptShown(false);
        setKeptVersions((versions) => versions.slice(1));
      }),
    );

  const requestClose = (): void => saveThen('close', () => props.onClose());

  useModalEscHandler(
    () => {
      if (findOpen()) closeFind();
      else if (isKeptShown()) hideKept();
      else if (!bodyRef || !leaveField(bodyRef, bodyRef)) requestClose();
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
      requestMode(mode() === 'edit' ? 'view' : 'edit');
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
      saveNow();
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
  });

  const handleBackClick = () => {
    saveThen('leave', () => {
      // The note that comes back takes the place of this one, and would ask about it again.
      dropUnsaved();
      if (props.onBack) props.onBack();
      else props.onClose();
    });
  };

  return (
    <div
      class="modal-backdrop"
      onClick={(event) => {
        // The first click of a double click may have closed a message drawn there.
        if (event.target === event.currentTarget && event.detail < 2) requestClose();
      }}
    >
      <DialogPanel
        class="modal note-modal"
        ariaLabel={title()}
        firstFocus={() => editor?.view.contentDOM ?? bodyRef}
        shows={() => opened().path}
      >
        <header class="modal-head">
          <NoteBar
            title={title()}
            path={props.state?.path ?? ''}
            back={
              props.state?.backLabel
                ? { label: props.state.backLabel, onBack: handleBackClick }
                : undefined
            }
            isReadOnly={props.state?.readOnly}
            diskNotice={
              <DiskNotice
                state={diskState()}
                isBusy={reloading() || saving() || content.loading}
                onReload={requestReload}
              />
            }
            saveState={savesItself() ? savedOnDisk(saver.state(), diskState()) : null}
            done={done()}
            onSave={!savesItself() && dirty() ? () => void saveByHand() : undefined}
            isSaveDisabled={reloading() || saving()}
            actions={{
              reload: props.state?.outsideText === undefined && {
                run: requestReload,
                isDisabled: reloading() || saving() || content.loading || isDeletedUnderEdits(),
              },
              undoAll: isAnythingToUndo() && { run: undoAll },
              exportPdf: mode() === 'view' &&
                isMarkdown(props.state?.path ?? '') && {
                  run: () => void exportPdf(),
                  isDisabled: exporting(),
                },
              openInEditor: {
                run: () => props.state && props.onOpenInEditor(props.state.path),
              },
              showInFolder: props.onReveal && {
                run: () => props.state && props.onReveal?.(props.state.path),
              },
            }}
          >
            <Show when={!props.state?.readOnly}>
              <div class="seg" role="group" aria-label="Read or edit">
                <For each={MODES}>
                  {({ name, label }) => (
                    <button
                      type="button"
                      class="seg-item"
                      classList={{ 'seg-item--active': mode() === name }}
                      aria-pressed={mode() === name}
                      onClick={() => requestMode(name)}
                      title={mode() === name ? undefined : `${label} (Ctrl+E)`}
                    >
                      {label}
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </NoteBar>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={requestClose}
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

        <SavingNotices
          saver={saver}
          copy={copy()}
          onCopyText={() => void copyText(draft() ?? readableContent() ?? '')}
          onOpenOriginal={() => props.onOpenMarkdown(opened().path)}
        />
        <Show when={keptVersions()[0]}>
          {(version) => (
            <div ref={(element) => (keptLine = element)}>
              <KeptVersionLine
                version={version()}
                count={keptVersions().length}
                isShown={isKeptShown()}
                onToggle={() => setKeptShown(!isKeptShown())}
                onCopy={() => void copyText(version().text)}
                onDismiss={dismissKept}
              />
            </div>
          )}
        </Show>
        <Show when={(savesItself() || !isDeletedUnderEdits()) && error()}>
          <div class="modal-error">{error()}</div>
        </Show>
        <Show when={!savesItself() && isDeletedUnderEdits()}>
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
            <div
              class="cm-host"
              ref={mountEditorIn}
              onFocusOut={() => savesItself() && void saver.save()}
            />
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
