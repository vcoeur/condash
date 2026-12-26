/** Paths of somebody's computer in what an exported note says. */
import { classNamesOf, isElement, isHtmlElement, walkNodes, type NoteElement } from '../source';

/** Folders with one folder for each person: they count wherever they are written. */
const HOME_FOLDERS = 'home|Users';
/** Other usual folders at the top of a disk. In `src/data/` they mean something else. */
const TOP_FOLDERS =
  'root|mnt|media|tmp|var|etc|opt|srv|usr|private|Volumes|data|workspace|run|nix|Library';
const PATH_CHARACTER = String.raw`[^\s"'<>|\`)\]},;]`;

/** Each pattern looks no further than it must: the search takes linear time. */
const PATH_START = new RegExp(
  [
    String.raw`(?<certain>(?<!\w)[Ff]ile:(?=/+(?!/)${PATH_CHARACTER})|/(?:${HOME_FOLDERS})(?=/${PATH_CHARACTER})`,
    String.raw`\$(?:HOME|\{HOME\}|env:USERPROFILE)(?=[/\\])|%USERPROFILE%(?=[/\\])`,
    // A shared folder of Windows, also with its backslashes doubled.
    String.raw`(?<![\\\w])\\{2,4}[\w.-]{2,64}(?=\\{1,2}[\w$]))`,
    String.raw`/(?:${TOP_FOLDERS})(?=/${PATH_CHARACTER})`,
    String.raw`~(?:[A-Za-z_][\w.-]{0,31})?(?=/${PATH_CHARACTER})`,
    String.raw`[A-Za-z]:(?=\\${PATH_CHARACTER})`,
    // In `x:/home/me`, the letter is the name of something else.
    String.raw`(?:[A-Z]|[a-z](?!:/(?:${HOME_FOLDERS}|${TOP_FOLDERS})/)):(?=/[^/\s"'<>])`,
  ].join('|'),
  'g',
);
/** Up to a "=", since a path may be the value of a parameter. */
const WEB_ADDRESS = /https?:\/\/[^\s"'<>|`)\]},;=]*/gi;
const PATH_REST = new RegExp(`${PATH_CHARACTER}*`, 'y');
/** What follows a space inside the name of a folder: `Files (x86)/`. */
const REST_OF_NAME = /(?: [\p{L}\p{N}_(&][\p{L}\p{N}_.()&+-]{0,59}){1,4}[/\\]/uy;

const CONTEXT_LENGTH = 40;
/** Before a path that touches the word on its left: an option, a scheme, `\n` or slashes. */
const JOINS_PATH = /(?:^|[\s"'`(=])-{1,2}[A-Za-z][\w-]*$|:\/\/\S*$|\\[nrt]$|(?:^|[^\w.}~/])\/+$/;
const HTTP_METHOD = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)[\s`]+$/;
const MAX_QUOTED_LENGTH = 400;

/**
 * Find the usual absolute paths in a text, without the punctuation after them. It
 * would rather find one too many, but no address of a web page.
 */
export function absolutePathsIn(source: string): string[] {
  const text = source.replace(WEB_ADDRESS, ' ');
  const paths: string[] = [];
  let end = 0;
  for (const { index, 0: start, groups } of text.matchAll(PATH_START)) {
    if (index < end || !(groups?.certain || canStartAt(text, index))) continue;
    end = endOfPath(text, index, index + start.length);
    paths.push(text.slice(index, end));
  }
  return paths;
}

function canStartAt(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - CONTEXT_LENGTH), index);
  if (/[\w.}~/]$/.test(before)) return JOINS_PATH.test(before);
  return !HTTP_METHOD.test(before);
}

function endOfPath(text: string, start: number, from: number): number {
  const quoted = endOfQuote(text, start);
  if (quoted !== null && quoted > from) return quoted;
  let end = matchAt(PATH_REST, text, from);
  while (text[end] === ' ') {
    const name = text
      .slice(Math.max(start, end - CONTEXT_LENGTH), end)
      .split(/[/\\]/)
      .at(-1)!;
    const next = matchAt(REST_OF_NAME, text, end);
    // Without a capital, this is most often a sentence that goes on: `/tmp/x and/or`.
    if (next === end || /\.\w{1,5}$/.test(name)) break;
    if (!/^\p{Lu}| \p{Lu}/u.test(name + text.slice(end, next))) break;
    end = matchAt(PATH_REST, text, next);
  }
  while (end > from && '.:!?*'.includes(text[end - 1])) end -= 1;
  return end;
}

/** Where the quotes close, when the path starts right after they open. */
function endOfQuote(text: string, start: number): number | null {
  const quote = text[start - 1];
  // The other single quotes are apostrophes.
  const isQuote = quote === '"' || quote === '`' || (quote === "'" && !/\w/.test(text[start - 2]));
  if (!isQuote) return null;
  for (let i = start; i < Math.min(text.length, start + MAX_QUOTED_LENGTH); i += 1) {
    if (text[i] === quote) return i;
    if (text[i] === '\n') return quote === '`' ? i : null;
  }
  return null;
}

/** Where the pattern, which is sticky, stops matching from `position`. */
function matchAt(pattern: RegExp, text: string, position: number): number {
  pattern.lastIndex = position;
  return position + (pattern.exec(text)?.[0].length ?? 0);
}

const INLINE_ELEMENTS = new Set(
  `a abbr b bdi bdo cite data del dfn em i ins kbd label mark q s samp small span strong sub
  sup time tspan u var wbr`.split(/\s+/),
);

/** What the file says, once it is cleaned. */
export interface ReadPage {
  body: NoteElement;
  /** Rules that are not in the body. */
  styles: readonly string[];
  /** The `data:` addresses of the images that the body only stands for. */
  images: readonly string[];
  /** The page places its elements next to one another without a space between them. */
  isLaidOut: boolean;
}

/**
 * Find the absolute paths in the text of a page, its attributes, its rules and
 * the SVG images that it embeds: all that can be read in the file.
 */
export function absolutePathsOf({ body, styles, images, isLaidOut }: ReadPage): Set<string> {
  const paths = new Set([...styles.flatMap(absolutePathsIn), ...images.flatMap(pathsInAttribute)]);
  const texts: string[] = [];
  let lastBlock: unknown = null;
  walkNodes(body, (node) => {
    if (isElement(node)) {
      if (node.tagName === 'br') lastBlock = null;
      for (const { value } of node.attrs) {
        for (const path of pathsInAttribute(value)) paths.add(path);
      }
    } else if (node.nodeName === '#text' && 'value' in node) {
      const block = blockOf(node.parentNode, isLaidOut);
      // Colours split a path in code between elements, but a path ends with its block.
      if (block !== lastBlock) texts.push(isElement(block) && isShortCode(block) ? '\n`' : '\n');
      lastBlock = block;
      texts.push(node.value);
    }
  });
  for (const path of absolutePathsIn(`${texts.join('')}\n`)) paths.add(path);
  return paths;
}

type Parent = NoteElement['parentNode'];

function blockOf(parent: Parent, isLaidOut: boolean): Parent {
  const canJoin = !isLaidOut || isInRunningText(parent);
  let element = parent;
  while (canJoin && element && isElement(element) && isHtmlElement(element)) {
    if (!INLINE_ELEMENTS.has(element.tagName)) break;
    element = element.parentNode;
  }
  return element;
}

function isShortCode({ tagName, parentNode }: NoteElement): boolean {
  return tagName === 'code' && !(isElement(parentNode) && parentNode.tagName === 'pre');
}

/** Prose and code, where one word may be in several elements. */
function isInRunningText(parent: Parent): boolean {
  for (let element = parent; element && isElement(element); element = element.parentNode) {
    if (['pre', 'code', 'p'].includes(element.tagName)) return true;
    if (classNamesOf(element).some((name) => name === 'hljs' || name === 'plan-prose')) return true;
  }
  return false;
}

function pathsInAttribute(value: string): string[] {
  if (!/^\s*data:/i.test(value)) return absolutePathsIn(value);
  // Drawing programs write where they saved the file.
  if (!/^\s*data:image\/svg\+xml/i.test(value)) return [];
  const comma = value.indexOf(',');
  const content = value.slice(comma + 1);
  const isBase64 = /;\s*base64\s*$/i.test(value.slice(0, comma));
  return absolutePathsIn(isBase64 ? decodeBase64(content) : decodePercents(content));
}

function decodePercents(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function decodeBase64(text: string): string {
  try {
    const bytes = Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    // Not an image that a browser can show either.
    return '';
  }
}
