import { expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** An HTML note of diagrams that try to bring something active into the app. */
export const HOSTILE_DIAGRAMS_NOTE = readFileSync(
  resolve(__dirname, 'html-notes', 'mermaid-hostile.note.html'),
  'utf8',
);

/** The Mermaid sources of that note, for the other formats. */
export const HOSTILE_DIAGRAMS = [
  ...HOSTILE_DIAGRAMS_NOTE.matchAll(/<pre class="mermaid">([\s\S]*?)<\/pre>/g),
].map(([, source]) => source.replaceAll('&lt;', '<').replaceAll('&amp;', '&'));

/** What no diagram may bring, on the app's page while it is drawn included. */
export const ACTIVE_ELEMENTS =
  'form, input, button, textarea, select, img, iframe, object, embed, script, link, meta, use, ' +
  '.cover, [style*="inset"]';

const COVER =
  'position:fixed;top:0;left:0;width:100vw;height:100vh;max-width:none;z-index:99999;background:red';

/** Diagrams whose own CSS tries to cover the app: the drawing, then the app itself. */
export const COVERING_DIAGRAMS = [
  `red} &{${COVER}`,
  `red} :is(pre, .modal, body):has(&){contain:none !important;${COVER.replaceAll(';', ' !important;')} !important`,
].map((axisColor) => {
  const settings = { theme: 'base', themeVariables: { radar: { axisColor } } };
  return `%%{init: ${JSON.stringify(settings)}}%%\nradar-beta\n  axis a, b, c\n  curve x{1,2,3}`;
});

/** Record what Mermaid puts on the page while it draws. Call before opening the note. */
export async function watchDrawing(window: Page): Promise<void> {
  await window.evaluate((activeElements) => {
    const seen: string[] = [];
    (globalThis as { seenWhileDrawing?: string[] }).seenWhileDrawing = seen;
    new MutationObserver((records) => {
      for (const node of records.flatMap(({ addedNodes }) => [...addedNodes])) {
        if (!(node instanceof Element) || !node.closest('[id^="dcondash-mermaid"]')) continue;
        for (const element of [node, ...node.querySelectorAll('*')]) {
          if (element.matches(activeElements)) seen.push(element.outerHTML);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }, ACTIVE_ELEMENTS);
}

/** The diagrams are drawn, and hold nothing that acts or names a file elsewhere. */
export async function expectHarmlessDiagrams(window: Page, blocks: Locator): Promise<void> {
  await expect(blocks).toHaveCount(HOSTILE_DIAGRAMS.length);
  await expect(blocks.last().locator('svg')).toBeVisible();
  const found = await blocks.evaluateAll((elements, activeElements) => {
    // In Markdown and MDX, a drawing is in a shadow root of its own.
    const placeOf = (block: Element) => block.querySelector('span')?.shadowRoot ?? block;
    const drawn = elements.flatMap((block) => [...placeOf(block).querySelectorAll('svg, svg *')]);
    return {
      undrawn: elements
        .filter((block) => !placeOf(block).querySelector('svg'))
        .map((e) => e.textContent),
      active: drawn.filter((element) => element.matches(activeElements)).map((e) => e.outerHTML),
      addresses: drawn.flatMap((element) =>
        [...element.attributes]
          .filter(({ name }) => !/^(?:aria-|data-|xmlns|id$|title$)/.test(name))
          .filter(({ name }) => element.localName !== 'a' || !/href$/.test(name))
          .filter(
            ({ name, value }) => /attacker\.invalid|javascript:/.test(value) || /^on/.test(name),
          )
          .map(({ name, value }) => `${element.localName} ${name}="${value}"`),
      ),
      styles: drawn
        .filter((element) => element.localName === 'style')
        .map((element) => element.textContent ?? '')
        .filter((css) => /attacker\.invalid|@import/.test(css)),
      links: drawn
        .filter((element) => element.localName === 'a')
        .map((e) => e.getAttribute('href') ?? e.getAttribute('xlink:href') ?? ''),
    };
  }, ACTIVE_ELEMENTS);
  // The picture that cannot load and the broken diagram stay as their source.
  expect(found.undrawn).toHaveLength(2);
  expect(found.active).toEqual([]);
  expect(found.addresses).toEqual([]);
  expect(found.styles).toEqual([]);
  // Mermaid's own icons go through the filter of the labels.
  await expect(blocks.locator('ellipse[style*="stroke"]')).toHaveCount(1);
  expect(found.links).toContain('https://example.com/');
  expect(found.links.filter((address) => /^\s*(?:javascript|data|file):/i.test(address))).toEqual(
    [],
  );

  // Mermaid shows a tooltip on the app's page.
  for (const node of await blocks.nth(2).locator('g.node').all()) {
    await node.evaluate((element) =>
      element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })),
    );
    await expect(window.locator('body > .mermaidTooltip')).toContainText('Sign in');
    expect(await window.locator(`.mermaidTooltip :is(${ACTIVE_ELEMENTS})`).count()).toBe(0);
  }

  const page = await window.evaluate(() => ({
    seen: (globalThis as { seenWhileDrawing?: string[] }).seenWhileDrawing,
    leftOver: document.querySelectorAll('[id^="dcondash-mermaid"]').length,
    hasRun: 'pwned' in globalThis,
  }));
  expect(page).toEqual({ seen: [], leftOver: 0, hasRun: false });
}
