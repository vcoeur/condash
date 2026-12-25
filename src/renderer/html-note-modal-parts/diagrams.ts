import { renderMermaidForExportIn, resetMermaidBlocksIn, runMermaidIn } from '../markdown';

const FIGURE_DIAGRAM = 'figure svg:not(svg svg)';

/** Mermaid has one engine, and one theme at a time: drawings wait their turn. */
let lastDrawing: Promise<void> = Promise.resolve();

function inTurn(draw: () => Promise<void>): Promise<void> {
  const drawing = lastDrawing.then(draw);
  lastDrawing = drawing.catch(() => undefined);
  return drawing;
}

/** Draw the Mermaid blocks of a page in the current theme, again if need be, and
 *  let the keyboard reach every diagram that opens in full screen. */
export function drawDiagrams(page: HTMLElement): Promise<void> {
  return inTurn(async () => {
    resetMermaidBlocksIn(page);
    await runMermaidIn(page, true);
    for (const diagram of page.querySelectorAll<SVGElement>(FIGURE_DIAGRAM)) diagram.tabIndex = 0;
  });
}

/** Draw the Mermaid blocks of a page in light colours, for paper. */
export function drawDiagramsForPrint(page: HTMLElement): Promise<void> {
  return inTurn(() => renderMermaidForExportIn(page));
}

/** The diagram that a click or a key press on `target` opens in full screen. */
export function diagramAt(target: Element): SVGSVGElement | null {
  let svg = target.closest('svg');
  while (svg && !svg.matches(FIGURE_DIAGRAM)) svg = svg.parentElement?.closest('svg') ?? null;
  return svg;
}

/**
 * A copy of a diagram to show elsewhere. The elements around it come along
 * without their other content, so that the note's rules still match, and so do
 * the `<defs>` of the other drawings, which it may use.
 */
export function copyDiagram(diagram: SVGSVGElement, page: HTMLElement): Element {
  const { width, height } = diagram.getBoundingClientRect();
  const copy = diagram.cloneNode(true) as SVGSVGElement;
  copy.removeAttribute('tabindex');
  Object.assign(copy.style, {
    width: `${width}px`,
    height: `${height}px`,
    maxWidth: 'none',
    margin: '0',
  });

  let outermost: Element = copy;
  for (let parent = diagram.parentElement; parent; parent = parent.parentElement) {
    const wrapper = parent.cloneNode(false) as HTMLElement;
    wrapper.style.display = 'contents';
    wrapper.append(outermost);
    outermost = wrapper;
    if (parent === page) break;
  }
  const definitions = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  definitions.setAttribute('style', 'position: absolute; width: 0; height: 0');
  for (const defs of page.querySelectorAll('svg defs')) {
    if (!diagram.contains(defs)) definitions.append(defs.cloneNode(true));
  }
  outermost.append(definitions);
  return outermost;
}
