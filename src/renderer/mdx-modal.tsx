import {
  batch,
  createComputed,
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
import { createStore, reconcile } from 'solid-js/store';
import { Modal } from './modal';
import { leaveField, ownsKey } from './modal-helpers';
import { copyTitle } from './modal-types';
import { NoteBar } from './note-bar';
import { createNoteSaving, SavingNotices, type CopyListener } from './note-saving';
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
import { RenderedHtml } from './note-modal-parts/rendered-html';
import { followImages } from './live-images';
import { followPath } from './path-changes';
import { highlightCode } from './markdown';
import { routeMarkdownClick, scrollToAnchor } from './md-link-router';
import { OutsideBanner } from './outside-banner';
import type { TreeEvent } from '@shared/types';
import { requireUtf8Text } from '@shared/utf8-text';
import type { PlanBlock, PlanDocument, QuestionFormData } from '@shared/plan-blocks/schemas';
import { BlockView, type AnswerBinding } from './mdx-modal-parts/containers';
import { PlanDocContext } from './mdx-modal-parts/doc-context';
import {
  answersEqual,
  applyAllAnswers,
  collectQuestionForms,
  finishSave,
  keyBlocks,
  mergeAnswers,
  noAnswers,
  seedAnswers,
  unsavedAsText,
  type Answers,
  type KeyedBlock,
  type PendingFormAnswers,
  type ReadDocument,
  type ReaderAnswers,
} from './mdx-modal-parts/data';
import './mdx-modal.css';
import './mdx-modal-parts/plan-blocks.css';

type MdxMode = 'rendered' | 'source';

const DONE_MARK_MS = 1500;

interface OpenedDocument extends ReadDocument {
  /** What the window was asked to show when this was read. */
  request: { path: string };
}

interface MdxModalProps extends CopyListener {
  path: string;
  treeEvents?: readonly TreeEvent[];
  onClose: () => void;
  onOpenInEditor: (path: string) => void;
  /** The text of a document outside the conception: it is shown read-only. */
  outsideText?: string;
  onReveal?: (path: string) => void;
  onWikilink: (slug: string) => void;
  onOpenMarkdown: (path: string) => void;
  onOpenPdf: (path: string) => void;
  onOpenMdx: (path: string) => void;
  onOpenHtmlNote: (path: string) => void;
  /** What takes the note away has the answers saved first. */
  guardWindow: GuardWindow;
}

/**
 * In-app viewer for visual-note MDX documents (`.mdx` in a project's notes).
 * Rendered mode parses the file with the shared plan-block parser — the same
 * schemas `condash mdx check` validates — and renders each typed block
 * natively; parse/validation issues surface in a banner and invalid blocks
 * render as labeled placeholders instead of blanking the document. Source
 * mode shows the highlighted MDX, and is the automatic fallback when the
 * document has a syntax error. The parser module is heavy (micromark + zod)
 * and loads lazily with the first opened document.
 *
 * Question-form answers are owned here, not by the individual form blocks: the
 * document saves itself as a whole, with the answers of all its forms.
 *
 * The document follows its file, where the unsaved answers find their place again.
 */
export function MdxModal(props: MdxModalProps) {
  const [mode, setMode] = createSignal<MdxMode>('rendered');
  const [issuesOpen, setIssuesOpen] = createSignal(false);
  let bodyRef: HTMLDivElement | undefined;
  const isOutside = (): boolean => props.outsideText !== undefined;

  const filename = (): string => props.path.split('/').pop() ?? props.path;
  const baseDir = (): string => props.path.replace(/\/[^/]*$/, '');

  const {
    saver,
    opened: request,
    copy,
    leaveThen,
    question,
  } = createNoteSaving<{ path: string }>({
    request: () => ({ path: props.path }),
    host: props,
    // Until the next note is read, the last one is on show.
    isChanged: (): boolean => opened()?.request === request() && isDirty(),
    texts: () => {
      const current = opened()!;
      requireUtf8Text(current.source);
      const answered = applyAllAnswers(current, pendingSaves());
      if (answered === null) {
        throw new Error('the rest of the note could have been damaged, so nothing was written');
      }
      return { saved: current.source, current: answered };
    },
    onSaved: (text) => takeSaved(text),
    merge: async (theirs) => showFresh(readAgain(theirs)),
    onCopied: ({ text }) => takeSaved(text),
  });

  const openDocument = async (asked: { path: string }): Promise<OpenedDocument> => {
    const text = props.outsideText ?? (await window.condash.readNote(asked.path));
    const { parsePlanMdx } = await import('@shared/plan-blocks/parse-mdx');
    return { request: asked, source: text, doc: parsePlanMdx(text), parse: parsePlanMdx };
  };
  const [loaded, { mutate: setLoaded, refetch }] = createResource(request, openDocument);
  const opened = (): OpenedDocument | undefined =>
    loaded.state === 'errored' ? undefined : loaded();
  const readAgain = (text: string): OpenedDocument => {
    const current = opened()!;
    return { ...current, source: text, doc: current.parse(text) };
  };
  const takeSaved = (text: string): void =>
    batch(() => {
      const fresh = readAgain(text);
      const savedForms = collectQuestionForms(fresh.doc.blocks);
      setAnswers(finishSave(answers(), questionForms(), savedForms));
      setLoaded(fresh);
      setDiskState('same');
    });
  /** Show another state of the file.
   *  @returns False when an unsaved answer has no place in it: nothing has changed then. */
  const showFresh = (fresh: OpenedDocument): boolean => {
    const kept = mergeAnswers(questionForms(), answers(), collectQuestionForms(fresh.doc.blocks));
    if (!kept) return false;
    batch(() => {
      setAnswers(kept);
      setLoaded(fresh);
      setDiskState('same');
    });
    return true;
  };
  const source = (): string | undefined => opened()?.source;
  const doc = (): PlanDocument | undefined => opened()?.doc;

  /** The blocks on show. An update changes only those that differ. */
  const [shown, setShown] = createStore<{ blocks: KeyedBlock[] }>({ blocks: [] });
  createComputed((shownRequest: { path: string } | undefined) => {
    const current = opened();
    const isSame = current?.request === shownRequest;
    const blocks = keyBlocks(isSame ? untrack(() => shown.blocks) : [], current?.doc.blocks ?? []);
    setShown('blocks', isSame ? reconcile(blocks, { key: 'key' }) : blocks);
    return current?.request;
  }, undefined);

  const [answers, setAnswers] = createSignal<ReaderAnswers>(noAnswers);
  // Opening a different note in the same modal must not carry the previous
  // document's pending answers over — their block ids would collide.
  createEffect(on(request, () => setAnswers(noAnswers), { defer: true }));

  const questionForms = createMemo(() => collectQuestionForms(doc()?.blocks ?? []));
  /** Forms whose pending answers differ from what the note already holds. A
   *  draft is kept after its save lands (the re-parse makes it match the seed),
   *  so dirtiness is a comparison, never a flag the save has to clear. */
  const pendingSaves = createMemo((): PendingFormAnswers[] => {
    const { drafts } = answers();
    const out: PendingFormAnswers[] = [];
    for (const form of questionForms()) {
      const draft = drafts.get(form.id);
      if (draft === undefined) continue;
      if (!answersEqual(draft, savedAnswersOf(form))) out.push({ form, answers: draft });
    }
    return out;
  });
  const isDirty = (): boolean => pendingSaves().length > 0;
  const isAnythingToUndo = (): boolean =>
    questionForms().some((form) => {
      const before = answers().before.get(form.id);
      const now = answers().drafts.get(form.id) ?? savedAnswersOf(form);
      return before && !answersEqual(before, now);
    });

  const answerBinding: AnswerBinding = {
    pending: (block) => answers().drafts.get(block.id),
    onChange: (block, changed) => {
      const { drafts, before } = answers();
      const first = before.get(block.id) ?? drafts.get(block.id) ?? savedAnswersOf(block);
      setAnswers({
        ...answers(),
        drafts: new Map(drafts).set(block.id, changed),
        before: new Map(before).set(block.id, first),
      });
      saver.touch();
    },
  };
  const [isAskingToUndo, setAskingToUndo] = createSignal(false);
  // The file may change under the question, and take away what there was to undo.
  createEffect(() => {
    if (!isAnythingToUndo()) setAskingToUndo(false);
  });
  const undoAll = (): void => {
    setAskingToUndo(false);
    const { drafts, before } = answers();
    setAnswers({ ...answers(), drafts: new Map([...drafts, ...before]) });
    void saver.save();
  };

  const [done, setDone] = createSignal<string | null>(null);
  let doneTimer: ReturnType<typeof setTimeout> | undefined;
  const showDone = (what: string): void => {
    clearTimeout(doneTimer);
    setDone(what);
    doneTimer = setTimeout(() => setDone(null), DONE_MARK_MS);
  };
  onCleanup(() => clearTimeout(doneTimer));

  const [actionError, setActionError] = createSignal<string | null>(null);
  const copyText = async (): Promise<void> => {
    setActionError(null);
    try {
      await navigator.clipboard.writeText(unsavedAsText(pendingSaves()));
      showDone('Text copied');
    } catch (error) {
      setActionError(`Could not copy the answers: ${messageOf(error)}`);
    }
  };

  // Export the rendered document as a PDF through the same IPC the note
  // viewer uses: serialise the live `.plan-doc` (form state frozen, mermaid
  // re-rendered light), wrap it with the inline stylesheets, hand it to the
  // main process, which owns the save dialog and the hidden print window. A
  // `null` result is a cancelled dialog — only a real save says so in the bar.
  const [exporting, setExporting] = createSignal(false);
  const exportPdf = async (): Promise<void> => {
    if (exporting()) return;
    setActionError(null);
    setExporting(true);
    try {
      const asked = request();
      if (!(await saver.flush())) throw new Error('the last changes are not saved');
      const root = bodyRef?.querySelector<HTMLElement>('.plan-doc');
      if (!root || asked !== request()) return;
      // Lazy: the export module carries the app stylesheet as a string.
      const { buildMdxPdfHtml, serializePlanDoc } = await import('./mdx-modal-parts/export-pdf');
      const html = buildMdxPdfHtml(await serializePlanDoc(root), { title: title() });
      const saved = await window.condash.exportNotePdf(props.path, html);
      if (saved) showDone('PDF exported');
    } catch (error) {
      setActionError(`Could not export the PDF: ${messageOf(error)}`);
    } finally {
      setExporting(false);
    }
  };

  const [isFullScreen, setFullScreen] = createSignal(false);
  const [diskState, setDiskState] = createDiskState(() => request().path);
  /** Nothing that an update could disturb is under way. */
  const mayRead = (): boolean =>
    (loaded.state === 'ready' || loaded.state === 'errored') &&
    !saver.isSaving() &&
    !exporting() &&
    !isFullScreen();
  /** The reader wants what is on disk, even an empty file. */
  let isReloadAsked = false;
  /** The answers to drop then, once there is a text to take their place. */
  let givenUp: ReaderAnswers | null = null;
  /** Show what is on disk now. */
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    const before = source();
    const text = await readDisk(path);
    if (path !== props.path) return;
    // A save or something else started meanwhile: what was read may be older than it.
    if (source() !== before || !mayRead()) return void markOutOfDate();
    const wasAsked = isReloadAsked;
    isReloadAsked = false;
    if (wasAsked && typeof text === 'string' && answers() === givenUp) {
      setAnswers(noAnswers);
      saver.reset();
    }
    if (text === null && !isDirty()) setDiskState('deleted');
    else if (loaded.state === 'errored') {
      setDiskState('same');
      await refetch();
    } else if (text === before) setDiskState('same');
    else if (text === undefined || (text !== null && !wasAsked && isBeingWritten(text, before)))
      setDiskState('changed');
    else if (text === null) saveBeside('deleted');
    else if (!showFresh(readAgain(text))) saveBeside('changed');
    else if (isDirty()) saver.resume();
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
  createEffect(
    on(isDirty, (isUnsaved) => {
      if (!isUnsaved && diskState() === 'changed') markOutOfDate();
    }),
  );
  const [body, setBody] = createSignal<HTMLElement>();
  followImages({ events: () => props.treeEvents, root: () => (isOutside() ? undefined : body()) });
  const requestReload = (): void =>
    leaveThen(() => {
      // Unsaved still, when the reader gave them up.
      givenUp = saver.isUnsaved() ? answers() : null;
      isReloadAsked = true;
      markOutOfDate();
    });

  const requestClose = (): void => leaveThen(() => props.onClose());
  props.guardWindow({
    place: 'mdx',
    element: () => bodyRef,
    hasUnsaved: saver.isUnsaved,
    question: {
      ask: question.ask,
      isAsking: () => question.isAsking() || isAskingToUndo(),
      mayBeReplaced: () => !isAskingToUndo(),
    },
  });

  const handleKeydown = (event: KeyboardEvent): void => {
    if (!ownsKey(event, bodyRef)) return;
    if (event.key === 'Escape') {
      if (!bodyRef || !leaveField(bodyRef, bodyRef)) return;
      event.preventDefault();
      // The Modal shell hears Escape on `window` too, and would close the note.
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

  const title = (): string => {
    const fromDoc = doc()?.frontmatter.title;
    return typeof fromDoc === 'string' && fromDoc !== '' ? fromDoc : filename();
  };
  const shownTitle = (): string => (copy() ? copyTitle(title()) : title());
  const errors = () => (doc()?.issues ?? []).filter((i) => i.severity === 'error');
  const warnings = () => (doc()?.issues ?? []).filter((i) => i.severity === 'warning');
  // A document-level syntax error yields zero blocks — reading the raw
  // source is then strictly more useful than an empty render.
  const brokenDocument = (): boolean => doc()?.blocks.length === 0 && errors().length > 0;

  const [sourceHtml] = createResource(
    // Also loaded when a syntax error forces the source fallback below.
    () => (mode() === 'source' || brokenDocument() ? (source() ?? null) : null),
    (text) => highlightCode(text, props.path),
  );

  const handleBodyClick = (e: MouseEvent) => {
    routeMarkdownClick(
      e,
      { path: props.path },
      {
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
      },
    );
  };

  return (
    <Modal
      class="mdx-modal"
      ariaLabel={shownTitle()}
      path={request().path}
      onClose={requestClose}
      firstFocus={() => bodyRef}
      headLeading={
        <NoteBar
          title={shownTitle()}
          path={props.path}
          diskNotice={<DiskNotice state={diskState()} onReload={requestReload} />}
          saveState={savedOnDisk(saver.state(), diskState())}
          done={done()}
          actions={{
            showSource: mode() === 'rendered' && { run: () => setMode('source') },
            hideSource: mode() === 'source' && { run: () => setMode('rendered') },
            undoAll: isAnythingToUndo() && { run: () => setAskingToUndo(true) },
            // Source mode and a syntax-broken document have no blocks to print.
            exportPdf: mode() === 'rendered' &&
              !brokenDocument() && { run: () => void exportPdf(), isDisabled: exporting() },
            openInEditor: { run: () => props.onOpenInEditor(props.path) },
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
        onCopyText={() => void copyText()}
        onOpenOriginal={() => props.onOpenMdx(request().path)}
      />
      <Show when={loaded.error}>
        <div class="modal-error" role="alert">
          Could not open the note: {messageOf(loaded.error)}
        </div>
      </Show>
      <Show when={actionError()}>
        <div class="modal-error" role="alert">
          {actionError()}
        </div>
      </Show>
      <div
        class="mdx-body"
        ref={(el) => setBody((bodyRef = el))}
        tabindex={0}
        onClick={handleBodyClick}
        onFocusOut={() => void saver.saveByItself()}
      >
        <Show when={doc()?.issues.length}>
          <div class="plan-issues" data-severity={errors().length > 0 ? 'error' : 'warning'}>
            <button
              type="button"
              class="plan-issues-head"
              onClick={() => setIssuesOpen(!issuesOpen())}
            >
              {errors().length > 0 ? `${errors().length} error(s)` : ''}
              {errors().length > 0 && warnings().length > 0 ? ' · ' : ''}
              {warnings().length > 0 ? `${warnings().length} warning(s)` : ''}
              <span class="plan-muted"> — condash mdx check</span>
            </button>
            <Show when={issuesOpen()}>
              <ul>
                <For each={doc()!.issues}>
                  {(issue) => (
                    <li class={`plan-issue-${issue.severity}`}>
                      <Show when={issue.line !== undefined}>
                        <span class="plan-issue-line">L{issue.line}</span>
                      </Show>
                      {issue.message}
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </Show>
        <Show
          when={mode() === 'rendered' && !brokenDocument()}
          fallback={
            <div class="mdx-source">
              <RenderedHtml class="md-rendered raw-code" html={sourceHtml() ?? ''} />
            </div>
          }
        >
          <div class="plan-doc">
            {/* A getter, not a snapshot: Solid reads the provider value once
                (untracked), and this modal instance is reused when an .mdx link
                navigates to another .mdx in place. */}
            <PlanDocContext.Provider
              value={{
                get notePath() {
                  return props.path;
                },
                get isOutside() {
                  return isOutside();
                },
                setFullScreen,
              }}
            >
              <For each={shown.blocks}>
                {(block) => (
                  <BlockView
                    block={block}
                    baseDir={baseDir()}
                    // Without it, the forms show their answers and take none.
                    answers={isOutside() ? undefined : answerBinding}
                  />
                )}
              </For>
            </PlanDocContext.Provider>
          </div>
        </Show>
      </div>
      <Show when={isAskingToUndo()}>
        <UndoAnswersModal onCancel={() => setAskingToUndo(false)} onConfirm={undoAll} />
      </Show>
    </Modal>
  );
}

const savedAnswersOf = (form: PlanBlock): Answers =>
  seedAnswers((form.data as unknown as QuestionFormData).questions);

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
