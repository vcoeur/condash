/** Reading a note's source with parse5, keeping the position of every tag. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5';
import { MAX_ELEMENTS } from './policy';

export type NoteDocument = DefaultTreeAdapterTypes.Document;
export type NoteElement = DefaultTreeAdapterTypes.Element;
export type NoteComment = DefaultTreeAdapterTypes.CommentNode;
type NoteNode = DefaultTreeAdapterTypes.Node;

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

/** Parse a note as `parseNoteWithinLimits` does, when which limit it passes does not matter. */
export function parseShallowNote(source: string, maxDepth: number): NoteDocument | null {
  const note = parseNoteWithinLimits(source, maxDepth);
  return typeof note === 'string' ? null : note;
}

/**
 * Parse a note, unless a small file made to be slow would block the app. parse5
 * takes quadratic time on nested blocks, and each `<p>` opens again every
 * formatting tag left open before it: 82 KB can make millions of elements.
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

/**
 * Text from a note, quoted for a message: shortened, on one line, and without
 * control characters that a terminal would obey.
 */
export function quote(text: string): string {
  const short = text.length > 80 ? `${text.slice(0, 77)}...` : text;
  return JSON.stringify(short).replace(/[\u007f-\u009f]/g, '');
}
