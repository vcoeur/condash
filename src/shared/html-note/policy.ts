/**
 * The questions the checker and the app's cleaner ask about one element,
 * attribute or address, answered from the vocabulary. No DOM and no parser.
 */
import {
  NOTE_ARIA_ATTRIBUTE_PREFIX,
  NOTE_GLOBAL_ATTRIBUTES,
  NOTE_HTML_ATTRIBUTES,
  NOTE_HTML_ELEMENTS,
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
  if (namespace === 'svg') {
    return NOTE_SVG_ATTRIBUTES.includes(attribute) || NOTE_SVG_STYLE_ATTRIBUTES.includes(attribute);
  }
  return Object.hasOwn(NOTE_HTML_ATTRIBUTES, element)
    ? NOTE_HTML_ATTRIBUTES[element].includes(attribute)
    : false;
}

/**
 * - `fragment`: a place in the same note (`#id`)
 * - `local`: a file, relative to the note
 * - `web`: http or https
 * - `mail`: mailto
 * - `image-data`: an embedded bitmap
 * - `unsafe`: everything else
 */
export type NoteUrlKind = 'fragment' | 'local' | 'web' | 'mail' | 'image-data' | 'unsafe';

const URL_SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const EMBEDDED_BITMAP = /^data:image\/(?:png|jpeg|gif|webp|avif)[;,]/i;

/** The address as a browser reads it: outer spaces, tabs and line breaks do not count. */
function normaliseUrl(value: string): string {
  return value
    .replace(/[\t\n\r]/g, '')
    .replace(/^[\u0000-\u0020]+/, '')
    .replace(/[\u0000-\u0020]+$/, '');
}

/** Sort an address by what following it or loading it would do. */
export function classifyNoteUrl(value: string): NoteUrlKind {
  const url = normaliseUrl(value);
  if (url.startsWith('#')) return 'fragment';
  const scheme = URL_SCHEME.exec(url)?.[1].toLowerCase();
  if (scheme === undefined) {
    // `//host/file` and its backslash spellings take the scheme of the page.
    return /^[\\/]{2}/.test(url) ? 'unsafe' : 'local';
  }
  if (scheme === 'http' || scheme === 'https') return 'web';
  if (scheme === 'mailto') return 'mail';
  return EMBEDDED_BITMAP.test(url) ? 'image-data' : 'unsafe';
}

/** File path of a `local` address: no query, no fragment, percent escapes decoded. */
export function localUrlPath(value: string): string {
  const path = normaliseUrl(value).split(/[?#]/)[0];
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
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
