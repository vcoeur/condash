/**
 * What an HTML visual note (`NN-slug.note.html`) may contain. The checker, the
 * app's cleaner and the generated class reference all read these lists, so the
 * three cannot disagree. Pure data: no DOM and no import.
 */

export type NoteNamespace = 'html' | 'svg';

export const NOTE_HTML_ELEMENTS: readonly string[] = [
  ...['html', 'head', 'body', 'meta', 'title', 'style'],
  ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'wbr', 'hr', 'blockquote'],
  ...['div', 'span', 'section', 'article', 'aside', 'main', 'nav', 'header', 'footer', 'address'],
  ...['figure', 'figcaption', 'img', 'a', 'ul', 'ol', 'li', 'dl', 'dt', 'dd'],
  ...['table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'],
  ...['pre', 'code', 'kbd', 'samp', 'var', 'strong', 'b', 'em', 'i', 's', 'u'],
  ...['del', 'ins', 'mark', 'small', 'sub', 'sup', 'abbr', 'cite', 'q', 'time'],
  ...['details', 'summary', 'fieldset', 'legend', 'label', 'input', 'textarea'],
];

/**
 * `style` is absent on purpose: inside an SVG the HTML parser reads its content
 * as markup, which is a known way past a cleaner. A note's rules go in an HTML
 * `<style>`.
 */
export const NOTE_SVG_ELEMENTS: readonly string[] = [
  ...['svg', 'g', 'defs', 'symbol', 'use', 'marker', 'title', 'desc', 'a'],
  ...['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'],
  ...['text', 'tspan', 'textPath', 'image'],
  ...['linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask'],
];

/** Allowed on every element, next to anything starting with `aria-` or `data-`. */
export const NOTE_GLOBAL_ATTRIBUTES: readonly string[] = [
  ...['id', 'class', 'style', 'title', 'lang', 'dir', 'role'],
];

export const NOTE_ARIA_ATTRIBUTE_PREFIX = 'aria-';
export const NOTE_DATA_ATTRIBUTE_PREFIX = 'data-';

/** Allowed on the named HTML element only, on top of the global ones. */
export const NOTE_HTML_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  meta: ['charset', 'name', 'content'],
  style: ['media'],
  a: ['href', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'loading'],
  ol: ['start', 'reversed', 'type'],
  li: ['value'],
  colgroup: ['span'],
  col: ['span'],
  th: ['colspan', 'rowspan', 'scope', 'headers'],
  td: ['colspan', 'rowspan', 'headers'],
  time: ['datetime'],
  del: ['datetime'],
  ins: ['datetime'],
  details: ['open'],
  fieldset: ['name'],
  label: ['for'],
  input: ['type', 'name', 'value', 'checked'],
  textarea: ['name', 'rows', 'cols', 'placeholder'],
};

/** Allowed on every SVG element. */
export const NOTE_SVG_ATTRIBUTES: readonly string[] = [
  ...['xmlns', 'xmlns:xlink', 'xml:space', 'version', 'viewBox', 'preserveAspectRatio'],
  ...['x', 'y', 'width', 'height', 'dx', 'dy', 'rotate', 'transform'],
  ...['cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'x1', 'y1', 'x2', 'y2', 'd', 'points', 'pathLength'],
  ...['href', 'xlink:href', 'target', 'rel', 'focusable'],
  ...['offset', 'textLength', 'lengthAdjust', 'startOffset'],
  ...['markerUnits', 'markerWidth', 'markerHeight', 'refX', 'refY', 'orient'],
  ...['gradientUnits', 'gradientTransform', 'spreadMethod', 'clipPathUnits'],
  ...['patternUnits', 'patternContentUnits', 'patternTransform', 'maskUnits', 'maskContentUnits'],
];

/** SVG attributes whose value is CSS, so it can hold a colour or a `url()`. */
export const NOTE_SVG_STYLE_ATTRIBUTES: readonly string[] = [
  ...['color', 'fill', 'fill-opacity', 'fill-rule', 'stop-color', 'stop-opacity', 'opacity'],
  ...['stroke', 'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap'],
  ...['stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity', 'vector-effect', 'paint-order'],
  ...['clip-path', 'clip-rule', 'mask', 'marker-start', 'marker-mid', 'marker-end'],
  ...['font-family', 'font-size', 'font-style', 'font-variant', 'font-weight'],
  ...['letter-spacing', 'word-spacing'],
  ...['text-anchor', 'text-decoration', 'dominant-baseline', 'alignment-baseline'],
  ...['baseline-shift', 'writing-mode', 'display', 'visibility', 'overflow', 'shape-rendering'],
];

/** Functions that write a colour out, as opposed to deriving it from the theme. */
export const NOTE_CSS_COLOUR_FUNCTIONS: readonly string[] = [
  ...['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'device-cmyk'],
];

/**
 * CSS functions a note may use; any other one is refused, because new ways to
 * load a file keep being added to CSS. `url` takes `#id` or an embedded bitmap
 * only, and `attr` one attribute name only.
 */
export const NOTE_CSS_FUNCTIONS: readonly string[] = [
  ...['url', 'attr', 'var'],
  ...['calc', 'min', 'max', 'clamp', 'round', 'mod', 'rem', 'abs', 'sign'],
  ...['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'pow', 'sqrt', 'hypot', 'log', 'exp'],
  ...NOTE_CSS_COLOUR_FUNCTIONS,
  ...['color-mix', 'light-dark'],
  ...['linear-gradient', 'radial-gradient', 'conic-gradient'],
  ...['repeating-linear-gradient', 'repeating-radial-gradient', 'repeating-conic-gradient'],
  ...['matrix', 'matrix3d', 'perspective', 'skew', 'skewX', 'skewY'],
  ...['translate', 'translateX', 'translateY', 'translateZ', 'translate3d'],
  ...['scale', 'scaleX', 'scaleY', 'scaleZ', 'scale3d'],
  ...['rotate', 'rotateX', 'rotateY', 'rotateZ', 'rotate3d'],
  ...['blur', 'brightness', 'contrast', 'drop-shadow', 'grayscale', 'hue-rotate', 'invert'],
  ...['opacity', 'saturate', 'sepia'],
  ...['cubic-bezier', 'steps', 'linear'],
  ...['repeat', 'minmax', 'fit-content'],
  ...['counter', 'counters'],
  ...['env', 'scroll', 'view'],
  ...['circle', 'ellipse', 'inset', 'rect', 'xywh', 'polygon', 'path', 'shape'],
  // In selectors, and in the conditions of @supports and @container.
  ...['is', 'where', 'not', 'has', 'lang', 'dir'],
  ...['nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type'],
  ...['selector', 'style'],
];

/** What a note's own rules may take from the theme. The syntax colours of code are left out. */
export const NOTE_CSS_VARIABLES: Readonly<Record<string, string>> = {
  '--wf-ink': 'Text.',
  '--wf-muted': 'Secondary text, and arrows.',
  '--wf-line': 'Borders.',
  '--wf-paper': 'Page.',
  '--wf-card': 'Surface on the page: a card, a bar, a box.',
  '--wf-accent': 'What matters most.',
  '--wf-accent-fg': 'Text on `--wf-accent`.',
  '--wf-accent-soft': 'Light accent, behind normal text.',
  '--wf-warn': 'Problem or danger.',
  '--wf-ok': 'Success.',
  '--wf-radius': 'Radius of corners.',
  '--wf-font-text': 'Font of the text.',
  '--wf-font-title': 'Font of the large headings.',
  '--wf-font-code': 'Font of code.',
};

/** At-rules a note may use, without the `@`; any other one is refused. */
export const NOTE_CSS_AT_RULES: readonly string[] = [
  ...['media', 'supports', 'container', 'layer', 'scope', 'starting-style'],
  ...['keyframes', 'counter-style', 'property'],
  // The margins of a printed page, inside @page.
  ...['page', 'top-left-corner', 'top-left', 'top-center', 'top-right', 'top-right-corner'],
  ...['bottom-left-corner', 'bottom-left', 'bottom-center', 'bottom-right', 'bottom-right-corner'],
  ...['left-top', 'left-middle', 'left-bottom', 'right-top', 'right-middle', 'right-bottom'],
];

export const NOTE_INPUT_TYPES: readonly string[] = ['radio', 'checkbox'];

/** `<meta name>` that marks the file as a note; its content is the kind. */
export const NOTE_META_NAME = 'condash-note';

export const NOTE_META_NAMES: readonly string[] = [NOTE_META_NAME, 'viewport'];

/** `<template class="live">` is kept for live parts, which do not exist yet. */
export const NOTE_LIVE_CLASS = 'live';

export const NOTE_QUESTION_CLASS = 'question';

export const NOTE_RUN_CLASS = 'run';

/** Class prefix naming the language of a code block, as in `language-ts`. */
export const NOTE_CODE_LANGUAGE_PREFIX = 'language-';

export interface NoteClass {
  name: string;
  namespace: NoteNamespace;
  /** Elements the class works on; absent when any element of the namespace does. */
  elements?: readonly string[];
  /** Class it must be combined with, for a variant such as `callout risk`. */
  variantOf?: string;
  description: string;
}

export const NOTE_CLASSES: readonly NoteClass[] = [
  { name: 'lead', namespace: 'html', description: 'Opening paragraph, larger and muted.' },
  { name: 'callout', namespace: 'html', description: 'Highlighted remark.' },
  { name: 'risk', namespace: 'html', variantOf: 'callout', description: 'Warning colour.' },
  { name: 'ok', namespace: 'html', variantOf: 'callout', description: 'Success colour.' },
  {
    name: 'cols',
    namespace: 'html',
    description: 'Children side by side, stacked when the page is narrow.',
  },
  { name: 'card', namespace: 'html', description: 'Bordered box for a group of content.' },
  { name: 'pill', namespace: 'html', description: 'Small label inside a line of text.' },
  { name: 'accent', namespace: 'html', variantOf: 'pill', description: 'Accent colour.' },
  { name: 'pick', namespace: 'html', elements: ['tr'], description: 'Chosen row of a table.' },
  {
    name: NOTE_QUESTION_CLASS,
    namespace: 'html',
    elements: ['fieldset'],
    description: 'Question whose answer is saved in the note.',
  },
  {
    name: 'mermaid',
    namespace: 'html',
    elements: ['pre'],
    description: 'Mermaid source, drawn as a diagram.',
  },
  {
    name: NOTE_RUN_CLASS,
    namespace: 'html',
    elements: ['a'],
    description: 'Link that opens an interactive part, drawn as a button. Exports leave it out.',
  },
  { name: 'box', namespace: 'svg', description: 'Shape with the card fill and a thin outline.' },
  { name: 'accent', namespace: 'svg', variantOf: 'box', description: 'Accent colour.' },
  {
    name: 'dashed',
    namespace: 'svg',
    variantOf: 'box',
    description: 'Dashed outline without fill.',
  },
  { name: 'arrow', namespace: 'svg', description: 'Connecting line.' },
  { name: 'head', namespace: 'svg', description: 'Arrow head, on the shape inside a `<marker>`.' },
  { name: 'title', namespace: 'svg', description: 'Main label of a shape.' },
  { name: 'sub', namespace: 'svg', description: 'Second label, smaller and muted.' },
  {
    name: 'light',
    namespace: 'svg',
    elements: ['svg'],
    description: 'Imported drawing with fixed colours, kept on a white card.',
  },
];
