import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu } from './fixtures/electron-app';
import {
  COVERING_DIAGRAMS,
  expectHarmlessDiagrams,
  HOSTILE_DIAGRAMS,
  watchDrawing,
} from './fixtures/mermaid-hostile';

/** A Mermaid diagram of a Markdown or MDX note can do nothing to the app. HTML
 *  notes are covered in `html-note-isolation.spec.ts`. */

const asFences = (diagrams: readonly string[]): string =>
  diagrams.map((source) => `\`\`\`mermaid\n${source}\n\`\`\`\n`).join('\n');
const LINKS = 'flowchart LR\n  A[web] --> B[two]\n  click A href "https://example.com/" "Open"';

for (const { name, head } of [
  { name: 'diagrams.md', head: '# Diagrams' },
  { name: 'diagrams.mdx', head: '---\ntitle: Diagrams\n---' },
]) {
  test(`hostile diagrams in ${name} are drawn harmless`, async () => {
    const booted = await bootApp({
      prepare: async (conceptionDir) => {
        await mkdir(join(conceptionDir, 'resources'), { recursive: true });
        await writeFile(
          join(conceptionDir, 'resources', name),
          `${head}\n\n${asFences(HOSTILE_DIAGRAMS)}`,
        );
      },
    });
    const { app, window } = booted;
    try {
      await watchDrawing(window);
      await sendMenu(app, 'show-resources');
      await window
        .locator('.resources-card', { hasText: name })
        .locator('.resources-card-body')
        .click();
      await expectHarmlessDiagrams(window, window.locator('.modal pre.mermaid'));
    } finally {
      await booted.cleanup();
    }
  });

  test(`diagrams in ${name} cannot cover the app, and their links stay in it`, async () => {
    const booted = await bootApp({
      prepare: async (conceptionDir) => {
        await mkdir(join(conceptionDir, 'resources'), { recursive: true });
        const diagrams = asFences([...COVERING_DIAGRAMS, LINKS]);
        await writeFile(join(conceptionDir, 'resources', name), `${head}\n\n${diagrams}`);
      },
    });
    const { app, window } = booted;
    try {
      await sendMenu(app, 'show-resources');
      await window.locator('.resources-card-body').click();
      const modal = window.locator('.modal');
      const blocks = modal.locator('pre.mermaid');
      await expect(blocks).toHaveCount(COVERING_DIAGRAMS.length + 1);
      await expect(blocks.last().locator('svg')).toBeVisible();

      // The CSS did get in, and moves the drawing.
      await expect(blocks.first().locator('svg')).toHaveCSS('position', 'fixed');
      await expect(blocks.nth(1)).not.toHaveCSS('position', 'fixed');
      await expect(modal).not.toHaveCSS('position', 'fixed');
      await expect(window.locator('body')).not.toHaveCSS('position', 'fixed');
      const isDrawingAt = () =>
        blocks.evaluateAll((elements) => {
          const points = [
            [5, 5],
            [innerWidth - 5, 5],
            [5, innerHeight - 5],
            [innerWidth - 5, innerHeight - 5],
          ];
          return points.map(([x, y]) => {
            const element = document.elementFromPoint(x, y);
            return elements.some((block) => block.contains(element));
          });
        });
      expect(await isDrawingAt()).toEqual([false, false, false, false]);
      // Without the containment around it, the same diagram does cover the app.
      const setContain = (value: string) =>
        blocks.first().evaluate((block, contain) => {
          let element: HTMLElement | null = block as HTMLElement;
          for (; element; element = element.parentElement) element.style.contain = contain;
        }, value);
      await setContain('none');
      expect(await isDrawingAt()).toContain(true);
      await setContain('');

      await app.evaluate(({ shell }) => {
        shell.openExternal = async (url: string) => {
          (globalThis as { openedUrl?: string }).openedUrl = url;
        };
      });
      await blocks.last().locator('a').first().click();
      await expect
        .poll(() => app.evaluate(() => (globalThis as { openedUrl?: string }).openedUrl))
        .toBe('https://example.com/');
      await expect(modal).toBeVisible();
    } finally {
      await booted.cleanup();
    }
  });
}
