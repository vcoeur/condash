import { createRenderEffect } from 'solid-js';
import { differenceOf } from '../text-difference';

/** The same element or text, whatever is in it. */
const isSameKind = (one: Node, other: Node): boolean =>
  one instanceof Text ? other instanceof Text : one.cloneNode().isEqualNode(other.cloneNode());

/**
 * Make the content of `live` that of `next`, touching only what changed. The rest keeps
 * its diagrams, the selection and the place being read.
 *
 * @param rendered What `live` was made of: a diagram or a search has changed it since.
 */
export function updateContent(live: Node, rendered: Node, next: Node): void {
  const liveNodes = [...live.childNodes];
  const oldNodes = [...rendered.childNodes];
  const newNodes = [...next.childNodes];
  // With another number of nodes on screen than rendered, none can be told apart.
  const most =
    liveNodes.length === oldNodes.length ? Math.min(oldNodes.length, newNodes.length) : 0;
  let start = 0;
  while (start < most && oldNodes[start].isEqualNode(newNodes[start])) start += 1;
  let end = 0;
  while (end < most - start && oldNodes.at(-1 - end)!.isEqualNode(newNodes.at(-1 - end)!)) end += 1;

  const removed = liveNodes.slice(start, liveNodes.length - end);
  const added = newNodes.slice(start, newNodes.length - end);
  const [liveNode, oldNode, newNode] = [removed[0], oldNodes[start], added[0]];
  const isOneChanged = most > 0 && removed.length === 1 && added.length === 1;
  if (isOneChanged && isSameKind(liveNode, oldNode) && isSameKind(oldNode, newNode)) {
    if (liveNode instanceof Text) {
      const { from, to, insert } = differenceOf(liveNode.data, (newNode as Text).data);
      liveNode.replaceData(from, to - from, insert);
    } else updateContent(liveNode, oldNode, newNode);
    return;
  }
  const following = liveNodes[liveNodes.length - end] ?? null;
  removed.forEach((node) => live.removeChild(node));
  added.forEach((node) => live.insertBefore(node.cloneNode(true), following));
}

/** A rendered document that stays in place when its text changes. */
export function RenderedHtml(props: { html: string; class: string }) {
  const article = (<article class={props.class} />) as HTMLElement;
  let rendered: Node = document.createDocumentFragment();
  createRenderEffect(() => {
    const template = document.createElement('template');
    template.innerHTML = props.html;
    updateContent(article, rendered, template.content);
    rendered = template.content;
  });
  return article;
}
