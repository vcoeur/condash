/**
 * Finding a diagram of a note and copying it to show it larger. The script of an
 * exported note uses this too, so it is plain DOM without anything of the app.
 */
const FIGURE_DIAGRAM = 'figure svg:not(svg svg)';

/** Let the keyboard reach every diagram that opens in full screen. */
export function makeDiagramsFocusable(page: HTMLElement): void {
  for (const diagram of page.querySelectorAll<SVGElement>(FIGURE_DIAGRAM)) diagram.tabIndex = 0;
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
