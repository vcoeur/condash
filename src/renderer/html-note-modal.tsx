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
  untrack,
} from 'solid-js';
import { categorise } from '@shared/file-category';
import { parseAnswerText } from '@shared/html-note/answer-text';
import type { NoteAnswer } from '@shared/html-note/questions';
import type { TreeEvent } from '@shared/types';
import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import { Button } from './actions';
import {
  createDiskState,
  DeletedUnderEdits,
  DiskNotice,
  isBeingWritten,
  readDisk,
} from './disk-state';
import type { GuardWindow, ReportFailedSave } from './hooks/window-guards';
import {
  dismissLostAnswers,
  editAnswer,
  finishPaste,
  finishSave,
  isAnythingUnsaved,
  noAnswers,
  reloadAnswers,
  reviewPaste,
  unsavedAnswers,
  type AnswerState,
  type PastedAnswer,
} from './html-note-modal-parts/answers';
import { AnswersPasteDialog, type CheckedPaste } from './html-note-modal-parts/answers-paste';
import {
  copyDiagram,
  diagramAt,
  drawDiagrams,
  drawNewDiagrams,
} from './html-note-modal-parts/diagrams';
import { DiagramLightbox, type LightboxDiagram } from './html-note-modal-parts/diagram-lightbox';
import { IconExportHtml, IconPasteAnswers } from './html-note-modal-parts/icons';
import type { OpenedNote, SavedAnswers } from './html-note-modal-parts/open-note';
import { answerAt, lockUnsavableControls, showAnswer } from './html-note-modal-parts/questions';
import { highlightCode } from './markdown';
import { routeMarkdownClick, scrollToAnchor } from './md-link-router';
import { Modal, UnsavedQuestion } from './modal';
import { OutsideBanner } from './outside-banner';
import { ownsKey } from './modal-helpers';
import { IconPdf, IconSave } from './note-modal-parts/icons';
import { RenderedHtml, updateContent } from './note-modal-parts/rendered-html';
import { followImages } from './live-images';
import { followPath } from './path-changes';
import './html-note-modal.css';
import './html-note-modal-parts/note-tokens.css';

const DONE_MARK_MS = 1500;

interface LoadedNote {
  note: OpenedNote;
  /** The page before it was shown: diagrams and answers have changed it since. */
  prepared: Node;
  saved: SavedAnswers;
}

/** Something that takes the note away, held until the reader has decided about
 *  the unsaved answers. Each request is an object of its own, to tell it from a
 *  later one for the same thing. */
interface LeaveRequest {
  leave: () => void;
  reportFailedSave?: ReportFailedSave;
}

/**
 * Viewer for HTML visual notes (`.note.html`). The note is cleaned and shown in a
 * shadow root, so its rules and the app's do not meet. Answers to its questions
 * are kept here until one save writes them all into the file. The note follows its file,
 * except over unsaved answers.
 */
export function HtmlNoteModal(props: {
  path: string;
  treeEvents?: readonly TreeEvent[];
  dark: boolean;
  onClose: () => void;
  onOpenInEditor: (path: string) => void;
  /** The text of a document outside the conception: it is shown read-only. */
  outsideText?: string;
  onReveal?: (path: string) => void;
  onOpenMarkdown: (path: string) => void;
  onOpenPdf: (path: string) => void;
  onOpenImage: (path: string) => void;
  onOpenHtml: (path: string) => void;
  onOpenMdx: (path: string) => void;
  onOpenHtmlNote: (path: string) => void;
  /** What takes the note away asks about unsaved answers first. */
  guardWindow: GuardWindow;
}) {
  let body: HTMLDivElement | undefined;
  let frame!: HTMLDivElement;
  let sourceView: HTMLDivElement | undefined;
  const isOutside = (): boolean => props.outsideText !== undefined;

  const [mode, setMode] = createSignal<'rendered' | 'source'>('rendered');
  const [answers, setAnswers] = createSignal<AnswerState>(noAnswers);
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  /** The file changed since it was read, so its answers cannot be saved. */
  const [isOutdated, setOutdated] = createSignal(false);
  const [lightbox, setLightbox] = createSignal<LightboxDiagram | null>(null);
  const [isPasting, setPasting] = createSignal(false);
  const [pendingLeave, setPendingLeave] = createSignal<LeaveRequest | null>(null);

  const [diskState, setDiskState] = createDiskState(() => props.path);

  const load = async (path: string, read?: string): Promise<LoadedNote> => {
    const source = props.outsideText ?? read ?? (await window.condash.readNote(path));
    const { openNote, readAnswers } = await import('./html-note-modal-parts/open-note');
    // First, since it refuses a note that would block the app.
    const opened = await openNote(path, source, isOutside());
    // A note outside the conception has no question to answer: its controls are locked.
    return {
      note: opened,
      prepared: opened.page.cloneNode(true),
      saved: isOutside() ? { source, questions: [] } : readAnswers(source),
    };
  };
  const [loaded, { mutate: setLoaded, refetch }] = createResource(
    () => props.path,
    async (path) => {
      const opened = await load(path);
      if (path === props.path) setAnswers({ ...noAnswers, saved: opened.saved });
      return opened;
    },
  );
  const note = createMemo(() => (loaded.state === 'ready' ? loaded().note : undefined));
  /** The same element for as long as the window shows the same note. */
  const shownPage = createMemo(() => note()?.page);

  const unsavedCount = createMemo(() => Object.keys(unsavedAnswers(answers())).length);

  createEffect(
    on(
      () => props.path,
      () => {
        setAnswers(noAnswers);
        setError(null);
        setOutdated(false);
        setLightbox(null);
        setPasting(false);
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    frame.replaceChildren();
    const page = shownPage();
    const opened = untrack(loaded);
    if (!page || !opened) return;
    lockUnsavableControls(page, opened.saved.questions);
    for (const [name, draft] of Object.entries(untrack(answers).drafts))
      showAnswer(page, name, draft);
    // On the page: outside of the shadow root, every event seems to come from the host.
    page.addEventListener('click', handlePageClick);
    page.addEventListener('keydown', handlePageKeydown);
    page.addEventListener('input', handlePageInput);
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).append(...opened.note.styles, page);
    frame.append(host);
    frame.scrollTop = 0;
  });
  createEffect(() => {
    void props.dark;
    const page = shownPage();
    if (page) void drawDiagrams(page).then(redrawLightbox);
  });

  const [sourceHtml] = createResource(
    () => (mode() === 'source' ? answers().saved?.source : undefined),
    (source) => highlightCode(source, props.path),
  );

  let doneTimer: ReturnType<typeof setTimeout> | undefined;
  const showDone = (what: string): void => {
    clearTimeout(doneTimer);
    setDone(what);
    doneTimer = setTimeout(() => setDone(null), DONE_MARK_MS);
  };
  onCleanup(() => clearTimeout(doneTimer));

  /** Rejects when the file no longer holds `source`, or cannot take the answers. */
  const writeToNote = async (
    path: string,
    source: string,
    changed: Record<string, NoteAnswer>,
  ): Promise<SavedAnswers> => {
    const { readAnswers, writeAnswers } = await import('./html-note-modal-parts/open-note');
    const updated = writeAnswers(source, changed);
    await window.condash.writeNote(path, source, updated);
    return readAnswers(updated);
  };

  /** Resolves to false when the answers did not reach the file. */
  const save = async (): Promise<boolean> => {
    const { saved } = answers();
    if (!saved || busy()) return false;
    const path = props.path;
    setBusy(true);
    setError(null);
    try {
      const written = await writeToNote(path, saved.source, unsavedAnswers(answers()));
      if (path !== props.path) return false;
      // The page on screen already shows the answers, so it is not loaded again.
      setAnswers(finishSave(answers(), written));
      setDiskState('same');
      showDone('Saved');
      return true;
    } catch (cause) {
      if (path !== props.path) return false;
      const message = messageOf(cause);
      setOutdated(message.includes(WRITE_DRIFT_MARKER));
      setError(
        isOutdated()
          ? 'The note changed on disk, so the answers were not saved.'
          : `Could not save the answers: ${message}`,
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** Show another state of the file, touching only what differs in the page on show. */
  const showFresh = (fresh: LoadedNote): void => {
    const shown = loaded();
    if (!shown) return;
    const { page } = shown.note;
    updateContent(page, shown.prepared, fresh.prepared);
    for (const name of page.getAttributeNames()) page.removeAttribute(name);
    for (const { name, value } of fresh.note.page.attributes) page.setAttribute(name, value);
    page.before(...fresh.note.styles);
    shown.note.styles.forEach((style) => style.remove());

    const kept = reloadAnswers(answers(), fresh.saved);
    lockUnsavableControls(page, fresh.saved.questions);
    for (const { name, answer } of fresh.saved.questions) showAnswer(page, name, answer);
    for (const [name, draft] of Object.entries(kept.drafts)) showAnswer(page, name, draft);
    batch(() => {
      setAnswers(kept);
      setLoaded({ ...fresh, note: { ...fresh.note, page } });
      setDiskState('same');
      if (isOutdated()) setError(null);
      setOutdated(false);
    });
    void drawNewDiagrams(page);
  };

  /** Read the note again and put the answers back, without saving them. */
  const reload = async (): Promise<void> => {
    if (busy()) return;
    const path = props.path;
    setBusy(true);
    try {
      const source = await readDisk(path);
      const fresh = source === null ? null : await load(path, source);
      if (path !== props.path) return;
      setError(null);
      if (fresh) showFresh(fresh);
      else setDiskState('deleted');
    } catch (cause) {
      setError(`Could not reload the note: ${messageOf(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  const isDeletedUnderAnswers = (): boolean =>
    isAnythingUnsaved(answers()) && diskState() === 'deleted';
  /** Nothing that an update could disturb is under way. */
  const mayRead = (): boolean =>
    (loaded.state === 'ready' || loaded.state === 'errored') &&
    !busy() &&
    !lightbox() &&
    !isPasting();
  /** Show what is on disk now, or only say so over unsaved answers. */
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    const { saved } = answers();
    /** A save or something else started meanwhile: what was read may be older than it. */
    const isOvertaken = (): boolean => answers().saved !== saved || !mayRead();
    const source = await readDisk(path);
    if (path !== props.path) return;
    if (isOvertaken()) return void markOutOfDate();
    if (source === null) setDiskState('deleted');
    else if (loaded.state === 'errored') {
      setDiskState('same');
      await refetch();
    } else if (source === saved?.source) setDiskState('same');
    else if (
      source === undefined ||
      isAnythingUnsaved(answers()) ||
      isBeingWritten(source, saved?.source)
    )
      setDiskState('changed');
    else {
      // A note that cannot be shown leaves the last one: Reload tells why.
      const fresh = await load(path, source).catch(() => null);
      if (path !== props.path) return;
      if (isOvertaken()) markOutOfDate();
      else if (fresh && !isAnythingUnsaved(answers())) showFresh(fresh);
      else setDiskState('changed');
    }
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    // The watcher knows nothing of a file outside the conception.
    path: () => (isOutside() ? null : props.path),
    mayRead,
    read: followDisk,
  });
  followImages({
    events: () => props.treeEvents,
    root: () => (isOutside() ? undefined : shownPage()),
  });
  createEffect(
    on(
      () => isAnythingUnsaved(answers()),
      (isUnsaved) => {
        if (!isUnsaved && diskState() === 'changed') markOutOfDate();
      },
    ),
  );

  /** Compare a pasted text with the note as it is on disk now. Changes nothing. */
  const checkPastedText = async (text: string): Promise<CheckedPaste> => {
    const path = props.path;
    try {
      const parsed = parseAnswerText(text);
      if (!parsed.ok) return parsed;
      const source = await window.condash.readNote(path);
      const shown = loaded();
      const { saved } = answers();
      const onDisk = shown && saved?.source === source ? { ...shown, saved } : await load(path);
      const review = reviewPaste(
        answers(),
        { file: fileNameOf(path), title: onDisk.note.title, saved: onDisk.saved },
        parsed.content,
      );
      if (!review.ok) return review;
      // Whatever would make the save fail shows now, before the reader confirms.
      const { writeAnswers } = await import('./html-note-modal-parts/open-note');
      writeAnswers(onDisk.saved.source, answersByName(review.pasted));
      return { ...review, save: () => savePasted(path, onDisk, review.pasted) };
    } catch (cause) {
      return { ok: false, problem: `These answers cannot be saved: ${messageOf(cause)}` };
    }
  };

  /** Resolves to what went wrong, or to null. */
  const savePasted = async (
    path: string,
    onDisk: LoadedNote,
    pasted: PastedAnswer[],
  ): Promise<string | null> => {
    setBusy(true);
    try {
      const written = await writeToNote(path, onDisk.saved.source, answersByName(pasted));
      if (path !== props.path) return null;
      batch(() => {
        setAnswers(finishPaste(answers(), onDisk.saved, pasted, written));
        if (onDisk.note === note()) {
          for (const { question, answer } of pasted) {
            showAnswer(onDisk.note.page, question.name, answer);
          }
        } else {
          setLoaded(onDisk);
        }
        setDiskState('same');
        setOutdated(false);
        setError(null);
        setPasting(false);
      });
      closeMootQuestion();
      showDone('Saved');
      return null;
    } catch (cause) {
      const message = messageOf(cause);
      return message.includes(WRITE_DRIFT_MARKER)
        ? 'The note changed on disk in the meantime, so nothing was saved. Check the answers again.'
        : `Could not save the answers: ${message}`;
    } finally {
      setBusy(false);
    }
  };

  const exportAs = async (
    format: 'PDF' | 'HTML',
    write: (opened: OpenedNote) => Promise<boolean>,
  ): Promise<void> => {
    const opened = note();
    if (!opened || busy()) return;
    setBusy(true);
    setError(null);
    try {
      if (await write(opened)) showDone(`${format} exported`);
    } catch (cause) {
      setError(`Could not export the ${format}: ${messageOf(cause)}`);
    } finally {
      setBusy(false);
    }
  };
  const exportPdf = (): Promise<void> =>
    exportAs('PDF', async (opened) => {
      const { buildNotePrintDocument } = await import('./html-note-modal-parts/export-pdf');
      const html = await buildNotePrintDocument(opened, title());
      return (await window.condash.exportNotePdf(opened.path, html)) !== null;
    });
  const exportHtml = (): Promise<void> =>
    exportAs('HTML', async (opened) => {
      const { exportNoteHtml } = await import('./html-note-modal-parts/export-html');
      return exportNoteHtml(opened, title());
    });

  const requestClose = (): void => {
    if (isAnythingUnsaved(answers())) setPendingLeave({ leave: props.onClose });
    else props.onClose();
  };
  props.guardWindow({
    place: 'htmlNote',
    element: () => body,
    hasUnsaved: () => isAnythingUnsaved(answers()),
    question: {
      ask: (leave, reportFailedSave) => setPendingLeave({ leave, reportFailedSave }),
      isAsking: () => pendingLeave() !== null,
    },
  });
  const closeMootQuestion = (): void => {
    if (!isAnythingUnsaved(answers())) setPendingLeave(null);
  };
  /** Save, then leave if that was the request and nothing is unsaved. */
  const saveFor = async (request: LeaveRequest | null): Promise<void> => {
    if (request && busy()) {
      setError('An export or a save is still running. Press Save again when it is done.');
      return;
    }
    const isSaved = await save();
    // The reader may have cancelled during the write, or typed more.
    const isStillAsked = pendingLeave() === request;
    // In one update: what opens in place of the note reads its opener from the question.
    batch(() => {
      if (isSaved) closeMootQuestion();
      if (!isStillAsked) return;
      if (!isSaved) {
        setPendingLeave(null);
        request?.reportFailedSave?.(`“${title()}”`);
      } else if (!isAnythingUnsaved(answers())) request?.leave();
    });
  };
  const dismissLost = (): void => {
    setAnswers(dismissLostAnswers(answers()));
    closeMootQuestion();
  };
  const discardAndLeave = (): void => {
    const request = pendingLeave();
    batch(() => {
      setPendingLeave(null);
      request?.leave();
    });
  };

  /** Follow a link to a file, which anybody may have written: not out of the conception. */
  const openLinkedFile = async (path: string, open: (path: string) => void): Promise<void> => {
    // `open` refuses every link of a note that is outside itself, wherever it leads.
    if (isOutside()) return open(path);
    const notePath = props.path;
    const location = await window.condash.locateInConception(path);
    if (notePath !== props.path) return;
    if (location === 'inside') open(path);
    else if (location === 'missing') setError(`The linked file does not exist: ${path}`);
    else setError(`Not opened, because it is outside the conception: ${path}`);
  };
  const openOtherFile = (path: string): void => {
    const category = categorise(path);
    if (category === 'image') props.onOpenImage(path);
    else if (category === 'html') props.onOpenHtml(path);
    else props.onOpenInEditor(path);
  };
  const scrollToFragment = (fragment: string): void => {
    const page = note()?.page;
    if (fragment === '') frame.scrollTop = 0;
    else if (page) scrollToAnchor(page, decodeFragment(fragment));
  };

  const handlePageClick = (event: MouseEvent): void => {
    const isLink = routeMarkdownClick(
      event,
      { path: props.path },
      {
        onAnchor: scrollToFragment,
        onExternal: (url) => void window.condash.openExternal(url),
        onPdf: (path) => void openLinkedFile(path, props.onOpenPdf),
        onOtherFile: (path) => void openLinkedFile(path, openOtherFile),
        // These open in place of this note.
        onMarkdown: (path) => void openLinkedFile(path, props.onOpenMarkdown),
        onMdx: (path) => void openLinkedFile(path, props.onOpenMdx),
        onHtmlNote: (path, fragment) => {
          if (path === props.path) scrollToFragment(fragment);
          else void openLinkedFile(path, props.onOpenHtmlNote);
        },
      },
    );
    if (!isLink) openDiagramAt(event.target as Element);
  };

  const handlePageKeydown = (event: KeyboardEvent): void => {
    const target = event.target as Element;
    // Enter on a link inside a drawing follows the link.
    if (event.key !== 'Enter' || !target.matches('svg')) return;
    event.preventDefault();
    openDiagramAt(target);
  };

  const handlePageInput = (event: Event): void => {
    const changed = answerAt(event.target as Element);
    if (!changed) return;
    setAnswers(editAnswer(answers(), changed.name, changed.answer));
    closeMootQuestion();
    setError(null);
  };

  let openedDiagram: SVGSVGElement | null = null;
  let openedBlock: Element | null = null;
  const openDiagramAt = (target: Element): void => {
    const opened = note();
    const diagram = diagramAt(target);
    if (!opened || !diagram) return;
    openedDiagram = diagram;
    openedBlock = diagram.closest('pre.mermaid');
    const { width, height } = diagram.getBoundingClientRect();
    const caption = diagram.closest('figure')?.querySelector('figcaption')?.textContent?.trim();
    setLightbox({
      title: caption || diagram.getAttribute('aria-label') || title(),
      content: copyDiagram(diagram, opened.page),
      styles: opened.styles,
      width,
      height,
    });
  };
  /** Mermaid diagrams are drawn anew for another theme, the one on show too. */
  const redrawLightbox = (): void => {
    if (!lightbox() || openedDiagram?.isConnected) return;
    const redrawn = openedBlock?.querySelector('svg');
    if (redrawn) openDiagramAt(redrawn);
  };
  const closeLightbox = (): void => {
    setLightbox(null);
    openedDiagram?.focus({ preventScroll: true });
  };

  // On `window` and before the Modal shell, which would ask about the answers again.
  const handleKeydown = (event: KeyboardEvent): void => {
    if (!ownsKey(event, body)) return;
    if (event.key === 'Escape' && pendingLeave()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      setPendingLeave(null);
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    if (event.shiftKey || event.altKey || unsavedCount() === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void saveFor(null);
  };
  onMount(() => window.addEventListener('keydown', handleKeydown, true));
  onCleanup(() => window.removeEventListener('keydown', handleKeydown, true));

  const leaveQuestion = (): string => {
    const lostCount = answers().lost.length;
    return [
      unsavedCount() === 1 && '1 answer is not saved to the note.',
      unsavedCount() > 1 && `${unsavedCount()} answers are not saved to the note.`,
      lostCount === 1 && '1 answer has no place in the note any more.',
      lostCount > 1 && `${lostCount} answers have no place in the note any more.`,
    ]
      .filter(Boolean)
      .join(' ');
  };
  const title = (): string => note()?.title || fileNameOf(props.path);
  const kind = (): string => note()?.kind || 'note';
  const issues = () => note()?.issues ?? [];
  const errorCount = (): number => issues().filter(({ severity }) => severity === 'error').length;
  const issueSummary = (): string =>
    [counted(errorCount(), 'error'), counted(issues().length - errorCount(), 'warning')]
      .filter((part) => part !== '')
      .join(', ');

  return (
    <Modal
      class="html-note-modal"
      ariaLabel={`${kind()}: ${title()}`}
      title={title()}
      path={props.path}
      onClose={requestClose}
      firstFocus={() => (mode() === 'source' ? sourceView : frame)}
      headExtra={
        <>
          <span class="html-note-kind" data-kind={kind()}>
            {kind()}
          </span>
          <div class="modal-seg" role="tablist" aria-label="View mode">
            <Button
              type="button"
              role="tab"
              variant="default"
              classList={{ active: mode() === 'rendered' }}
              aria-selected={mode() === 'rendered'}
              onClick={() => setMode('rendered')}
            >
              Rendered
            </Button>
            <Button
              type="button"
              role="tab"
              variant="default"
              classList={{ active: mode() === 'source' }}
              aria-selected={mode() === 'source'}
              onClick={() => setMode('source')}
            >
              Source
            </Button>
          </div>
          <DiskNotice
            state={diskState()}
            isBusy={busy()}
            onReload={() => void reload()}
            reloadTitle="Reload from disk and keep my answers"
          />
          <Show when={unsavedCount() > 0}>
            <span class="modal-dirty" title="Unsaved answers" aria-label="Unsaved answers">
              ●
            </span>
          </Show>
          <Show when={done()}>
            {(what) => (
              <span class="modal-saved" title={what()} aria-label={what()}>
                ✓
              </span>
            )}
          </Show>
          <Show when={answers().saved?.questions.length}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => void saveFor(null)}
              disabled={unsavedCount() === 0 || busy()}
              title="Save answers (Ctrl+S)"
              aria-label="Save answers"
            >
              <IconSave />
            </Button>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => setPasting(true)}
              disabled={busy()}
              title="Paste answers"
              aria-label="Paste answers"
            >
              <IconPasteAnswers />
            </Button>
          </Show>
          <Show when={mode() === 'rendered' && note()}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => void exportPdf()}
              disabled={busy()}
              title="Export as PDF"
              aria-label="Export as PDF"
            >
              <IconPdf />
            </Button>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => void exportHtml()}
              disabled={busy()}
              title="Export as HTML"
              aria-label="Export as HTML"
            >
              <IconExportHtml />
            </Button>
          </Show>
          <Show when={props.onReveal}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => props.onReveal?.(props.path)}
              title="Reveal in file manager"
            >
              ⤷
            </Button>
          </Show>
          {/* Often a browser, which would run the scripts that are left out here. */}
          <Show when={!isOutside()}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => props.onOpenInEditor(props.path)}
              title="Open in editor"
            >
              ↗
            </Button>
          </Show>
        </>
      }
    >
      <Show when={isOutside()}>
        <OutsideBanner />
      </Show>
      <Show when={pendingLeave()}>
        <UnsavedQuestion
          ariaLabel="Unsaved answers"
          message={leaveQuestion()}
          onCancel={() => setPendingLeave(null)}
        >
          <Show when={unsavedCount() > 0}>
            <Button variant="default" onClick={() => void saveFor(pendingLeave())}>
              Save
            </Button>
          </Show>
          <Button variant="default" onClick={discardAndLeave}>
            Discard
          </Button>
        </UnsavedQuestion>
      </Show>
      <Show when={isDeletedUnderAnswers()}>
        <DeletedUnderEdits />
      </Show>
      <Show when={!isDeletedUnderAnswers() && error()}>
        <div class="modal-error" role="alert">
          {error()}
          <Show when={isOutdated()}>
            {' '}
            <Button variant="default" onClick={() => void reload()} disabled={busy()}>
              Reload and keep my answers
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={answers().lost.length > 0}>
        <div class="modal-error html-note-lost" role="alert">
          The note no longer has a place for these answers:
          <ul>
            <For each={answers().lost}>
              {({ name, missing }) => (
                <li>
                  {name}: {typeof missing === 'string' ? missing : missing.join(', ')}
                </li>
              )}
            </For>
          </ul>
          <Button variant="default" onClick={dismissLost}>
            Dismiss
          </Button>
        </div>
      </Show>
      <Show when={loaded.error}>
        <div class="modal-error" role="alert">
          Could not open the note: {messageOf(loaded.error)}
        </div>
      </Show>
      <div class="html-note-body" ref={body}>
        <Show when={issues().length > 0}>
          <details class="html-note-issues" data-severity={errorCount() > 0 ? 'error' : 'warning'}>
            <summary>{issueSummary()} from condash notes check</summary>
            <ul>
              <For each={issues()}>
                {(issue) => (
                  <li data-severity={issue.severity}>
                    <Show when={issue.line !== undefined}>
                      <span class="html-note-issue-line">L{issue.line}</span>
                    </Show>
                    {issue.message}
                  </li>
                )}
              </For>
            </ul>
          </details>
        </Show>
        {/* Hidden rather than removed: the page holds what the reader filled in. */}
        <div
          ref={frame}
          class="html-note-tokens html-note-frame"
          tabindex={0}
          hidden={mode() === 'source'}
        />
        <Show when={mode() === 'source'}>
          <div ref={sourceView} class="html-note-source" tabindex={0}>
            <RenderedHtml class="md-rendered raw-code" html={sourceHtml() ?? ''} />
          </div>
        </Show>
      </div>
      <Show when={lightbox()}>
        {(diagram) => (
          <DiagramLightbox diagram={diagram()} isOutside={isOutside()} onClose={closeLightbox} />
        )}
      </Show>
      <Show when={isPasting()}>
        <AnswersPasteDialog
          onCheck={checkPastedText}
          onClose={() => setPasting(false)}
          guardWindow={props.guardWindow}
        />
      </Show>
    </Modal>
  );
}

function answersByName(pasted: readonly PastedAnswer[]): Record<string, NoteAnswer> {
  return Object.fromEntries(pasted.map(({ question, answer }) => [question.name, answer]));
}

function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function counted(count: number, noun: string): string {
  return count === 0 ? '' : `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function decodeFragment(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}
