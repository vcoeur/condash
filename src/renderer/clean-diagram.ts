import createDOMPurify from 'dompurify';
import type { Config, DOMPurify } from 'dompurify';
import { scanCss } from '@shared/html-note/css';
import { classifyNoteUrl, findUseProblems, NOTE_CSS_URL_KINDS } from '@shared/html-note/policy';

/** The shapes of Mermaid's own icons, which go through the filter of the labels. */
const ICON_SHAPES = ['circle', 'ellipse', 'g', 'line', 'path', 'rect'];
const ICON_GEOMETRY = [
  ...['cx', 'cy', 'd', 'r', 'rx', 'ry', 'x', 'x1', 'x2', 'y', 'y1', 'y2'],
  ...['height', 'viewbox', 'width'],
];

const LABEL_TAGS = [
  ...['br', 'p', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'small', 'sub', 'sup'],
  ...['code', 'svg', ...ICON_SHAPES],
];

/**
 * What a Mermaid label may hold: text, plain formatting, icons and MathML.
 * Mermaid applies it before it draws, which it does in the app's own page. A
 * class or a style could make HTML cover the app, so only a shape inside an
 * `<svg>` has a style: CSS cannot position it.
 */
export const DIAGRAM_LABEL_CONFIG: Config = {
  USE_PROFILES: { mathMl: true },
  ADD_TAGS: LABEL_TAGS,
  ADD_ATTR: (attribute, tag) =>
    ICON_GEOMETRY.includes(attribute) || (attribute === 'style' && ICON_SHAPES.includes(tag)),
  FORBID_ATTR: ['class', 'href', 'id', 'xlink:href'],
  ALLOW_ARIA_ATTR: false,
  ALLOW_DATA_ATTR: false,
};

const DIAGRAM_CONFIG: Config = {
  USE_PROFILES: { svg: true, svgFilters: true, mathMl: true },
  ADD_TAGS: ['foreignObject', ...LABEL_TAGS],
  ADD_ATTR: ['dominant-baseline', 'role', 'title'],
  HTML_INTEGRATION_POINTS: { foreignobject: true },
};

/** Attributes that are text or names: what looks like CSS in them loads nothing. */
const TEXT_ATTRIBUTE = /^(?:aria-|data-|(?:alt|class|id|title)$)/;

let cleaner: DOMPurify | null = null;

/**
 * Turn what Mermaid drew into elements that are safe to put in the app: nothing
 * to fill in or to run, and no address of a file except in a plain link.
 */
export function cleanDiagram(svg: string): DocumentFragment {
  cleaner ??= createDOMPurify(window);
  const diagram = cleaner.sanitize(svg, { ...DIAGRAM_CONFIG, RETURN_DOM_FRAGMENT: true });
  for (const element of diagram.querySelectorAll('*')) {
    if (element.localName === 'style' && !isSafeCss(element.textContent ?? '')) {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      if (!isSafeAttribute(element, attribute)) element.removeAttributeNode(attribute);
    }
    // Mermaid shows it as HTML in a tooltip on the app's page.
    const tooltip = element.getAttribute('title');
    if (tooltip !== null) {
      element.setAttribute('title', cleaner.sanitize(tooltip, DIAGRAM_LABEL_CONFIG));
    }
  }
  return diagram;
}

function isSafeAttribute(element: Element, { name, value }: Attr): boolean {
  if (name === 'href' || name === 'xlink:href' || name === 'src') {
    return element.localName === 'a' || NOTE_CSS_URL_KINDS.includes(classifyNoteUrl(value));
  }
  // Any other one may be read as CSS: SVG has many such attributes.
  return TEXT_ATTRIBUTE.test(name) || isSafeCss(value);
}

/** Whether this CSS loads nothing but parts of its own document and embedded bitmaps. */
export function isSafeCss(css: string): boolean {
  const { forbiddenLoads, urls } = scanCss(css);
  return (
    forbiddenLoads.length === 0 &&
    urls.every(({ text }) => NOTE_CSS_URL_KINDS.includes(classifyNoteUrl(text)))
  );
}

/**
 * Remove every `<use>` that could multiply copies until the memory is full. The
 * browser makes the copies when it next draws, so this must follow a change of
 * the page at once.
 */
export function removeCostlyCopies(root: Element): void {
  if (!root.querySelector('use')) return;
  const elements = [root, ...root.querySelectorAll('*')];
  const positions = new Map(elements.map((element, position) => [element, position]));
  const problems = findUseProblems(
    elements.map((element) => ({
      parent: positions.get(element.parentElement as Element) ?? -1,
      id: element.getAttribute('id'),
      useAddresses:
        element.localName === 'use'
          ? ['href', 'xlink:href'].flatMap((name) => element.getAttribute(name) ?? [])
          : null,
    })),
  );
  for (const position of problems.keys()) elements[position].remove();
}
