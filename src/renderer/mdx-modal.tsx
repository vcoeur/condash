import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { Modal, UnsavedQuestion } from './modal';
import { ownsKey } from './modal-helpers';
import { Button } from './actions';
import type { GuardWindow, ReportFailedSave } from './hooks/window-guards';
import { IconPdf, IconSave } from './note-modal-parts/icons';
import { highlightCode } from './markdown';
import { routeMarkdownClick, scrollToAnchor } from './md-link-router';
import { OutsideBanner } from './outside-banner';
import type { PlanDocument, QuestionFormData } from '@shared/plan-blocks/schemas';
import { BlockView, type AnswerBinding } from './mdx-modal-parts/containers';
import { PlanDocContext } from './mdx-modal-parts/doc-context';
import {
  answersEqual,
  applyAllAnswers,
  collectQuestionForms,
  seedAnswers,
  type PendingFormAnswers,
} from './mdx-modal-parts/data';
import './mdx-modal.css';
import './mdx-modal-parts/plan-blocks.css';

type MdxMode = 'rendered' | 'source';

/** Answers the reader has typed but not yet written, keyed by block id. */
type AnswerDrafts = Record<string, Record<string, string | string[]>>;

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
 * document saves as a whole through the head Save button or Ctrl+S, so
 * answering questions in several forms and saving once keeps every answer.
 */
export function MdxModal(props: {
  path: string;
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

  const [source, { mutate: mutateSource }] = createResource(
    () => props.path,
    (path) => props.outsideText ?? window.condash.readNote(path),
  );
  const [doc] = createResource(source, async (text): Promise<PlanDocument | null> => {
    if (text == null) return null;
    const { parsePlanMdx } = await import('@shared/plan-blocks/parse-mdx');
    return parsePlanMdx(text);
  });

  const [drafts, setDrafts] = createSignal<AnswerDrafts>({});
  const [saving, setSaving] = createSignal(false);
  const [savedAt, setSavedAt] = createSignal<number | null>(null);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  // Opening a different note in the same modal must not carry the previous
  // document's pending answers over — their block ids would collide.
  createEffect((previousPath: string | undefined) => {
    if (previousPath !== undefined && previousPath !== props.path) {
      setDrafts({});
      setSavedAt(null);
      setSaveError(null);
    }
    return props.path;
  });

  const questionForms = createMemo(() => collectQuestionForms(doc()?.blocks));
  /** Forms whose pending answers differ from what the note already holds. A
   *  draft is kept after its save lands (the re-parse makes it match the seed),
   *  so dirtiness is a comparison, never a flag the save has to clear. */
  const pendingSaves = createMemo((): PendingFormAnswers[] => {
    const draftsNow = drafts();
    const out: PendingFormAnswers[] = [];
    for (const { block, ordinal } of questionForms()) {
      const draft = draftsNow[block.id];
      if (draft === undefined) continue;
      const data = block.data as unknown as QuestionFormData;
      if (answersEqual(draft, seedAnswers(data.questions))) continue;
      out.push({
        blockId: block.id,
        questions: data.questions,
        submitLabel: data.submitLabel,
        answers: draft,
        // Locate each form by its document-order position, so notes with
        // several id-less <QuestionForm> blocks each save into the right one.
        ordinal,
      });
    }
    return out;
  });
  const dirty = (): boolean => pendingSaves().length > 0;

  const answerBinding: AnswerBinding = {
    pending: (block) => drafts()[block.id],
    onChange: (block, answers) => {
      setDrafts({ ...drafts(), [block.id]: answers });
      setSavedAt(null);
      setSaveError(null);
    },
  };

  // Snap the saved-✓ back after a moment, the same transient the note modal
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
   *  the in-memory source so the rendered document reflects what was saved.
   *  Resolves false when nothing was written, so the close gate can hold. */
  const writeAnswers = async (): Promise<boolean> => {
    const current = source();
    const pending = pendingSaves();
    if (current == null || pending.length === 0) return true;
    const applied = applyAllAnswers(current, pending);
    if (!applied.ok) {
      setSaveError(`Could not locate the question-form "${applied.blockId}" in the note.`);
      return false;
    }
    if (applied.source === current) return true;
    setSaving(true);
    setSaveError(null);
    try {
      await window.condash.writeNote(props.path, current, applied.source);
    } catch (err) {
      console.error('failed to save question-form answers', err);
      setSaveError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
    mutateSource(applied.source);
    setSavedAt(Date.now());
    scheduleSavedAtClear();
    return true;
  };
  /** The last save, which may be under way. */
  let lastSave: Promise<unknown> = Promise.resolve();
  const saveAll = (): Promise<boolean> => {
    const save = writeAnswers();
    lastSave = save;
    return save;
  };

  // Export the rendered document as a PDF through the same IPC the note
  // viewer uses: serialise the live `.plan-doc` (form state frozen, mermaid
  // re-rendered light), wrap it with the inline stylesheets, hand it to the
  // main process, which owns the save dialog and the hidden print window. A
  // `null` result is a cancelled dialog — only a real save shows the ✓ pill.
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

  /** What closes the document, held while the unsaved-answers gate is up. An object
   *  of its own for each request, to tell it from a later one. */
  const [pendingLeave, setPendingLeave] = createSignal<{
    leave: () => void;
    reportFailedSave?: ReportFailedSave;
  } | null>(null);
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
  const saveAndLeave = async (): Promise<void> => {
    const request = pendingLeave();
    // Ctrl+S may have started one: its result is what this one starts from.
    while (saving()) await lastSave;
    if (pendingLeave() !== request) return;
    const answered = drafts();
    const saved = await saveAll();
    // The reader may have cancelled during the write.
    if (pendingLeave() !== request) return;
    // A failed write keeps the document open with its answers intact, so the
    // error banner is readable and the reader can retry.
    if (!saved) {
      setPendingLeave(null);
      request?.reportFailedSave?.(`“${title()}”`);
      // An answer typed during the write is not in the file: the question stays.
    } else if (drafts() === answered) closeQuestionAndLeave();
  };
  props.guardWindow({
    place: 'mdx',
    element: () => bodyRef,
    hasUnsaved: dirty,
    question: {
      ask: (leave, reportFailedSave) => setPendingLeave({ leave, reportFailedSave }),
      isAsking: () => pendingLeave() !== null,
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
    void saveAll();
  };
  onMount(() => window.addEventListener('keydown', handleKeydown, true));
  onCleanup(() => window.removeEventListener('keydown', handleKeydown, true));

  const title = (): string => {
    const fromDoc = doc()?.frontmatter.title;
    return typeof fromDoc === 'string' && fromDoc !== '' ? fromDoc : filename();
  };
  const kind = (): string => {
    const value = doc()?.frontmatter.kind;
    // Show the literal posture (design/plan/review/note, or an off-list value);
    // `note` is the neutral default. The pill CSS colors the known postures and
    // falls back to a muted style for anything else.
    return typeof value === 'string' && value !== '' ? value : 'note';
  };
  const errors = () => (doc()?.issues ?? []).filter((i) => i.severity === 'error');
  const warnings = () => (doc()?.issues ?? []).filter((i) => i.severity === 'warning');
  // A document-level syntax error yields zero blocks — reading the raw
  // source is then strictly more useful than an empty render.
  const brokenDocument = (): boolean =>
    doc() !== undefined && doc() !== null && doc()!.blocks.length === 0 && errors().length > 0;

  const [sourceHtml] = createResource(
    // Also loaded when a syntax error forces the source fallback below.
    () => (mode() === 'source' || brokenDocument() ? source() : null),
    (text) => (text == null ? '' : highlightCode(text, props.path)),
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
      ariaLabel={`${kind()}: ${title()}`}
      title={title()}
      path={props.path}
      onClose={requestClose}
      firstFocus={() => bodyRef}
      headExtra={
        <>
          <span class="plan-kind-pill" data-kind={kind()}>
            {kind()}
          </span>
          <div class="modal-seg" role="tablist" aria-label="MDX view mode">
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
          <Show when={dirty()}>
            <span class="modal-dirty" title="Unsaved answers" aria-label="Unsaved answers">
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
          {/* One save for the whole document: every form's answers go in a
              single write. Shown only for notes that actually have a form. */}
          <Show when={questionForms().length > 0 && !isOutside()}>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => void saveAll()}
              disabled={!dirty() || saving()}
              title="Save answers (Ctrl+S)"
              aria-label="Save answers"
            >
              <IconSave />
            </Button>
          </Show>
          {/* Export what is on screen, so only the rendered document qualifies:
              source mode and a syntax-broken document have no blocks to print. */}
          <Show when={mode() === 'rendered' && !brokenDocument()}>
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
      <Show when={isOutside()}>
        <OutsideBanner />
      </Show>
      <Show when={pendingLeave()}>
        <UnsavedQuestion
          ariaLabel="Unsaved answers"
          message={
            pendingSaves().length === 1
              ? '1 form has answers you have not saved to the note.'
              : `${pendingSaves().length} forms have answers you have not saved to the note.`
          }
          onCancel={() => setPendingLeave(null)}
          cancelTitle="Stay in the document"
        >
          <Button variant="default" onClick={() => void saveAndLeave()} title="Save and close">
            Save
          </Button>
          <Button
            variant="default"
            onClick={closeQuestionAndLeave}
            title="Discard the answers and close"
          >
            Discard
          </Button>
        </UnsavedQuestion>
      </Show>
      <Show when={saveError()}>
        <div class="modal-error" role="alert">
          Could not save the answers — {saveError()}
        </div>
      </Show>
      <Show when={exportError()}>
        <div class="modal-error" role="alert">
          Could not export the PDF — {exportError()}
        </div>
      </Show>
      <div class="mdx-body" ref={bodyRef} tabindex={0} onClick={handleBodyClick}>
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
          fallback={<div class="mdx-source md-rendered raw-code" innerHTML={sourceHtml() ?? ''} />}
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
              }}
            >
              <For each={doc()?.blocks ?? []}>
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
    </Modal>
  );
}
