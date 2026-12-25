/**
 * What an HTML visual note (`NN-slug.note.html`) may contain. The checker, the
 * app's cleaner and the generated class reference all read these lists, so the
 * three cannot disagree. Pure data: no DOM and no import.
 */

export type NoteNamespace = 'html' | 'svg';

export const NOTE_HTML_ELEMENTS: readonly string[] = [
  ...['html', 'head', 'body', 'meta', 'title', 'style'],
  ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'blockquote'],
  ...['div', 'span', 'section', 'article', 'aside', 'main', 'header', 'footer'],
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

/** Allowed on every element, next to anything starting with `aria-`. */
export const NOTE_GLOBAL_ATTRIBUTES: readonly string[] = [
  ...['id', 'class', 'style', 'title', 'lang', 'dir', 'role'],
];

export const NOTE_ARIA_ATTRIBUTE_PREFIX = 'aria-';

/** Allowed on the named HTML element only, on top of the global ones. */
export const NOTE_HTML_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  meta: ['charset', 'name', 'content'],
  a: ['href'],
  img: ['src', 'alt', 'width', 'height'],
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
  ...['href', 'xlink:href', 'offset', 'textLength', 'lengthAdjust', 'startOffset'],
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
  ...['font-family', 'font-size', 'font-style', 'font-weight', 'letter-spacing', 'word-spacing'],
  ...['text-anchor', 'text-decoration', 'dominant-baseline', 'alignment-baseline'],
  ...['baseline-shift', 'writing-mode', 'display', 'visibility', 'overflow'],
];

export const NOTE_INPUT_TYPES: readonly string[] = ['radio', 'checkbox'];

/** `<meta name>` that marks the file as a note; its content is the kind. */
export const NOTE_META_NAME = 'condash-note';

/** `<template class="live">` is kept for live parts, which do not exist yet. */
export const NOTE_LIVE_CLASS = 'live';

export const NOTE_QUESTION_CLASS = 'question';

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
