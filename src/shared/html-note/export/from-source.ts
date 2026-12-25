/** A note's page made from its source, as the app makes it from the DOM. */
import highlight from 'highlight.js/lib/common';
import {
  attributeValue,
  classNamesOf,
  createHtmlElement,
  isElement,
  isHtmlElement,
  parseMarkup,
  parseNoteSource,
  replaceNode,
  serializeContent,
  setChildren,
  textContent,
  walkNodes,
  type NoteElement,
} from '../source';
import { NOTE_CODE_LANGUAGE_PREFIX } from '../vocabulary';
import type { NoteStyle } from './build';

const MAX_COLOURED_CHARACTERS = 200_000;

interface SourcePage {
  markup: string;
  ownStyles: NoteStyle[];
  /** Lines of the Mermaid diagrams, which stay as text: drawing them takes a browser. */
  diagramLines: number[];
}

/**
 * Prepare a note for the export without a browser.
 *
 * @param source a note that the checker found no error in: nothing is cleaned here
 */
export function pageFromSource(source: string): SourcePage {
  const html: NoteElement[] = [];
  walkNodes(parseNoteSource(source), (node) => {
    if (isElement(node) && isHtmlElement(node)) html.push(node);
  });
  const named = (name: string): NoteElement[] => html.filter(({ tagName }) => tagName === name);

  const styles = named('style');
  for (const style of styles) replaceNode(style, null);
  html.filter(isLoneCode).forEach(colourCode);
  named('table').forEach(boxTable);

  const [root] = named('html');
  const [body] = named('body');
  const attributes = Object.fromEntries(
    [...root.attrs, ...body.attrs].map(({ name, value }) => [name, value]),
  );
  const classes = ['html-note', ...classNamesOf(root), ...classNamesOf(body)];
  const page = createHtmlElement(
    'div',
    { ...attributes, class: classes.join(' ') },
    body.childNodes,
  );
  return {
    markup: serializeContent({ nodeName: '#document-fragment', childNodes: [page] }),
    ownStyles: styles.map((style) => ({
      css: textContent(style),
      media: attributeValue(style, 'media'),
    })),
    diagramLines: named('pre')
      .filter((block) => classNamesOf(block).includes('mermaid'))
      .map((block) => block.sourceCodeLocation!.startLine),
  };
}

/** Markup inside means that the author already marked parts of the code. */
function isLoneCode(element: NoteElement): boolean {
  const { parentNode: parent } = element;
  const isInPre = parent !== null && isElement(parent) && parent.tagName === 'pre';
  return (element.tagName === 'pre' || isInPre) && !element.childNodes.some(isElement);
}

function colourCode(block: NoteElement): void {
  const language = classNamesOf(block)
    .find((name) => name.startsWith(NOTE_CODE_LANGUAGE_PREFIX))
    ?.slice(NOTE_CODE_LANGUAGE_PREFIX.length);
  const code = textContent(block);
  if (!language || !highlight.getLanguage(language)) return;
  if (code.length > MAX_COLOURED_CHARACTERS) return;
  const { value } = highlight.highlight(code, { language, ignoreIllegals: true });
  setChildren(block, parseMarkup(value));
}

/** A table does not shrink below its content: it scrolls in a box of its own. */
function boxTable(table: NoteElement): void {
  for (let parent = table.parentNode; parent && isElement(parent); parent = parent.parentNode) {
    if (parent.tagName === 'table') return;
  }
  const box = createHtmlElement('div', { class: 'table-box' }, []);
  replaceNode(table, box);
  setChildren(box, [table]);
}
