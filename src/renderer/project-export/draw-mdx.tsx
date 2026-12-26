import { ErrorBoundary, For, onCleanup, Suspense } from 'solid-js';
import { render } from 'solid-js/web';
import type { PlanDocument } from '@shared/plan-blocks/schemas';
import { MDX_FRONTMATTER, parsePlanMdx } from '@shared/plan-blocks/parse-mdx';
import { FRONT_MATTER_LEFT_OUT } from '@shared/html-note/export/from-markdown';
import {
  textPage,
  type ProjectNoteSource,
  type ProjectPage,
} from '@shared/html-note/export/project-notes';
import { inTurn } from '../html-note-modal-parts/diagrams';
import { warnOfUndrawnDiagrams } from '../html-note-modal-parts/draw-for-export';
import { forgetViewer, keepFirstLineBreaks } from '../html-note-modal-parts/export-html';
import { BlockView } from '../mdx-modal-parts/containers';
import { PlanDocContext } from '../mdx-modal-parts/doc-context';
import { exportStylesheet, serializePlanDoc } from '../mdx-modal-parts/export-pdf';

const DRAWING_LIMIT_MS = 20_000;

/** The sheets of the PDF export style a page with a `<body>`; this one is in a shadow root. */
const PAGE_CSS = `
  :host { color-scheme: light }
  .page {
    max-width: 1080px; margin: 0 auto; padding: 32px 40px 64px;
    background: #fff; color: #1f2328; font-family: var(--wf-font-text);
    overflow-wrap: anywhere;
  }
  /* Mermaid measured its labels, and an author laid out a drawing, without that rule. */
  .mermaid svg { overflow-wrap: normal }
  .wf-screen, .plan-diagram-body, .plan-custom-body, .table-box { overflow-wrap: break-word }
  /* A name goes to the next line before it is broken in the middle. */
  .plan-endpoint summary, .plan-field, .plan-file, .plan-code-head { flex-wrap: wrap }
  .plan-code-filename { overflow: visible; white-space: normal }
  .plan-diff-split .plan-line { white-space: pre-wrap }
  .plan-tab { flex-shrink: 0; max-width: 100%; white-space: normal }
  .plan-tabs-vertical .plan-tab-strip { max-width: 40% }
  .plan-entity { min-width: min(200px, 100%) }
  .wf-frame { max-width: 100% }
  /* The app has this rule for all of its elements. */
  *, ::before, ::after { box-sizing: border-box }
  .condash-note-title { margin: 0 0 24px; font: 600 28px/1.25 var(--wf-font-title) }
  .plan-svg-card { cursor: auto }
  @media screen and (max-width: 640px) { .page { padding: 20px 16px 40px } }
  @media screen {
    pre, .plan-code-body, .plan-lines, .plan-diff-split, .plan-json, .table-box,
    .plan-tabs, .plan-svg-card, .plan-wireframe .wf-frame { overflow: auto }
  }
  /* Paper cannot scroll or unfold. */
  @media print {
    .table-box { overflow-wrap: anywhere }
    pre:not(.mermaid), .plan-line { white-space: pre-wrap }
    .plan-code-collapsed { max-height: none !important }
    .plan-tab-strip { flex-wrap: wrap }
    .plan-tabs, .wf-frame { overflow: visible }
    details::details-content { content-visibility: visible }
  }
`;

/** Draw an MDX note as its PDF export does: in light colours, with what shows first. */
export async function drawMdx(note: ProjectNoteSource, path: string): Promise<ProjectPage> {
  const document = parsePlanMdx(note.content);
  const errors = document.issues.filter(({ severity }) => severity === 'error').length;
  if (document.blocks.length === 0 && errors > 0) {
    return textPage(note, 'it has a syntax error, so it is shown as its source text');
  }
  const { title } = document.frontmatter;
  const { markup, hidesParts } = await drawDocument(document, path);
  // In a document of its own, so that no image is loaded.
  const page = new DOMParser().parseFromString(markup, 'text/html').body;
  finishPage(page);
  const warnings = MDX_FRONTMATTER.test(note.content) ? [FRONT_MATTER_LEFT_OUT] : [];
  if (errors > 0) warnings.push(`the check of this note finds ${errors} error(s)`);
  warnings.push(...warnOfUndrawnDiagrams(page));
  if (hidesParts) warnings.push('only the first tab, and the start of folded parts, are shown');
  return {
    file: note.file,
    title: typeof title === 'string' && title !== '' ? title : null,
    markup: `<div class="page">${page.innerHTML}</div>`,
    ownStyles: [
      { css: `${exportStylesheet().replace(/:root/g, ':host')}\n${PAGE_CSS}`, media: null },
    ],
    hasAllStyles: true,
    warnings,
  };
}

async function drawDocument(
  { blocks }: PlanDocument,
  path: string,
): Promise<{ markup: string; hidesParts: boolean }> {
  // A document that shows nowhere loads nothing: no image, no rule, no font.
  const place = document.implementation.createHTMLDocument('').createElement('div');
  let failure: unknown;
  let isDrawing = false;
  const dispose = render(
    () => (
      <ErrorBoundary
        fallback={(error) => {
          failure = error;
          return null;
        }}
      >
        <Suspense
          fallback={(() => {
            isDrawing = true;
            onCleanup(() => (isDrawing = false));
            return null;
          })()}
        >
          <div class="plan-doc">
            <PlanDocContext.Provider value={{ notePath: path, linksAddressesOnly: true }}>
              {/* Without a folder, the images keep the addresses that the note gives. */}
              <For each={blocks}>{(block) => <BlockView block={block} baseDir="" />}</For>
            </PlanDocContext.Provider>
          </div>
        </Suspense>
      </ErrorBoundary>
    ),
    place,
  );
  try {
    const end = Date.now() + DRAWING_LIMIT_MS;
    do {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (failure) throw failure;
      if (Date.now() > end) throw new Error('drawing it takes too long');
    } while (isDrawing);
    const page = place.querySelector<HTMLElement>('.plan-doc')!;
    const hidesParts =
      page.querySelector('.plan-tab:nth-child(2), .plan-code-collapsed') !== null ||
      [...page.querySelectorAll('.plan-json-arrow')].some(({ textContent }) => textContent === '▸');
    forgetLightbox(page);
    keepFirstLineBreaks(page);
    let markup = '';
    await inTurn(async () => {
      markup = await serializePlanDoc(page);
    });
    return { markup, hidesParts };
  } finally {
    dispose();
  }
}

/** Give each table its scroll box, and take out the source of the diagrams. */
function finishPage(page: HTMLElement): void {
  forgetViewer(page);
  // Not those of an author's own drawing, whose rules may count on their place.
  for (const table of page.querySelectorAll(
    '.md-rendered table, .plan-table table, .plan-endpoint-params',
  )) {
    const box = page.ownerDocument.createElement('div');
    box.className = 'table-box';
    table.replaceWith(box);
    box.append(table);
  }
}

/** In the file, nothing opens a drawing in full size. */
function forgetLightbox(page: HTMLElement): void {
  for (const card of page.querySelectorAll('.plan-svg-card')) {
    card.removeAttribute('tabindex');
    card.removeAttribute('title');
    card.setAttribute('role', 'img');
    const label = card.getAttribute('aria-label') ?? '';
    card.setAttribute('aria-label', label.replace(/ — open full size$/, ''));
  }
}
