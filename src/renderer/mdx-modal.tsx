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
import { Modal, UnsavedQuestion } from './modal';
import { ownsKey } from './modal-helpers';
import { NoteBar } from './note-bar';
import { DiscardEditsModal, UndoAnswersModal } from './confirm-modal';
import {
  createDiskState,
  DeletedUnderEdits,
  DiskNotice,
  isBeingWritten,
  isMissing,
  readDisk,
} from './disk-state';
import type { GuardWindow } from './hooks/window-guards';
import { RenderedHtml } from './note-modal-parts/rendered-html';
import { followImages } from './live-images';
import { followPath } from './path-changes';
import { highlightCode } from './markdown';
import { routeMarkdownClick, scrollToAnchor } from './md-link-router';
import { OutsideBanner } from './outside-banner';
import type { TreeEvent } from '@shared/types';
import type { PlanBlock, PlanDocument, QuestionFormData } from '@shared/plan-blocks/schemas';
import { BlockView, type AnswerBinding } from './mdx-modal-parts/containers';
import { PlanDocContext } from './mdx-modal-parts/doc-context';
import {
  answersEqual,
  applyAllAnswers,
  collectQuestionForms,
  keyBlocks,
  seedAnswers,
  type Answers,
  type KeyedBlock,
  type PendingFormAnswers,
  type ReadDocument,
} from './mdx-modal-parts/data';
import './mdx-modal.css';
import './mdx-modal-parts/plan-blocks.css';

type MdxMode = 'rendered' | 'source';

/** Answers the reader has typed but not yet written, keyed by block id. */
type AnswerDrafts = ReadonlyMap<string, Answers>;

interface OpenedDocument extends ReadDocument {
  path: string;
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
 * document saves as a whole through the Save of the bar or Ctrl+S, so
 * answering questions in several forms and saving once keeps every answer.
 *
 * The document follows its file, except over unsaved answers.
 */
export function MdxModal(props: {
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
  /** What takes the note away asks about unsaved answers first. */
  guardWindow: GuardWindow;
}) {
  const [mode, setMode] = createSignal<MdxMode>('rendered');
  const [issuesOpen, setIssuesOpen] = createSignal(false);
  let bodyRef: HTMLDivElement | undefined;
  const isOutside = (): boolean => props.outsideText !== undefined;

  const filename = (): string => props.path.split('/').pop() ?? props.path;
  const baseDir = (): string => props.path.replace(/\/[^/]*$/, '');

  const openDocument = async (path: string, read?: string): Promise<OpenedDocument> => {
    const source = props.outsideText ?? read ?? (await window.condash.readNote(path));
    const { parsePlanMdx } = await import('@shared/plan-blocks/parse-mdx');
    return { path, source, doc: parsePlanMdx(source), parse: parsePlanMdx };
  };
  const [loaded, { mutate: setLoaded, refetch }] = createResource(
    () => props.path,
    (path) => openDocument(path),
  );
  const opened = (): OpenedDocument | undefined =>
    loaded.state === 'errored' ? undefined : loaded();
  const source = (): string | undefined => opened()?.source;
  const doc = (): PlanDocument | undefined => opened()?.doc;

  /** The blocks on show. An update changes only those that differ. */
  const [shown, setShown] = createStore<{ blocks: KeyedBlock[] }>({ blocks: [] });
  createComputed((shownPath: string | undefined) => {
    const current = opened();
    const isSame = current?.path === shownPath;
    const blocks = keyBlocks(isSame ? untrack(() => shown.blocks) : [], current?.doc.blocks ?? []);
    setShown('blocks', isSame ? reconcile(blocks, { key: 'key' }) : blocks);
    return current?.path;
  }, undefined);

  const [drafts, setDrafts] = createSignal<AnswerDrafts>(new Map());
  /** The answers of each form before the reader first changed them in this window. */
  const [draftsBefore, setDraftsBefore] = createSignal<AnswerDrafts>(new Map());
  const [saving, setSaving] = createSignal(false);
  const [savedAt, setSavedAt] = createSignal<number | null>(null);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  // Opening a different note in the same modal must not carry the previous
  // document's pending answers over — their block ids would collide.
  createEffect((previousPath: string | undefined) => {
    if (previousPath !== undefined && previousPath !== props.path) {
      setDrafts(new Map());
      setDraftsBefore(new Map());
      setSavedAt(null);
      setSaveError(null);
    }
    return props.path;
  });

  const questionForms = createMemo(() => collectQuestionForms(doc()?.blocks ?? []));
  /** Forms whose pending answers differ from what the note already holds. A
   *  draft is kept after its save lands (the re-parse makes it match the seed),
   *  so dirtiness is a comparison, never a flag the save has to clear. */
  const pendingSaves = createMemo((): PendingFormAnswers[] => {
    const draftsNow = drafts();
    const out: PendingFormAnswers[] = [];
    for (const form of questionForms()) {
      const answers = draftsNow.get(form.id);
      if (answers === undefined) continue;
      if (!answersEqual(answers, savedAnswersOf(form))) out.push({ form, answers });
    }
    return out;
  });
  const dirty = (): boolean => pendingSaves().length > 0;
  const isAnythingToUndo = (): boolean =>
    questionForms().some((form) => {
      const before = draftsBefore().get(form.id);
      return before && !answersEqual(before, drafts().get(form.id) ?? savedAnswersOf(form));
    });

  const answerBinding: AnswerBinding = {
    pending: (block) => drafts().get(block.id),
    onChange: (block, answers) => {
      if (!draftsBefore().has(block.id)) {
        const before = drafts().get(block.id) ?? savedAnswersOf(block);
        setDraftsBefore(new Map(draftsBefore()).set(block.id, before));
      }
      changeDrafts(new Map(drafts()).set(block.id, answers));
    },
  };
  const changeDrafts = (changed: AnswerDrafts): void => {
    setDrafts(changed);
    setSavedAt(null);
    setSaveError(null);
  };
  const [isAskingToUndo, setAskingToUndo] = createSignal(false);
  // The file may change under the question, and take away what there was to undo.
  createEffect(() => {
    if (!isAnythingToUndo()) setAskingToUndo(false);
  });
  const undoAll = (): void => {
    setAskingToUndo(false);
    changeDrafts(new Map([...drafts(), ...draftsBefore()]));
  };

  // Take "Saved" away after a moment, the same transient the note modal
  // shows. Cleared on unmount so a modal closed mid-grace never fires into a
  // disposed scope.
  let savedAtTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSavedAtClear = (): void => {
    if (savedAtTimer !== null) clearTimeout(savedAtTimer);
    savedAtTimer = setTimeout(() => {
      setSavedAt(null);
      savedAtTimer = null;
    }, 1500);
  };
  onCleanup(() => {
    if (savedAtTimer !== null) clearTimeout(savedAtTimer);
  });

  /** Write every pending form's answers into the note in one pass, then update
   *  the in-memory source so the rendered document reflects what was saved. */
  const saveAnswers = async (): Promise<void> => {
    const current = opened();
    const pending = pendingSaves();
    if (!current || pending.length === 0) return;
    const answered = applyAllAnswers(current, pending);
    if (answered === null) {
      setSaveError(
        'the rest of the note could have been damaged, so nothing was written. ' +
          'Your answers stay here: copy them before you close the note.',
      );
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await window.condash.writeNote(current.path, current.source, answered);
      const written = await openDocument(current.path, answered);
      if (current.path !== props.path) return;
      setLoaded(written);
      setDiskState('same');
    } catch (err) {
      console.error('failed to save question-form answers', err);
      const isGone = await isMissing(current.path).catch(() => false);
      if (current.path !== props.path) return;
      if (isGone) setDiskState('deleted');
      else setSaveError(messageOf(err));
      markOutOfDate();
      return;
    } finally {
      setSaving(false);
    }
    setSavedAt(Date.now());
    scheduleSavedAtClear();
  };

  // Export the rendered document as a PDF through the same IPC the note
  // viewer uses: serialise the live `.plan-doc` (form state frozen, mermaid
  // re-rendered light), wrap it with the inline stylesheets, hand it to the
  // main process, which owns the save dialog and the hidden print window. A
  // `null` result is a cancelled dialog — only a real save says so in the bar.
  const [exporting, setExporting] = createSignal(false);
  const [exportedAt, setExportedAt] = createSignal<number | null>(null);
  const [exportError, setExportError] = createSignal<string | null>(null);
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
  const exportPdf = async (): Promise<void> => {
    const root = bodyRef?.querySelector<HTMLElement>('.plan-doc');
    if (!root || exporting()) return;
    setExportError(null);
    setExporting(true);
    try {
      // Lazy: the export module carries the app stylesheet as a string.
      const { buildMdxPdfHtml, serializePlanDoc } = await import('./mdx-modal-parts/export-pdf');
      const html = buildMdxPdfHtml(await serializePlanDoc(root), { title: title() });
      const saved = await window.condash.exportNotePdf(props.path, html);
      if (saved) {
        setExportedAt(Date.now());
        scheduleExportedAtClear();
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const [isFullScreen, setFullScreen] = createSignal(false);
  const [diskState, setDiskState] = createDiskState(() => props.path);
  const isDeletedUnderAnswers = (): boolean => dirty() && diskState() === 'deleted';
  /** Nothing that an update could disturb is under way. */
  const mayRead = (): boolean =>
    (loaded.state === 'ready' || loaded.state === 'errored') &&
    !saving() &&
    !exporting() &&
    !isFullScreen();
  /** The unsaved answers when the reader asked for a Reload, which may drop these only. */
  let droppable: AnswerDrafts | undefined;
  /** Show what is on disk now, or only say so over unsaved answers. */
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    const before = source();
    const isReloadAsked = (): boolean => drafts() === droppable;
    const mustKeep = (): boolean => dirty() && !isReloadAsked();
    /** A save or something else started meanwhile: what was read may be older than it. */
    const isOvertaken = (): boolean => source() !== before || !mayRead();
    const text = await readDisk(path);
    if (path !== props.path) return;
    if (isOvertaken()) return void markOutOfDate();
    if (text === null) {
      droppable = undefined;
      setDiskState('deleted');
    } else if (loaded.state === 'errored') {
      droppable = undefined;
      setDiskState('same');
      await refetch();
    } else if (text === before && !isReloadAsked()) setDiskState('same');
    else if (
      text === undefined ||
      mustKeep() ||
      (!isReloadAsked() && isBeingWritten(text, before))
    ) {
      droppable = undefined;
      setDiskState('changed');
    } else {
      const fresh = await openDocument(path, text);
      if (path !== props.path) return;
      if (isOvertaken()) markOutOfDate();
      else if (mustKeep()) setDiskState('changed');
      else
        batch(() => {
          // Dropped, or in the file already: a form may have the id that another one had.
          setDrafts(new Map());
          setDraftsBefore(new Map());
          setSaveError(null);
          setLoaded(fresh);
          setDiskState('same');
        });
    }
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    // The watcher knows nothing of a file outside the conception.
    path: () => (isOutside() ? null : props.path),
    mayRead,
    read: followDisk,
  });
  createEffect(
    on(dirty, (isDirty) => {
      if (!isDirty && diskState() === 'changed') markOutOfDate();
    }),
  );
  const [body, setBody] = createSignal<HTMLElement>();
  followImages({ events: () => props.treeEvents, root: () => (isOutside() ? undefined : body()) });
  const [isAskingToReload, setAskingToReload] = createSignal(false);
  const reload = (): void => {
    setAskingToReload(false);
    droppable = drafts();
    markOutOfDate();
  };
  const requestReload = (): void => {
    if (dirty()) setAskingToReload(true);
    else reload();
  };

  /** What closes the document, held while the unsaved-answers gate is up. */
  const [pendingLeave, setPendingLeave] = createSignal<{ leave: () => void } | null>(null);
  createEffect(() => {
    if (!dirty()) setPendingLeave(null);
  });
  const requestClose = (): void => {
    if (!dirty()) {
      props.onClose();
      return;
    }
    setPendingLeave({ leave: props.onClose });
  };
  const closeQuestionAndLeave = (): void => {
    const request = pendingLeave();
    batch(() => {
      setPendingLeave(null);
      request?.leave();
    });
  };
  props.guardWindow({
    place: 'mdx',
    element: () => bodyRef,
    hasUnsaved: dirty,
    question: {
      ask: (leave) => setPendingLeave({ leave }),
      isAsking: () => pendingLeave() !== null || isAskingToReload() || isAskingToUndo(),
    },
  });

  const handleKeydown = (event: KeyboardEvent): void => {
    if (!ownsKey(event, bodyRef)) return;
    if (pendingLeave() && event.key === 'Escape') {
      event.preventDefault();
      // The Modal shell hears Escape on `window` too, and would ask again.
      event.stopImmediatePropagation();
      setPendingLeave(null);
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
    if (event.shiftKey || event.altKey) return;
    if (!dirty() || saving()) return;
    event.preventDefault();
    event.stopPropagation();
    void saveAnswers();
  };
  onMount(() => window.addEventListener('keydown', handleKeydown, true));
  onCleanup(() => window.removeEventListener('keydown', handleKeydown, true));

  const title = (): string => {
    const fromDoc = doc()?.frontmatter.title;
    return typeof fromDoc === 'string' && fromDoc !== '' ? fromDoc : filename();
  };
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
      ariaLabel={title()}
      path={props.path}
      onClose={requestClose}
      firstFocus={() => bodyRef}
      headLeading={
        <NoteBar
          title={title()}
          path={props.path}
          diskNotice={<DiskNotice state={diskState()} isBusy={saving()} onReload={requestReload} />}
          done={savedAt() !== null ? 'Saved' : exportedAt() !== null ? 'PDF exported' : null}
          onSave={dirty() ? () => void saveAnswers() : undefined}
          isSaveDisabled={saving()}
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
      <Show when={pendingLeave()}>
        <UnsavedQuestion
          ariaLabel="Unsaved answers"
          message={
            pendingSaves().length === 1
              ? '1 form has answers that are not saved.'
              : `${pendingSaves().length} forms have answers that are not saved.`
          }
          onDiscard={closeQuestionAndLeave}
          onKeep={() => setPendingLeave(null)}
        />
      </Show>
      <Show when={!isDeletedUnderAnswers() && saveError()}>
        <div class="modal-error" role="alert">
          Could not save the answers — {saveError()}
        </div>
      </Show>
      <Show when={isDeletedUnderAnswers()}>
        <DeletedUnderEdits />
      </Show>
      <Show when={loaded.error}>
        <div class="modal-error" role="alert">
          Could not open the note: {messageOf(loaded.error)}
        </div>
      </Show>
      <Show when={exportError()}>
        <div class="modal-error" role="alert">
          Could not export the PDF — {exportError()}
        </div>
      </Show>
      <div
        class="mdx-body"
        ref={(el) => setBody((bodyRef = el))}
        tabindex={0}
        onClick={handleBodyClick}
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
      <Show when={isAskingToReload()}>
        <DiscardEditsModal
          verb="reload"
          onCancel={() => setAskingToReload(false)}
          onConfirm={reload}
        />
      </Show>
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
