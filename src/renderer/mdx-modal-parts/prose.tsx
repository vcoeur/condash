import { createEffect, createResource, Show } from 'solid-js';
import { RenderedHtml } from '../note-modal-parts/rendered-html';
import { DIAGRAM_NOT_DRAWN, renderMarkdown, runMermaidIn } from '../markdown';
import { CodeBlock } from './code-blocks';
import { usePlanDoc } from './doc-context';
import type { MermaidData, RichTextData } from '@shared/plan-blocks/schemas';

/**
 * Prose + mermaid blocks. Prose renders through the same markdown-it engine
 * as `.md` notes (wikilinks, anchors, relative images, mermaid fences all
 * behave identically); link clicks bubble to the modal's shared router.
 */

export function RichTextBlock(props: { data: RichTextData; baseDir: string }) {
  const planDoc = usePlanDoc();
  const [html] = createResource(
    () => props.data.markdown,
    (markdown) =>
      renderMarkdown(markdown, {
        baseDir: props.baseDir,
        linksAddressesOnly: planDoc?.linksAddressesOnly,
        isOutside: planDoc?.isOutside,
      }),
  );
  const article = (
    <RenderedHtml class="md-rendered plan-prose" html={html() ?? ''} />
  ) as HTMLElement;
  // Prose can carry ```mermaid fences of its own — render them in place.
  createEffect(() => {
    void html();
    void runMermaidIn(article);
  });
  return article;
}

export function MermaidBlock(props: { data: MermaidData }) {
  if (usePlanDoc()?.isOutside) {
    return (
      <div class="plan-block">
        <CodeBlock data={{ code: props.data.source, caption: props.data.caption }} />
        <p class="plan-caption">{DIAGRAM_NOT_DRAWN}</p>
      </div>
    );
  }
  let bodyRef: HTMLDivElement | undefined;
  createEffect(() => {
    void props.data.source;
    if (bodyRef) void runMermaidIn(bodyRef);
  });
  return (
    <figure class="plan-block plan-mermaid" ref={bodyRef}>
      {/* A new element for another source: the drawing took the place of the text. */}
      <Show keyed when={props.data.source}>
        {(source) => <pre class="mermaid">{source}</pre>}
      </Show>
      <Show when={props.data.caption}>
        <figcaption class="plan-caption">{props.data.caption}</figcaption>
      </Show>
    </figure>
  );
}
