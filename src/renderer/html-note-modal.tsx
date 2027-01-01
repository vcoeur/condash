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
import { formatAnswerText, parseAnswerText } from '@shared/html-note/answer-text';
import type { NoteAnswer } from '@shared/html-note/questions';
import type { TreeEvent } from '@shared/types';
import { UndoAnswersModal } from './confirm-modal';
import {
  createDiskState,
  DiskNotice,
  isBeingWritten,
  readDisk,
  type DiskState,
  savedOnDisk,
} from './disk-state';
import type { GuardWindow } from './hooks/window-guards';
import {
  editAnswer,
  dropAnswers,
  finishPaste,
  finishSave,
  givenAnswers,
  isAnythingToUndo,
  isAnythingUnsaved,
  mergeAnswers,
  noAnswers,
  reviewPaste,
  shownAnswer,
  undoAnswers,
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
import type { OpenedNote, SavedAnswers } from './html-note-modal-parts/open-note';
import {
  answerAt,
  clearAnswers,
  lockUnsavableControls,
  showAnswer,
} from './html-note-modal-parts/questions';
import { highlightCode } from './markdown';
import { routeMarkdownClick, scrollToAnchor } from './md-link-router';
import { Modal } from './modal';
import { copyTitle } from './modal-types';
import { NoteBar } from './note-bar';
import { createNoteSaving, SavingNotices, type CopyListener } from './note-saving';
import { OutsideBanner } from './outside-banner';
import { leaveField, ownsKey } from './modal-helpers';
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

interface HtmlNoteModalProps extends CopyListener {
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
}

/**
 * Viewer for HTML visual notes (`.note.html`). The note is cleaned and shown in a
 * shadow root, so its rules and the app's do not meet. Answers to its questions
 * save themselves into the file. The note follows its file, where the unsaved answers find
 * their place again.
 */
export function HtmlNoteModal(props: HtmlNoteModalProps) {
  let body: HTMLDivElement | undefined;
  let frame!: HTMLDivElement;
  let sourceView: HTMLDivElement | undefined;
  const isOutside = (): boolean => props.outsideText !== undefined;

  const [mode, setMode] = createSignal<'rendered' | 'source'>('rendered');
  const [answers, setAnswers] = createSignal<AnswerState>(noAnswers);
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [lightbox, setLightbox] = createSignal<LightboxDiagram | null>(null);
  const [isPasting, setPasting] = createSignal(false);
  const [isAskingToUndo, setAskingToUndo] = createSignal(false);

  /** Loaded with the first note: parse5 comes with it. */
  let answerText:
    | Pick<typeof import('./html-note-modal-parts/open-note'), 'readAnswers' | 'writeAnswers'>
    | undefined;
  const takeSaved = (source: string): void => {
    setAnswers(finishSave(answers(), answerText!.readAnswers(source)));
    setDiskState('same');
  };
  const { saver, opened, copy, leaveThen, question } = createNoteSaving<{ path: string }>({
    request: () => ({ path: props.path }),
    host: props,
    // Until the next note is read, the last one is on show.
    isChanged: () => answers().saved !== null && isAnythingUnsaved(answers()),
    texts: () => {
      const saved = answers().saved?.source ?? '';
      return { saved, current: answerText!.writeAnswers(saved, unsavedAnswers(answers())) };
    },
    onSaved: takeSaved,
    merge: async (theirs): Promise<boolean> => {
      const asked: { path: string } = opened();
      // One that cannot be shown has no place for the answers.
      const fresh = await load(props.path, theirs).catch(() => null);
      return fresh !== null && asked === opened() && showFresh(fresh);
    },
    onCopied: ({ path, text }) => {
      const shown = loaded();
      takeSaved(text);
      if (shown) setLoaded({ ...shown, note: { ...shown.note, path } });
    },
  });
  const [diskState, setDiskState] = createDiskState(() => opened().path);

  const load = async (path: string, read?: string): Promise<LoadedNote> => {
    const source = props.outsideText ?? read ?? (await window.condash.readNote(path));
    const { openNote, readAnswers, writeAnswers } =
      await import('./html-note-modal-parts/open-note');
    answerText = { readAnswers, writeAnswers };
    // First, since it refuses a note that would block the app.
    const openedNote = await openNote(path, source, isOutside());
    // A note outside the conception has no question to answer: its controls are locked.
    const saved = isOutside() ? { source, questions: [] } : readAnswers(source);
    clearAnswers(openedNote.page, saved.questions);
    return { note: openedNote, prepared: openedNote.page.cloneNode(true), saved };
  };
  const [loaded, { mutate: setLoaded, refetch }] = createResource(opened, async (asked) => {
    const fresh = await load(asked.path);
    if (asked === opened()) setAnswers(finishSave(noAnswers, fresh.saved));
    return fresh;
  });
  const note = createMemo(() => (loaded.state === 'ready' ? loaded().note : undefined));
  /** The same element for as long as the window shows the same note. */
  const shownPage = createMemo(() => note()?.page);

  createEffect(
    on(
      opened,
      () => {
        setAnswers(noAnswers);
        setError(null);
        setLightbox(null);
        setPasting(false);
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    frame.replaceChildren();
    const page = shownPage();
    const shown = untrack(loaded);
    if (!page || !shown) return;
    lockUnsavableControls(page, shown.saved.questions);
    showAnswers(page, untrack(answers));
    // On the page: outside of the shadow root, every event seems to come from the host.
    page.addEventListener('click', handlePageClick);
    page.addEventListener('keydown', handlePageKeydown);
    page.addEventListener('input', handlePageInput);
    page.addEventListener('focusout', () => void saver.saveByItself());
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).append(...shown.note.styles, page);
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

  /** Show another state of the file, touching only what differs in the page on show.
   *  @returns False when an unsaved answer has no place in it: nothing has changed then. */
  const showFresh = (fresh: LoadedNote): boolean => {
    const shown = loaded();
    const kept = mergeAnswers(answers(), fresh.saved);
    if (!shown || !kept) return false;
    const { page } = shown.note;
    updateContent(page, shown.prepared, fresh.prepared);
    for (const name of page.getAttributeNames()) page.removeAttribute(name);
    for (const { name, value } of fresh.note.page.attributes) page.setAttribute(name, value);
    page.before(...fresh.note.styles);
    shown.note.styles.forEach((style) => style.remove());

    lockUnsavableControls(page, fresh.saved.questions);
    showAnswers(page, kept);
    batch(() => {
      setAnswers(kept);
      setLoaded({ ...fresh, note: { ...fresh.note, page } });
      setDiskState('same');
    });
    void drawNewDiagrams(page);
    return true;
  };

  const requestReload = (): void =>
    leaveThen(() => {
      // Unsaved still, when the reader gave them up.
      void reload(saver.isUnsaved() ? answers() : null);
    });
  /** @param givenUp The answers to drop, once there is a text to take their place. */
  const reload = async (givenUp: AnswerState | null): Promise<void> => {
    if (busy()) return saver.resume();
    const path = props.path;
    setBusy(true);
    try {
      const source = await readDisk(path);
      const fresh = source === null ? null : await load(path, source);
      if (path !== props.path) return;
      setError(null);
      if (!fresh) return void setDiskState('deleted');
      if (answers() === givenUp) {
        setAnswers(dropAnswers(givenUp));
        saver.reset();
      }
      showFresh(fresh);
    } catch (cause) {
      setError(`Could not reload the note: ${messageOf(cause)}`);
    } finally {
      setBusy(false);
      if (isAnythingUnsaved(answers())) saver.resume();
    }
  };

  /** Nothing that an update could disturb is under way. */
  const mayRead = (): boolean =>
    (loaded.state === 'ready' || loaded.state === 'errored') &&
    !busy() &&
    !saver.isSaving() &&
    !lightbox() &&
    !isPasting();
  /** Show what is on disk now. */
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    const { saved } = answers();
    /** A save or something else started meanwhile: what was read may be older than it. */
    const isOvertaken = (): boolean => answers().saved !== saved || !mayRead();
    const source = await readDisk(path);
    if (path !== props.path) return;
    if (isOvertaken()) return void markOutOfDate();
    const isUnsaved = isAnythingUnsaved(answers());
    if (source === null && !isUnsaved) setDiskState('deleted');
    else if (loaded.state === 'errored') {
      setDiskState('same');
      await refetch();
    } else if (source === saved?.source) setDiskState('same');
    else if (source === undefined || isBeingWritten(source ?? undefined, saved?.source))
      setDiskState('changed');
    else if (source === null) saveBeside('deleted');
    else {
      // A note that cannot be shown leaves the last one: Reload tells why.
      const fresh = await load(path, source).catch(() => null);
      if (path !== props.path) return;
      if (isOvertaken()) markOutOfDate();
      else if (!fresh) setDiskState('changed');
      else if (!showFresh(fresh)) saveBeside('changed');
      else if (isAnythingUnsaved(answers())) saver.resume();
    }
  };
  /** The save keeps both versions. When it fails, the bar says what became of the file. */
  const saveBeside = (state: DiskState): void => {
    const { path } = props;
    void saver.saveByItself().then((isSaved) => {
      if (!isSaved && path === props.path) setDiskState(state);
    });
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
    try {
      const parsed = parseAnswerText(text);
      if (!parsed.ok) return parsed;
      if (!(await saver.flush())) {
        return {
          ok: false,
          problem: 'The answers in the note are not saved yet. Try again later.',
        };
      }
      const path = props.path;
      const source = await window.condash.readNote(path);
      const shown = loaded();
      const { saved } = answers();
      const onDisk = shown && saved?.source === source ? { ...shown, saved } : await load(path);
      const review = reviewPaste(
        { file: fileNameOf(path), title: onDisk.note.title, saved: onDisk.saved },
        parsed.content,
      );
      if (!review.ok) return review;
      // Whatever would make the save fail shows now, before the reader confirms.
      const updated = answerText!.writeAnswers(onDisk.saved.source, answersByName(review.pasted));
      return { ...review, save: () => savePasted(path, onDisk, review.pasted, updated) };
    } catch (cause) {
      return { ok: false, problem: `These answers cannot be saved: ${messageOf(cause)}` };
    }
  };

  /** Resolves to what went wrong, or to null. */
  const savePasted = async (
    path: string,
    onDisk: LoadedNote,
    pasted: PastedAnswer[],
    updated: string,
  ): Promise<string | null> => {
    setBusy(true);
    try {
      const outcome = await window.condash.saveNote(path, onDisk.saved.source, updated);
      if (outcome !== 'saved') {
        return 'The note changed on disk in the meantime, so nothing was saved. Check the answers again.';
      }
      if (path !== props.path) return null;
      const written = answerText!.readAnswers(updated);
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
        setError(null);
        setPasting(false);
      });
      // One that the program took back before the answers were pasted.
      if (isAnythingUnsaved(answers())) saver.resume();
      showDone('Pasted answers saved');
      return null;
    } catch (cause) {
      return `Could not save the answers: ${messageOf(cause)}`;
    } finally {
      setBusy(false);
    }
  };

  const exportAs = async (
    format: 'PDF' | 'HTML',
    write: (shown: OpenedNote) => Promise<boolean>,
  ): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    setError(null);
    try {
      const asked = opened();
      if (!(await saver.flush())) throw new Error('the last changes are not saved');
      const shown = note();
      if (!shown || asked !== opened()) return;
      if (await write(shown)) showDone(`${format} exported`);
    } catch (cause) {
      setError(`Could not export the ${format}: ${messageOf(cause)}`);
    } finally {
      setBusy(false);
    }
  };
  const exportPdf = (): Promise<void> =>
    exportAs('PDF', async (shown) => {
      const { buildNotePrintDocument } = await import('./html-note-modal-parts/export-pdf');
      const html = await buildNotePrintDocument(shown, title());
      return (await window.condash.exportNotePdf(shown.path, html)) !== null;
    });
  const exportHtml = (): Promise<void> =>
    exportAs('HTML', async (shown) => {
      const { exportNoteHtml } = await import('./html-note-modal-parts/export-html');
      return exportNoteHtml(shown, title());
    });

  const requestClose = (): void => leaveThen(() => props.onClose());
  props.guardWindow({
    place: 'htmlNote',
    element: () => body,
    hasUnsaved: saver.isUnsaved,
    question: {
      ask: question.ask,
      isAsking: () => question.isAsking() || isAskingToUndo(),
      mayBeReplaced: () => !isAskingToUndo(),
    },
  });
  // The file may change under the question, and take away what there was to undo.
  createEffect(() => {
    if (!isAnythingToUndo(answers())) setAskingToUndo(false);
  });
  const undoAll = (): void => {
    setAskingToUndo(false);
    const page = note()?.page;
    if (!page) return;
    const undone = undoAnswers(answers());
    for (const [name, answer] of Object.entries(undone.drafts)) showAnswer(page, name, answer);
    setAnswers(undone);
    setError(null);
    void saver.save();
  };
  const copyAnswers = async (): Promise<void> => {
    try {
      const content = {
        file: fileNameOf(props.path),
        title: title(),
        answers: givenAnswers(answers()),
      };
      const text = formatAnswerText(content, answers().saved?.questions ?? []);
      await navigator.clipboard.writeText(text);
      showDone('Answers copied');
    } catch (cause) {
      setError(`Could not copy the answers: ${messageOf(cause)}`);
    }
  };
  /** Follow a link to a file, which anybody may have written: not out of the conception. */
  const openLinkedFile = async (path: string, open: (path: string) => void): Promise<void> => {
    // `open` refuses every link of a note that is outside itself, wherever it leads.
    if (isOutside()) return open(path);
    const asked = opened();
    const location = await window.condash.locateInConception(path);
    if (asked !== opened()) return;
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
    setError(null);
    saver.touch();
  };

  let openedDiagram: SVGSVGElement | null = null;
  let openedBlock: Element | null = null;
  const openDiagramAt = (target: Element): void => {
    const shown = note();
    const diagram = diagramAt(target);
    if (!shown || !diagram) return;
    openedDiagram = diagram;
    openedBlock = diagram.closest('pre.mermaid');
    const { width, height } = diagram.getBoundingClientRect();
    const caption = diagram.closest('figure')?.querySelector('figcaption')?.textContent?.trim();
    setLightbox({
      title: caption || diagram.getAttribute('aria-label') || title(),
      content: copyDiagram(diagram, shown.page),
      styles: shown.styles,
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

  // On `window` and before the Modal shell, which would close the note.
  const handleKeydown = (event: KeyboardEvent): void => {
    if (!ownsKey(event, body)) return;
    if (event.key === 'Escape') {
      if (!leaveField(body, frame)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    if (event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    void saver.save();
  };
  onMount(() => window.addEventListener('keydown', handleKeydown, true));
  onCleanup(() => window.removeEventListener('keydown', handleKeydown, true));

  const title = (): string => note()?.title || fileNameOf(props.path);
  const shownTitle = (): string => (copy() ? copyTitle(title()) : title());
  const hasQuestions = (): boolean => (answers().saved?.questions.length ?? 0) > 0;
  const isRendered = (): boolean => mode() === 'rendered' && note() !== undefined;
  const issues = () => note()?.issues ?? [];
  const errorCount = (): number => issues().filter(({ severity }) => severity === 'error').length;
  const issueSummary = (): string =>
    [counted(errorCount(), 'error'), counted(issues().length - errorCount(), 'warning')]
      .filter((part) => part !== '')
      .join(', ');

  return (
    <Modal
      class="html-note-modal"
      ariaLabel={shownTitle()}
      path={opened().path}
      onClose={requestClose}
      firstFocus={() => (mode() === 'source' ? sourceView : frame)}
      headLeading={
        <NoteBar
          title={shownTitle()}
          path={props.path}
          diskNotice={<DiskNotice state={diskState()} isBusy={busy()} onReload={requestReload} />}
          saveState={savedOnDisk(saver.state(), diskState())}
          done={done()}
          actions={{
            showSource: mode() === 'rendered' && { run: () => setMode('source') },
            hideSource: mode() === 'source' && { run: () => setMode('rendered') },
            copyAnswers: hasQuestions() && {
              run: () => void copyAnswers(),
              isDisabled: Object.keys(givenAnswers(answers())).length === 0,
            },
            pasteAnswers: hasQuestions() && { run: () => setPasting(true), isDisabled: busy() },
            undoAll: isAnythingToUndo(answers()) && { run: () => setAskingToUndo(true) },
            exportPdf: isRendered() && { run: () => void exportPdf(), isDisabled: busy() },
            exportHtml: isRendered() && { run: () => void exportHtml(), isDisabled: busy() },
            // Often a browser, which would run the scripts that are left out here.
            openInEditor: !isOutside() && { run: () => props.onOpenInEditor(props.path) },
            showInFolder: props.onReveal && { run: () => props.onReveal?.(props.path) },
          }}
        />
      }
    >
      <Show when={isOutside()}>
        <OutsideBanner />
      </Show>
      <SavingNotices
        saver={saver}
        copy={copy()}
        onCopyText={() => void copyAnswers()}
        onOpenOriginal={() => props.onOpenHtmlNote(opened().path)}
      />
      <Show when={error()}>
        <div class="modal-error" role="alert">
          {error()}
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
      <Show when={isAskingToUndo()}>
        <UndoAnswersModal onCancel={() => setAskingToUndo(false)} onConfirm={undoAll} />
      </Show>
    </Modal>
  );
}

/** Show what every question holds, each one once: a field that gets another text in between
 *  would lose its caret. */
function showAnswers(page: HTMLElement, state: AnswerState): void {
  for (const { name, answer } of state.saved?.questions ?? []) {
    showAnswer(page, name, shownAnswer(state, name) ?? answer);
  }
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
