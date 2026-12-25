/**
 * The questions the checker and the app's cleaner ask about one element,
 * attribute or address, answered from the vocabulary. No DOM and no parser.
 */
import {
  NOTE_ARIA_ATTRIBUTE_PREFIX,
  NOTE_CSS_AT_RULES,
  NOTE_CSS_FUNCTIONS,
  NOTE_DATA_ATTRIBUTE_PREFIX,
  NOTE_GLOBAL_ATTRIBUTES,
  NOTE_HTML_ATTRIBUTES,
  NOTE_HTML_ELEMENTS,
  NOTE_INPUT_TYPES,
  NOTE_META_NAMES,
  NOTE_SVG_ATTRIBUTES,
  NOTE_SVG_ELEMENTS,
  NOTE_SVG_STYLE_ATTRIBUTES,
  type NoteNamespace,
} from './vocabulary';

/** Whether a note may contain this element. Names keep their DOM casing. */
export function isAllowedElement(namespace: NoteNamespace, element: string): boolean {
  return (namespace === 'svg' ? NOTE_SVG_ELEMENTS : NOTE_HTML_ELEMENTS).includes(element);
}

/**
 * Whether this attribute may appear on this element.
 *
 * @param attribute qualified name in DOM casing, such as `viewBox` or `xlink:href`
 */
export function isAllowedAttribute(
  namespace: NoteNamespace,
  element: string,
  attribute: string,
): boolean {
  if (NOTE_GLOBAL_ATTRIBUTES.includes(attribute)) return true;
  if (attribute.startsWith(NOTE_ARIA_ATTRIBUTE_PREFIX)) return true;
  if (attribute.startsWith(NOTE_DATA_ATTRIBUTE_PREFIX)) return true;
  if (namespace === 'svg') {
    return NOTE_SVG_ATTRIBUTES.includes(attribute) || NOTE_SVG_STYLE_ATTRIBUTES.includes(attribute);
  }
  return Object.hasOwn(NOTE_HTML_ATTRIBUTES, element)
    ? NOTE_HTML_ATTRIBUTES[element].includes(attribute)
    : false;
}

/** Lower case as HTML compares names: toLowerCase() also turns the Kelvin sign into a "k". */
export function asciiLowerCase(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** Whether an `<input>` may have this type, as written; a missing one is `''`. */
export function isAllowedInputType(type: string): boolean {
  return NOTE_INPUT_TYPES.includes(asciiLowerCase(type));
}

/** Whether a `<meta>` may have this name. */
export function isAllowedMetaName(name: string): boolean {
  return NOTE_META_NAMES.includes(name);
}

/**
 * Whether a `<meta charset>` may declare this encoding. In any other one a
 * browser reads text that was never checked: some hide a quote or a `<`.
 */
export function isAllowedCharset(value: string): boolean {
  return /^utf-8$/i.test(value);
}

/** Most elements that may be inside one another, counted from `<html>` included. */
export const MAX_NESTING_DEPTH = 256;

/**
 * Most elements a note may make a parser create. A large hand-made drawing has
 * about 500, and a course of 3 MB has 10,000.
 */
export const MAX_ELEMENTS = 50_000;

/** Most elements that all the `<use>` of one note may copy, together. */
export const MAX_COPIED_ELEMENTS = 10_000;

/** An element as `findUseProblems` needs it, whichever parser read the note. */
export interface NoteTreeEntry {
  /** Position of the parent in the list, or -1. */
  parent: number;
  id: string | null;
  /** On an SVG `<use>`, its `href` and `xlink:href` as written; null on any other element. */
  useAddresses: readonly string[] | null;
}

/**
 * - `address`: not a plain `#id`
 * - `nested`: what it copies is or holds a `<use>`, so copies could multiply
 * - `too-many`: it would exceed `MAX_COPIED_ELEMENTS`
 */
export type NoteUseProblem = 'address' | 'nested' | 'too-many';

/**
 * The `<use>` a note may not have. Without them, the others copy at most
 * `MAX_COPIED_ELEMENTS`. Nothing is copied to find out, and the time is linear.
 * This covers `<use>` only: a pattern, a mask or a marker is also drawn again
 * wherever it is used, without a limit here.
 *
 * @param entries every element of the note, in document order
 * @returns the problem of each refused `<use>`, by its position in `entries`
 */
export function findUseProblems(entries: readonly NoteTreeEntry[]): Map<number, NoteUseProblem> {
  const sizes = entries.map(() => 1);
  const holdsUse = entries.map(({ useAddresses }) => useAddresses !== null);
  const targets = new Map<string, { size: number; holdsUse: boolean }>();
  // Children come after their parent, so from the end each one is complete.
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const { parent, id } = entries[i];
    if (parent >= 0) {
      sizes[parent] += sizes[i];
      holdsUse[parent] ||= holdsUse[i];
    }
    if (id === null) continue;
    // Of a repeated id, the worst counts: cleaning can change which comes first.
    const same = targets.get(id);
    targets.set(id, {
      size: Math.max(sizes[i], same?.size ?? 0),
      holdsUse: holdsUse[i] || (same?.holdsUse ?? false),
    });
  }

  const problems = new Map<number, NoteUseProblem>();
  let copied = 0;
  entries.forEach(({ useAddresses }, position) => {
    if (useAddresses === null) return;
    // Browsers disagree on spaces and escapes in this address, so it has none.
    const ids = useAddresses.map((address) => /^#([^\0- %]+)$/.exec(address)?.[1]);
    const copies = ids.map((id) => (id === undefined ? undefined : targets.get(id)));
    const size = copies.reduce((sum, target) => sum + (target?.size ?? 0), 0);
    if (ids.includes(undefined)) problems.set(position, 'address');
    else if (copies.some((target) => target?.holdsUse)) problems.set(position, 'nested');
    else if (copied + size > MAX_COPIED_ELEMENTS) problems.set(position, 'too-many');
    else copied += size;
  });
  return problems;
}

const CSS_FUNCTIONS = new Set(NOTE_CSS_FUNCTIONS.map((name) => name.toLowerCase()));

/** Whether CSS in a note may use this function. Escapes are already decoded. */
export function isAllowedCssFunction(name: string): boolean {
  return CSS_FUNCTIONS.has(name.toLowerCase());
}

/** Whether CSS in a note may use this at-rule, named without its `@`. */
export function isAllowedCssAtRule(name: string): boolean {
  return NOTE_CSS_AT_RULES.includes(name.toLowerCase());
}

/**
 * - `fragment`: a place in the same note (`#id`)
 * - `local`: a file, by a path relative to the note. The path may climb with
 *   `..`, even out of the conception: the caller decides how far it follows
 * - `web`: http or https
 * - `mail`: mailto
 * - `image-data`: an embedded bitmap
 * - `unsafe`: everything else, absolute paths included
 */
export type NoteUrlKind = 'fragment' | 'local' | 'web' | 'mail' | 'image-data' | 'unsafe';

const URL_SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const EMBEDDED_BITMAP = /^data:image\/(?:png|jpeg|gif|webp|avif)[;,]/i;

/** The address as a browser reads it: outer spaces, tabs and line breaks do not count. */
function normaliseUrl(value: string): string {
  const url = value.replace(/[\t\n\r]/g, '');
  // A pattern ending in `+$` would retry at every inner space: quadratic time.
  let start = 0;
  let end = url.length;
  while (start < end && url[start] <= ' ') start += 1;
  while (end > start && url[end - 1] <= ' ') end -= 1;
  return url.slice(start, end);
}

/** Sort an address by what following it or loading it would do. */
export function classifyNoteUrl(value: string): NoteUrlKind {
  const url = normaliseUrl(value);
  if (url.startsWith('#')) return 'fragment';
  const scheme = URL_SCHEME.exec(url)?.[1].toLowerCase();
  if (scheme === undefined) return isRelativePath(decodedPath(url)) ? 'local' : 'unsafe';
  if (scheme === 'http' || scheme === 'https') return 'web';
  if (scheme === 'mailto') return 'mail';
  return EMBEDDED_BITMAP.test(url) ? 'image-data' : 'unsafe';
}

/**
 * Whether the address holds an image itself. Wider than `image-data`: it is also
 * true for the SVG images that condash embeds, which a note may not hold.
 */
export function isEmbeddedImage(value: string): boolean {
  return /^data:image\//i.test(normaliseUrl(value));
}

/** File path of a `local` address: no query, no fragment, percent escapes decoded. */
export function localUrlPath(value: string): string {
  const url = normaliseUrl(value);
  return decodedPath(url) ?? pathOf(url);
}

function pathOf(url: string): string {
  return url.split(/[?#]/)[0];
}

/** Null when a percent escape is malformed. */
function decodedPath(url: string): string | null {
  try {
    return decodeURIComponent(pathOf(url));
  } catch {
    return null;
  }
}

/**
 * Asked of the decoded path, since escapes can spell `//host` or `C:`. A
 * backslash separates folders on Windows, where two of them name a host.
 */
function isRelativePath(path: string | null): boolean {
  return path !== null && !path.includes('\\') && !/^(?:\/|[a-z]:)/i.test(path);
}

/** Address kinds a `url()` in CSS or in an SVG style attribute may have. */
export const NOTE_CSS_URL_KINDS: readonly NoteUrlKind[] = ['fragment', 'image-data'];

const LINK_KINDS: readonly NoteUrlKind[] = ['fragment', 'local', 'web', 'mail'];
const IMAGE_KINDS: readonly NoteUrlKind[] = ['local', 'image-data'];
const SVG_REFERENCE_KINDS: readonly NoteUrlKind[] = ['fragment'];

/**
 * Address kinds allowed in this attribute, or null when it holds no address.
 */
export function allowedUrlKinds(
  namespace: NoteNamespace,
  element: string,
  attribute: string,
): readonly NoteUrlKind[] | null {
  const isAddress =
    attribute === 'href' ||
    attribute === 'src' ||
    (namespace === 'svg' && attribute === 'xlink:href');
  if (!isAddress) return null;
  if (element === 'a') return LINK_KINDS;
  if (element === 'img' || element === 'image') return IMAGE_KINDS;
  return SVG_REFERENCE_KINDS;
}
