/** Reading a note's source with parse5, keeping the position of every tag. */
import {
  defaultTreeAdapter,
  html as htmlNames,
  parse,
  parseFragment,
  serialize,
  type DefaultTreeAdapterTypes,
} from 'parse5';
import { MAX_ELEMENTS } from './policy';

export type NoteDocument = DefaultTreeAdapterTypes.Document;
export type NoteElement = DefaultTreeAdapterTypes.Element;
export type NoteComment = DefaultTreeAdapterTypes.CommentNode;
type NoteNode = DefaultTreeAdapterTypes.Node;
export type NoteChild = DefaultTreeAdapterTypes.ChildNode;

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/**
 * Parse a note. Positions in the result are offsets into `source`.
 */
export function parseNoteSource(source: string): NoteDocument {
  return parseWith(defaultTreeAdapter, source);
}

/** What stopped the parsing of a note: elements inside one another, or elements in all. */
export type NoteLimit = 'depth' | 'elements';

class LimitPassed extends Error {
  constructor(readonly limit: NoteLimit) {
    super(limit);
  }
}

/**
 * Parse a note, unless it grows too large a tree. parse5 takes quadratic time on
 * nested blocks, and each `<p>` opens again every formatting tag left open before
 * it: 82 KB can make millions of elements. The limits bound the tree, not the
 * time: a small file made to be slow, such as `<body>` repeated with new
 * attributes, can still take many seconds. Only parse a note that someone opens
 * or checks.
 *
 * @returns the limit that the note passes, if any: more than `maxDepth`
 *   elements open at once, or more than `MAX_ELEMENTS` created
 */
export function parseNoteWithinLimits(source: string, maxDepth: number): NoteDocument | NoteLimit {
  let depth = 0;
  let created = 0;
  const countingAdapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    // Counted here, because some elements never reach the finished tree.
    createElement: (...element) => {
      created += 1;
      if (created > MAX_ELEMENTS) throw new LimitPassed('elements');
      return defaultTreeAdapter.createElement(...element);
    },
    onItemPush: () => {
      depth += 1;
      if (depth > maxDepth) throw new LimitPassed('depth');
    },
    onItemPop: () => {
      depth -= 1;
    },
  };
  try {
    return parseWith(countingAdapter, source);
  } catch (error) {
    if (error instanceof LimitPassed) return error.limit;
    throw error;
  }
}

function parseWith(treeAdapter: typeof defaultTreeAdapter, source: string): NoteDocument {
  // A byte order mark would push the head into the body. A space of the same
  // length keeps every offset right.
  const text = source.startsWith('\ufeff') ? ` ${source.slice(1)}` : source;
  // The app cleans notes with scripting off, which changes how <noscript> reads.
  return parse(text, { treeAdapter, sourceCodeLocationInfo: true, scriptingEnabled: false });
}

export function isHtmlElement(element: NoteElement): boolean {
  return element.namespaceURI === HTML_NAMESPACE;
}

export function isSvgElement(element: NoteElement): boolean {
  return element.namespaceURI === SVG_NAMESPACE;
}

export function isElement(node: NoteNode | null): node is NoteElement {
  return node !== null && 'tagName' in node;
}

export function isComment(node: NoteNode): node is NoteComment {
  return node.nodeName === '#comment';
}

function isTemplate(node: NoteNode): node is DefaultTreeAdapterTypes.Template {
  return 'content' in node;
}

/**
 * Visit every node below `root` in document order. The content of a
 * `<template>` is skipped unless asked for, as a browser does not render it.
 * The loop keeps its own stack, so a deeply nested file cannot overflow it.
 *
 * @param visit returns false to skip what is below the node
 */
export function walkNodes(
  root: NoteNode,
  visit: (node: NoteNode) => boolean | void,
  options: { includeTemplates?: boolean } = {},
): void {
  const childrenOf = (node: NoteNode): NoteNode[] => {
    if (options.includeTemplates && isTemplate(node)) return node.content.childNodes;
    return 'childNodes' in node ? node.childNodes : [];
  };
  const pending = [...childrenOf(root)].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (visit(node) === false) continue;
    const children = childrenOf(node);
    for (let i = children.length - 1; i >= 0; i -= 1) pending.push(children[i]);
  }
}

export function attributeValue(element: NoteElement, name: string): string | null {
  return element.attrs.find((attribute) => attribute.name === name)?.value ?? null;
}

export function classNamesOf(element: NoteElement): string[] {
  return (attributeValue(element, 'class') ?? '').split(/\s+/).filter((name) => name !== '');
}

export function textContent(root: NoteNode): string {
  let text = '';
  walkNodes(root, (node) => {
    if (node.nodeName === '#text' && 'value' in node) text += node.value;
  });
  return text;
}

/** A new HTML element, in no document yet. */
export function createHtmlElement(
  tagName: string,
  attributes: Readonly<Record<string, string>>,
  children: readonly NoteChild[],
): NoteElement {
  const attrs = Object.entries(attributes).map(([name, value]) => ({ name, value }));
  const element = defaultTreeAdapter.createElement(tagName, htmlNames.NS.HTML, attrs);
  setChildren(element, children);
  return element;
}

export function createText(value: string): NoteChild {
  const text: DefaultTreeAdapterTypes.TextNode = { nodeName: '#text', value, parentNode: null };
  return text;
}

/** Read a piece of markup made by condash itself. */
export function parseMarkup(markup: string): NoteChild[] {
  return parseFragment(markup).childNodes;
}

/** Put `children`, which must be in no other element, in place of what `element` holds. */
export function setChildren(element: NoteElement, children: readonly NoteChild[]): void {
  element.childNodes = [...children];
  for (const child of children) child.parentNode = element;
}

/** Take a node out of the tree, and put another one in its place if there is one. */
export function replaceNode(node: NoteChild, replacement: NoteChild | null): void {
  if (node.parentNode && replacement) {
    defaultTreeAdapter.insertBefore(node.parentNode, replacement, node);
  }
  defaultTreeAdapter.detachNode(node);
}

/**
 * HTML ignores one line break right after these tags. parse5 writes none for a
 * text that starts with one, which would lose it.
 */
const lineBreakKeeper: typeof defaultTreeAdapter = {
  ...defaultTreeAdapter,
  getTextNodeContent: (text) => {
    const parent = text.parentNode;
    const isFirstIn =
      parent !== null &&
      parent.childNodes[0] === text &&
      /^(?:pre|textarea)$/.test(parent.nodeName);
    return isFirstIn && text.value.startsWith('\n') ? `\n${text.value}` : text.value;
  },
};

/** The HTML of what is below `root`. */
export function serializeContent(root: DefaultTreeAdapterTypes.ParentNode): string {
  return serialize(root, { treeAdapter: lineBreakKeeper });
}

/**
 * Text from a note, quoted for a message: shortened, on one line, and without
 * control characters that a terminal would obey.
 */
export function quote(text: string): string {
  const short = text.length > 80 ? `${text.slice(0, 77)}...` : text;
  return JSON.stringify(short).replace(/[\u007f-\u009f]/g, '');
}
