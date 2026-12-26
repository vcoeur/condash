/**
 * A place in a note that a link can open. The address of a page does not reach
 * into a shadow root, but an element next to it can stand in for the place: a
 * `<slot>` shows it there.
 */
import {
  createHtmlElement,
  isElement,
  isHtmlElement,
  setChildren,
  type NoteElement,
} from '../source';

/** Elements that may start with a `<slot>` without another effect on the page. */
const HOLDERS = new Set(
  `h1 h2 h3 h4 h5 h6 p div section article aside header footer main nav figure figcaption
  blockquote li dt dd td th caption fieldset legend span strong em a label`.split(/\s+/),
);

/** Put the slot `name` at the start of `element`, or as near before it as HTML allows. */
export function addPlace(element: NoteElement, name: string): void {
  const slot = createHtmlElement('slot', { name }, []);
  if (isHolder(element)) {
    setChildren(element, [slot, ...element.childNodes]);
    return;
  }
  let next = element;
  while (isElement(next.parentNode) && !isHolder(next.parentNode)) next = next.parentNode;
  const { parentNode: parent } = next;
  if (!isElement(parent)) return;
  const children = parent.childNodes.flatMap((child) => (child === next ? [slot, child] : [child]));
  setChildren(parent, children);
}

/** What stands in for the place, outside of the shadow root. */
export function placeElement(name: string): string {
  return `<span id="${name}" slot="${name}"></span>`;
}

function isHolder(element: NoteElement): boolean {
  return isHtmlElement(element) && HOLDERS.has(element.tagName);
}
