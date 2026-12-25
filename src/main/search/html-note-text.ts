/**
 * What a reader sees of an HTML visual note, as text: one line for each block,
 * headings marked as in Markdown, so that titles, regions and snippets are found
 * the same way. Every note is read here without being opened, so this is one
 * pass over the tags and not an HTML parser, which a small hostile file can
 * block for seconds. The result is never markup: on a malformed note it may be
 * a little wrong. Loaded on demand, since the entity table is large.
 */
import { unescapeAll } from 'markdown-it/lib/common/utils.mjs';

/** Elements left out with all they hold, up to the first end tag of that name. */
const UNSEEN_ELEMENTS: ReadonlySet<string> = new Set([
  ...['title', 'desc', 'style', 'script', 'noscript', 'iframe'],
]);

/** Elements that share a line with the text around them. */
const INLINE_ELEMENTS: ReadonlySet<string> = new Set([
  ...['a', 'span', 'strong', 'b', 'em', 'i', 's', 'u', 'del', 'ins', 'mark', 'small', 'sub'],
  ...['sup', 'abbr', 'cite', 'q', 'time', 'code', 'kbd', 'samp', 'var', 'label', 'tspan'],
  ...['img', 'input', 'wbr'],
]);

const HEADING_OR_CODE = /^(?:h[1-6]|pre)$/;

/**
 * @param source the content of a `.note.html` file
 * @returns the name of the note as the first heading, then its lines
 */
export function htmlNoteText(source: string): string {
  const markupStart = /<(?:!--|\/?([a-z][^\s/>]*)|[!?/])/gi;
  const lines: { block: string; text: string }[] = [];
  let title = '';
  let text = '';
  /** The block that the text is in, and the open heading or code around it. */
  let block = '';
  let headingOrCode = '';
  let openTemplates = 0;
  let hasDrawing = false;

  function endLine(): void {
    const line = block === 'pre' ? decodeEntities(text).trim() : oneLine(text);
    if (line !== '') lines.push({ block, text: line });
    text = '';
  }

  let position = 0;
  while (position < source.length) {
    markupStart.lastIndex = position;
    const markup = markupStart.exec(source);
    if (openTemplates === 0) text += source.slice(position, markup?.index);
    if (!markup) break;

    const name = markup[1]?.toLowerCase();
    if (name === undefined) {
      // From the third character, since `<!-->` is a whole comment.
      position = endOf(markup[0] === '<!--' ? '-->' : '>', source, markup.index + 2);
      continue;
    }
    const isEndTag = markup[0][1] === '/';
    position = endOfTag(source, markupStart.lastIndex);

    if (UNSEEN_ELEMENTS.has(name)) {
      const isEmpty = source[position - 2] === '/';
      if (isEndTag || isEmpty) continue;
      const contentEnd = startOfEndTag(name, source, position);
      // In a drawing, a <title> is a hint about a shape.
      if (name === 'title' && title === '' && !hasDrawing && openTemplates === 0) {
        title = oneLine(source.slice(position, contentEnd));
      }
      position = contentEnd;
    } else if (name === 'template') {
      openTemplates = Math.max(0, openTemplates + (isEndTag ? -1 : 1));
    } else if (openTemplates > 0) {
      continue;
    } else if (name === 'br') {
      text += ' ';
    } else if (!INLINE_ELEMENTS.has(name)) {
      endLine();
      if (name === 'svg') hasDrawing = true;
      if (HEADING_OR_CODE.test(name)) headingOrCode = isEndTag ? '' : name;
      block = isEndTag ? headingOrCode : name;
    }
  }
  endLine();

  // First, because the search takes the first line that looks like a heading for
  // the title, and a line of code may start with a `#`.
  const heading = lines.find((line) => line.block === 'h1');
  const noteName = heading?.text ?? title;
  const body = lines.filter((line) => line !== heading).map(markHeading);
  return [...(noteName === '' ? [] : [`# ${noteName}`]), ...body].join('\n');
}

function markHeading({ block, text }: { block: string; text: string }): string {
  const level = /^h([1-6])$/.exec(block)?.[1];
  return level ? `${'#'.repeat(Number(level))} ${text}` : text;
}

/** The position after the next `mark`, or the end of the source. */
function endOf(mark: string, source: string, from: number): number {
  const start = source.indexOf(mark, from);
  return start === -1 ? source.length : start + mark.length;
}

/** The position after a tag, from inside it. A quoted value may hold a `>`. */
function endOfTag(source: string, from: number): number {
  let position = from;
  let isValueStart = false;
  while (position < source.length) {
    const character = source[position];
    if (character === '>') return position + 1;
    if (isValueStart && (character === '"' || character === "'")) {
      position = endOf(character, source, position + 1);
      isValueStart = false;
      continue;
    }
    if (!/\s/.test(character)) isValueStart = character === '=';
    position += 1;
  }
  return position;
}

function startOfEndTag(name: string, source: string, from: number): number {
  const endTag = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
  endTag.lastIndex = from;
  return endTag.exec(source)?.index ?? source.length;
}

function oneLine(text: string): string {
  return decodeEntities(text).replace(/\s+/g, ' ').trim();
}

function decodeEntities(text: string): string {
  // One entity at a time: `unescapeAll` alone would also remove backslashes.
  return text.replace(/&#?[a-z0-9]{1,31};/gi, (entity) => unescapeAll(entity));
}
