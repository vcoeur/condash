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
  NOTE_CODE_LANGUAGE_PREFIX,
  NOTE_GLOBAL_ATTRIBUTES,
  NOTE_HTML_ATTRIBUTES,
  NOTE_HTML_ELEMENTS,
  NOTE_SVG_ATTRIBUTES,
  NOTE_SVG_ELEMENTS,
  NOTE_SVG_STYLE_ATTRIBUTES,
  type NoteNamespace,
} from '@shared/html-note/vocabulary';
import { isSafeCss, removeCostlyCopies } from '../clean-diagram';
import { DIAGRAM_NOT_DRAWN, pathToCondashFileUrl } from '../markdown';
import { resolvePath } from '../md-link-router';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const IMAGE_ADDRESSES = ['src', 'href', 'xlink:href'];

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
 * @param isOutside the note is outside the conception: name each image that it does not
 *   hold itself, and leave each Mermaid diagram as its source, so that no image file loads
 * @returns the `<html>` element, still outside the app's document
 */
export function cleanNote(source: string, notePath: string, isOutside = false): HTMLElement {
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
  if (isOutside) {
    nameImageFiles(html);
    keepDiagramsAsSource(html);
  } else loadLocalImages(html, notePath);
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
    for (const name of IMAGE_ADDRESSES) {
      const address = image.getAttribute(name);
      if (address === null || classifyNoteUrl(address) !== 'local') continue;
      image.setAttribute(name, pathToCondashFileUrl(resolvePath(notePath, address)));
    }
  }
}

/** Put a text in place of each image that the note does not hold itself. */
function nameImageFiles(html: HTMLElement): void {
  for (const image of html.querySelectorAll('img, image')) {
    const addresses = IMAGE_ADDRESSES.flatMap((name) => image.getAttribute(name) ?? []);
    const isEmbedded = addresses.every((address) => classifyNoteUrl(address) === 'image-data');
    if (addresses.length > 0 && isEmbedded) continue;
    image.replaceWith(image.localName === 'img' ? nameOfImage(image) : placeOfDrawnImage(image));
  }
}

/** Mermaid loads the images of a diagram while it draws: make plain code of each block. */
function keepDiagramsAsSource(html: HTMLElement): void {
  for (const block of html.querySelectorAll('pre.mermaid')) {
    block.className = `${NOTE_CODE_LANGUAGE_PREFIX}mermaid`;
    // The block may hold a finished drawing, which is shown.
    if (block.querySelector('svg')) continue;
    const mention = block.ownerDocument.createElement('em');
    mention.textContent = DIAGRAM_NOT_DRAWN;
    block.after(mention);
  }
}

function nameOfImage(image: Element): Element {
  const name = image.ownerDocument.createElement('em');
  name.textContent = `[image not shown: ${image.getAttribute('alt') ?? ''}]`;
  return name;
}

/** An image of a drawing has no `alt`, and only SVG text can stand in for it. */
function placeOfDrawnImage(image: Element): Element {
  const text = image.ownerDocument.createElementNS(SVG_NAMESPACE, 'text');
  for (const name of ['x', 'y', 'transform']) {
    const value = image.getAttribute(name);
    if (value !== null) text.setAttribute(name, value);
  }
  text.setAttribute('dominant-baseline', 'hanging');
  text.setAttribute('fill', 'currentColor');
  text.textContent = '[image not shown]';
  return text;
}
