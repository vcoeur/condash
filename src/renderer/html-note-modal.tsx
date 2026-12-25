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
import type { NoteAnswer } from '@shared/html-note/questions';
import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import { Button } from './actions';
import { copyDiagram, diagramAt, drawDiagrams } from './html-note-modal-parts/diagrams';
import { DiagramLightbox, type LightboxDiagram } from './html-note-modal-parts/diagram-lightbox';
import type { SavedAnswers } from './html-note-modal-parts/open-note';
import {
  answerAt,
  carryOver,
  lockUnsavableControls,
  showAnswer,
  unsavedAnswers,
} from './html-note-modal-parts/questions';
import { highlightCode } from './markdown';
import { routeMarkdownClick, scrollToAnchor } from './md-link-router';
import { Modal } from './modal';
import { isInTopmostDialog } from './modal-helpers';
import { IconPdf, IconSave } from './note-modal-parts/icons';
import './html-note-modal.css';
import './html-note-modal-parts/note-tokens.css';

const DONE_MARK_MS = 1500;

/**
 * Viewer for HTML visual notes (`.note.html`). The note is cleaned and shown in a
 * shadow root, so its rules and the app's do not meet. Answers to its questions
 * are kept here until one save writes them all into the file.
 */
export function HtmlNoteModal(props: {
  path: string;
  dark: boolean;
  onClose: () => void;
  onOpenInEditor: (path: string) => void;
  onReveal: (path: string) => void;
  onOpenMarkdown: (path: string) => void;
  onOpenPdf: (path: string) => void;
  onOpenImage: (path: string) => void;
  onOpenMdx: (path: string) => void;
  onOpenHtmlNote: (path: string) => void;
}) {
  let body: HTMLDivElement | undefined;
  let frame!: HTMLDivElement;

  const [mode, setMode] = createSignal<'rendered' | 'source'>('rendered');
  const [drafts, setDrafts] = createSignal<Record<string, NoteAnswer>>({});
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  /** The file changed since it was read, so its answers cannot be saved. */
  const [isOutdated, setOutdated] = createSignal(false);
  /** Unsaved answers that the note on disk has no question for any more. */
  const [lostAnswers, setLostAnswers] = createSignal<Record<string, NoteAnswer>>({});
  const [lightbox, setLightbox] = createSignal<LightboxDiagram | null>(null);
  /** What to do once the reader has decided about the unsaved answers. */
  const [pendingLeave, setPendingLeave] = createSignal<(() => void) | null>(null);

  const load = async (path: string) => {
    const source = await window.condash.readNote(path);
    const { openNote, readAnswers } = await import('./html-note-modal-parts/open-note');
    return { note: await openNote(path, source), answers: readAnswers(source) };
  };
  const [loaded, { mutate: setLoaded }] = createResource(() => props.path, load);
  const note = createMemo(() => (loaded.state === 'ready' ? loaded().note : undefined));

  // A save changes the file but not the page on screen, so it does not reload.
  const [savedAnswers, setSavedAnswers] = createSignal<SavedAnswers>();
  const answers = (): SavedAnswers | undefined =>
    savedAnswers() ?? (loaded.state === 'ready' ? loaded().answers : undefined);
  const unsaved = createMemo(() => unsavedAnswers(drafts(), answers()?.questions ?? []));
  const unsavedCount = (): number => Object.keys(unsaved()).length;

  createEffect(
    on(
      () => props.path,
      () => {
        setDrafts({});
        setSavedAnswers(undefined);
        setError(null);
        setOutdated(false);
        setLostAnswers({});
        setLightbox(null);
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    frame.replaceChildren();
    if (loaded.state !== 'ready') return;
    const { page, styles } = loaded().note;
    lockUnsavableControls(page, loaded().answers.questions);
    for (const [name, draft] of Object.entries(untrack(drafts))) showAnswer(page, name, draft);
    // On the page: outside of the shadow root, every event seems to come from the host.
    page.addEventListener('click', handlePageClick);
    page.addEventListener('keydown', handlePageKeydown);
    page.addEventListener('input', handlePageInput);
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).append(...styles, page);
    frame.append(host);
    frame.scrollTop = 0;
  });
  createEffect(() => {
    void props.dark;
    const opened = note();
    if (opened) void drawDiagrams(opened.page).then(redrawLightbox);
  });

  const [sourceHtml] = createResource(
    () => (mode() === 'source' ? answers()?.source : undefined),
    (source) => highlightCode(source, props.path),
  );

  let doneTimer: ReturnType<typeof setTimeout> | undefined;
  const showDone = (what: string): void => {
    clearTimeout(doneTimer);
    setDone(what);
    doneTimer = setTimeout(() => setDone(null), DONE_MARK_MS);
  };
  onCleanup(() => clearTimeout(doneTimer));

  /** Resolves to false when the answers did not reach the file. */
  const save = async (): Promise<boolean> => {
    const saved = answers();
    if (!saved || busy()) return false;
    const path = props.path;
    setBusy(true);
    setError(null);
    try {
      const { readAnswers, writeAnswers } = await import('./html-note-modal-parts/open-note');
      const updated = writeAnswers(saved.source, unsaved());
      await window.condash.writeNote(path, saved.source, updated);
      if (path !== props.path) return false;
      // Drafts stay: they now match the note, unless the reader went on typing.
      setSavedAnswers(readAnswers(updated));
      showDone('Saved');
      return true;
    } catch (cause) {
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

  /** Read the note again and put the unsaved answers back, without saving them. */
  const reload = async (): Promise<void> => {
    if (busy()) return;
    const path = props.path;
    setBusy(true);
    try {
      const fresh = await load(path);
      if (path !== props.path) return;
      const { kept, lost } = carryOver(unsaved(), fresh.answers.questions);
      batch(() => {
        setDrafts(kept);
        setLostAnswers(lost);
        setSavedAnswers(undefined);
        setLoaded(fresh);
        setOutdated(false);
        setError(null);
      });
    } catch (cause) {
      setError(`Could not reload the note: ${messageOf(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  const exportPdf = async (): Promise<void> => {
    const opened = note();
    if (!opened || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const { buildNotePrintDocument } = await import('./html-note-modal-parts/export-pdf');
      const html = await buildNotePrintDocument(opened, title());
      if (await window.condash.exportNotePdf(opened.path, html)) showDone('PDF exported');
    } catch (cause) {
      setError(`Could not export the PDF: ${messageOf(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  /** Do something that takes this note away, after asking about unsaved answers. */
  const leaveThen = (leave: () => void): void => {
    if (unsavedCount() === 0) leave();
    else setPendingLeave(() => leave);
  };
  const saveAndLeave = async (): Promise<void> => {
    if (busy()) {
      setError('A PDF export or a save is still running. Press Save again when it is done.');
      return;
    }
    const leave = pendingLeave();
    const isSaved = await save();
    setPendingLeave(null);
    if (isSaved) leave?.();
  };
  const discardAndLeave = (): void => {
    const leave = pendingLeave();
    setPendingLeave(null);
    leave?.();
  };

  /** Follow a link to a file, which anybody may have written: not out of the conception. */
  const openLinkedFile = async (path: string, open: (path: string) => void): Promise<void> => {
    const notePath = props.path;
    const location = await window.condash.locateInConception(path);
    if (notePath !== props.path) return;
    if (location === 'inside') open(path);
    else if (location === 'missing') setError(`The linked file does not exist: ${path}`);
    else setError(`Not opened, because it is outside the conception: ${path}`);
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
        onOtherFile: (path) =>
          void openLinkedFile(
            path,
            categorise(path) === 'image' ? props.onOpenImage : props.onOpenInEditor,
          ),
        // These open in place of this note.
        onMarkdown: (path) =>
          void openLinkedFile(path, () => leaveThen(() => props.onOpenMarkdown(path))),
        onMdx: (path) => void openLinkedFile(path, () => leaveThen(() => props.onOpenMdx(path))),
        onHtmlNote: (path, fragment) => {
          if (path === props.path) scrollToFragment(fragment);
          else void openLinkedFile(path, () => leaveThen(() => props.onOpenHtmlNote(path)));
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
    setDrafts({ ...drafts(), [changed.name]: changed.answer });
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

  // On `window`, to run before the handlers that every dialog, even one under
  // this one, puts on `document`.
  const handleKeydown = (event: KeyboardEvent): void => {
    if (!isInTopmostDialog(body)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (pendingLeave()) setPendingLeave(null);
      else leaveThen(props.onClose);
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    if (event.shiftKey || event.altKey || unsavedCount() === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void save();
  };
  onMount(() => window.addEventListener('keydown', handleKeydown, true));
  onCleanup(() => window.removeEventListener('keydown', handleKeydown, true));

  const title = (): string => note()?.title || (props.path.split('/').pop() ?? props.path);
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
      onClose={() => {
        // The shell also calls this for an Escape meant for a dialog above.
        if (isInTopmostDialog(body)) leaveThen(props.onClose);
      }}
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
          <Show when={answers()?.questions.length}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => void save()}
              disabled={unsavedCount() === 0 || busy()}
              title="Save answers (Ctrl+S)"
              aria-label="Save answers"
            >
              <IconSave />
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
          </Show>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onReveal(props.path)}
            title="Reveal in file manager"
          >
            ⤷
          </Button>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onOpenInEditor(props.path)}
            title="Open in editor"
          >
            ↗
          </Button>
        </>
      }
    >
      <Show when={pendingLeave()}>
        <div class="modal-confirm" role="alertdialog" aria-label="Unsaved answers">
          <span class="modal-confirm-message">
            {unsavedCount() === 1
              ? '1 answer is not saved to the note.'
              : `${unsavedCount()} answers are not saved to the note.`}
          </span>
          <Button variant="default" onClick={() => void saveAndLeave()}>
            Save
          </Button>
          <Button variant="default" onClick={discardAndLeave}>
            Discard
          </Button>
          <Button variant="default" onClick={() => setPendingLeave(null)}>
            Cancel
          </Button>
        </div>
      </Show>
      <Show when={error()}>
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
      <Show when={Object.keys(lostAnswers()).length > 0}>
        <div class="modal-error html-note-lost" role="alert">
          The note no longer has a place for these answers:
          <ul>
            <For each={Object.entries(lostAnswers())}>
              {([name, answer]) => (
                <li>
                  {name}: {typeof answer === 'string' ? answer : answer.join(', ')}
                </li>
              )}
            </For>
          </ul>
          <Button variant="default" onClick={() => setLostAnswers({})}>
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
        <div ref={frame} class="html-note-tokens html-note-frame" hidden={mode() === 'source'} />
        <Show when={mode() === 'source'}>
          <div class="html-note-source md-rendered raw-code" innerHTML={sourceHtml() ?? ''} />
        </Show>
      </div>
      <Show when={lightbox()}>
        {(diagram) => <DiagramLightbox diagram={diagram()} onClose={closeLightbox} />}
      </Show>
    </Modal>
  );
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
