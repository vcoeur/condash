import createDOMPurify from 'dompurify';
import type { DOMPurify } from 'dompurify';
import {
  allowedUrlKinds,
  classifyNoteUrl,
  isAllowedAttribute,
  isAllowedCharset,
  isAllowedElement,
  isAllowedInputType,
  isAllowedMetaName,
} from '@shared/html-note/policy';
import {
  NOTE_GLOBAL_ATTRIBUTES,
  NOTE_HTML_ATTRIBUTES,
  NOTE_HTML_ELEMENTS,
  NOTE_SVG_ATTRIBUTES,
  NOTE_SVG_ELEMENTS,
  NOTE_SVG_STYLE_ATTRIBUTES,
  type NoteNamespace,
} from '@shared/html-note/vocabulary';
import { isSafeCss, removeCostlyCopies } from '../clean-diagram';
import { pathToCondashFileUrl } from '../markdown';
import { resolvePath } from '../md-link-router';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

let cleaner: DOMPurify | null = null;

/** An instance of its own: hooks on the shared one would also run for MDX notes. */
function getCleaner(): DOMPurify {
  if (!cleaner) {
    cleaner = createDOMPurify(window);
    cleaner.addHook('afterSanitizeAttributes', (node) => {
      if (node instanceof Element) applyNotePolicy(node);
    });
  }
  return cleaner;
}

/**
 * Turn the source of a note into elements that are safe to put in the app.
 *
 * @param source the file, untrusted
 * @param notePath absolute path of the note, which its images are relative to
 * @returns the `<html>` element, still outside the app's document
 */
export function cleanNote(source: string, notePath: string): HTMLElement {
  const html = getCleaner().sanitize(source, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    ALLOWED_TAGS: [...NOTE_HTML_ELEMENTS, ...NOTE_SVG_ELEMENTS],
    ALLOWED_ATTR: [
      ...NOTE_GLOBAL_ATTRIBUTES,
      ...Object.values(NOTE_HTML_ATTRIBUTES).flat(),
      ...NOTE_SVG_ATTRIBUTES,
      ...NOTE_SVG_STYLE_ATTRIBUTES,
    ],
    // This would drop ids and names such as "title", which anchors and questions
    // use. It guards against ids that shadow properties of `document` and of
    // forms: a note lives in a shadow root, which `document` does not search,
    // and cannot hold a form.
    SANITIZE_DOM: false,
  }) as HTMLElement;
  removeCostlyCopies(html);
  loadLocalImages(html, notePath);
  return html;
}

/** DOMPurify compares lower-case names alone; the policy knows which element
 *  and namespace each one belongs to, and what its value may be. */
function applyNotePolicy(element: Element): void {
  const namespace = namespaceOf(element);
  const name = element.localName;
  if (
    namespace === null ||
    !isAllowedElement(namespace, name) ||
    (name === 'input' && !isAllowedInputType(element.getAttribute('type') ?? '')) ||
    (name === 'meta' && !isAllowedMeta(element)) ||
    (name === 'style' && !isSafeCss(element.textContent ?? ''))
  ) {
    element.remove();
    return;
  }
  for (const attribute of [...element.attributes]) {
    if (!isSafeAttribute(namespace, name, attribute)) element.removeAttributeNode(attribute);
  }
}

function isAllowedMeta(meta: Element): boolean {
  const charset = meta.getAttribute('charset');
  const name = meta.getAttribute('name');
  return (
    (charset === null || isAllowedCharset(charset)) && (name === null || isAllowedMetaName(name))
  );
}

function namespaceOf(element: Element): NoteNamespace | null {
  if (element.namespaceURI === HTML_NAMESPACE) return 'html';
  return element.namespaceURI === SVG_NAMESPACE ? 'svg' : null;
}

function isSafeAttribute(namespace: NoteNamespace, element: string, attribute: Attr): boolean {
  if (!isAllowedAttribute(namespace, element, attribute.name)) return false;
  const urlKinds = allowedUrlKinds(namespace, element, attribute.name);
  if (urlKinds) return urlKinds.includes(classifyNoteUrl(attribute.value));
  const isCss = attribute.name === 'style' || NOTE_SVG_STYLE_ATTRIBUTES.includes(attribute.name);
  return !isCss || isSafeCss(attribute.value);
}

/** The app serves local files under its own scheme only, and refuses there what
 *  lies outside the conception. */
function loadLocalImages(html: HTMLElement, notePath: string): void {
  for (const image of html.querySelectorAll('img, image')) {
    for (const name of ['src', 'href', 'xlink:href']) {
      const address = image.getAttribute(name);
      if (address === null || classifyNoteUrl(address) !== 'local') continue;
      image.setAttribute(name, pathToCondashFileUrl(resolvePath(notePath, address)));
    }
  }
}
