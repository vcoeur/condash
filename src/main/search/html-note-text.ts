/**
 * What a reader sees of an HTML visual note, as text: one line for each block,
 * headings marked as in Markdown, so that titles, regions and snippets are found
 * the same way. Loaded on demand, since it brings an HTML parser with it.
 */
import { MAX_NESTING_DEPTH } from '../../shared/html-note/policy';
import {
  isElement,
  isHtmlElement,
  parseShallowNote,
  textContent,
  walkNodes,
  type NoteElement,
} from '../../shared/html-note/source';

const UNSEEN_ELEMENTS: ReadonlySet<string> = new Set([
  ...['title', 'desc', 'style', 'script', 'template', 'noscript', 'iframe'],
]);

/** Elements that share a line with the text around them. */
const INLINE_ELEMENTS: ReadonlySet<string> = new Set([
  ...['a', 'span', 'strong', 'b', 'em', 'i', 's', 'u', 'del', 'ins', 'mark', 'small', 'sub'],
  ...['sup', 'abbr', 'cite', 'q', 'time', 'code', 'kbd', 'samp', 'var', 'label', 'tspan'],
]);

/**
 * @param source the content of a `.note.html` file
 * @returns the name of the note as the first heading, then its lines; nothing
 *   for a note nested too deep to read in a reasonable time
 */
export function htmlNoteText(source: string): string {
  const note = parseShallowNote(source, MAX_NESTING_DEPTH);
  // The viewer does not open such a note either. Search still finds its name.
  if (note === null) return '';
  const pieces: { block: NoteElement | null; text: string }[] = [];
  /** The nearest block around the text directly inside each element. */
  const blocks = new Map<NoteElement, NoteElement | null>();
  let title = '';

  walkNodes(note, (node) => {
    if (isElement(node)) {
      if (title === '' && isHtmlElement(node) && node.tagName === 'title')
        title = oneLine(textContent(node));
      if (UNSEEN_ELEMENTS.has(node.tagName)) return false;
      if (node.tagName === 'br' && pieces.length > 0) pieces[pieces.length - 1].text += ' ';
      const isInline = INLINE_ELEMENTS.has(node.tagName);
      blocks.set(node, isInline ? blockOf(node.parentNode) : node);
      return;
    }
    if (node.nodeName !== '#text' || !('value' in node)) return;
    const block = blockOf(node.parentNode);
    const last = pieces.at(-1);
    if (last && last.block === block) last.text += node.value;
    else pieces.push({ block, text: node.value });
  });

  function blockOf(parent: NoteElement['parentNode']): NoteElement | null {
    return (isElement(parent) && blocks.get(parent)) || null;
  }

  // First, because the search takes the first line that looks like a heading for
  // the title, and a line of code may start with a `#`.
  const heading = pieces.find(({ block, text }) => block?.tagName === 'h1' && oneLine(text) !== '');
  const name = heading ? oneLine(heading.text) : title;
  const lines = pieces
    .filter((piece) => piece !== heading)
    .map(({ block, text }) => lineOf(block, text));
  return [name && `# ${name}`, ...lines].filter((line) => line !== '').join('\n');
}

function lineOf(block: NoteElement | null, text: string): string {
  if (block?.tagName === 'pre') return text.trim();
  const line = oneLine(text);
  const headingLevel = /^h([1-6])$/.exec(block?.tagName ?? '')?.[1];
  return headingLevel && line !== '' ? `${'#'.repeat(Number(headingLevel))} ${line}` : line;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
