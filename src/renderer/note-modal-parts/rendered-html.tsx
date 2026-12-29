import { createRenderEffect } from 'solid-js';
import { changedSpans, textChanges } from '../text-difference';

/** The same element or text, whatever is in it. */
const isSameKind = (one: Node, other: Node): boolean =>
  one instanceof Text ? other instanceof Text : one.cloneNode().isEqualNode(other.cloneNode());

/** Nothing changed the element since it was drawn, except the reader who opened or closed it. */
const isAsDrawn = (live: Node, drawn: Node): boolean => {
  if (!(live instanceof HTMLDetailsElement && drawn instanceof HTMLDetailsElement)) {
    return isSameKind(live, drawn);
  }
  const copy = live.cloneNode() as HTMLDetailsElement;
  copy.open = drawn.open;
  return copy.isEqualNode(drawn.cloneNode());
};

/** Equal for two nodes that are drawn the same. */
const sourceOf = (node: Node): string =>
  node instanceof Element ? node.outerHTML : `${node.nodeName} ${node.nodeValue}`;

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
  if (liveNodes.length !== oldNodes.length) {
    // None can be told apart.
    (live as Element).replaceChildren(...newNodes.map((node) => node.cloneNode(true)));
    return;
  }
  for (const span of changedSpans(oldNodes.map(sourceOf), newNodes.map(sourceOf))) {
    const removed = liveNodes.slice(span.from, span.to);
    const added = newNodes.slice(span.nextFrom, span.nextTo);
    const [liveNode, oldNode, newNode] = [removed[0], oldNodes[span.from], added[0]];
    const isOneChanged = removed.length === 1 && added.length === 1;
    if (isOneChanged && isAsDrawn(liveNode, oldNode) && isSameKind(oldNode, newNode)) {
      if (liveNode instanceof Text) updateText(liveNode, (newNode as Text).data);
      else updateContent(liveNode, oldNode, newNode);
      continue;
    }
    const following = liveNodes[span.to] ?? null;
    removed.forEach((node) => live.removeChild(node));
    added.forEach((node) => live.insertBefore(node.cloneNode(true), following));
  }
}

/** Each change copies the whole text: with more, 2 MB would take seconds. */
const MOST_TEXT_CHANGES = 100;

function updateText(live: Text, next: string): void {
  const changes = textChanges(live.data, next);
  if (changes.length > MOST_TEXT_CHANGES) {
    const start = changes[0].from;
    const end = live.length - changes.at(-1)!.to;
    live.replaceData(start, live.length - end - start, next.slice(start, next.length - end));
    return;
  }
  // From the end, so that the places before stay right.
  for (const { from, to, insert } of changes.reverse()) live.replaceData(from, to - from, insert);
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
