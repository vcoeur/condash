import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/** The open project fits the right side at any terminal height and any width. */

const TITLE =
  'Consolidate the divergent settings loaders into one module that every pane reads, and remove the three that no longer have a caller';

const LONG_WORD = 'src/renderer/project-preview-parts/'.repeat(4);

async function prepareProject(conceptionDir: string): Promise<void> {
  const dir = join(conceptionDir, 'projects', '2026-09', '2026-09-12-crowded');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'README.md'),
    `---
date: 2026-09-12
kind: project
status: now
branch: consolidate-the-divergent-settings-loaders-again
apps:
  - condash
  - conception
  - agentsconf
---

# ${TITLE}

## Goal

A project taller than its view.

## Steps

${Array.from({ length: 12 }, (_, index) => `- [ ] Step ${index + 1}`).join('\n')}
- [ ] ${LONG_WORD}

## Background

${LONG_WORD}

- \`${LONG_WORD}\`

## Deliverables

- [${LONG_WORD}](outputs/report.pdf) — the report

## Timeline

- 2026-09-12 — ${LONG_WORD}
${Array.from({ length: 16 }, (_, index) => `- 2026-09-12 — Entry ${index + 1}.`).join('\n')}
`,
    'utf8',
  );
}

const heightOf = (page: Page, selector: string): Promise<number> =>
  page.locator(selector).evaluate((element) => element.getBoundingClientRect().height);

test('the open project follows the terminal height and stays scrollable', async () => {
  const booted = await bootApp({
    globalConfig: { layout: { terminal: true } },
    prepare: prepareProject,
  });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('.row .title-text', { hasText: TITLE }).click();
    await expect(page.locator('.project-preview')).toBeVisible();
    const before = await heightOf(page, '.project-preview');

    const handle = (await page.locator('.terminal-pane-resize').boundingBox())!;
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 120, { steps: 6 });
    await page.mouse.up();

    await expect.poll(() => heightOf(page, '.project-preview')).toBeCloseTo(before - 120, 0);
    expect(
      await page
        .locator('.preview-content')
        .evaluate((element) => element.scrollHeight > element.clientHeight),
    ).toBe(true);
  } finally {
    await booted.cleanup();
  }
});

test('a long title wraps whole, and the header keeps its buttons inside the view', async () => {
  const booted = await bootApp({ prepare: prepareProject });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('.row .title-text', { hasText: TITLE }).click();
    const title = page.locator('.project-title');
    await expect(title).toHaveText(TITLE);

    for (const width of [1000, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
      const header = await page.locator('.project-preview').evaluate((view) => {
        const titleElement = view.querySelector<HTMLElement>('.project-title')!;
        const scroller = view.querySelector<HTMLElement>('.preview-content')!;
        const right = view.getBoundingClientRect().right;
        return {
          titleCut:
            titleElement.scrollWidth > titleElement.clientWidth ||
            titleElement.scrollHeight > titleElement.clientHeight + 1,
          titleWidth: titleElement.clientWidth,
          sideways: scroller.scrollWidth - scroller.clientWidth,
          overhang: Math.max(
            ...Array.from(
              view.querySelectorAll('.project-header button'),
              (button) => button.getBoundingClientRect().right - right,
            ),
          ),
        };
      });
      expect(header.titleCut).toBe(false);
      expect(header.titleWidth).toBeGreaterThan(150);
      expect(header.sideways).toBe(0);
      expect(header.overhang).toBeLessThan(0);
    }

    // The narrowest the right side can be: everything still fits across.
    await page.locator('.right-side').evaluate((element) => {
      element.style.width = '200px';
    });
    await expect
      .poll(() => page.locator('.project-preview').evaluate((view) => view.clientWidth))
      .toBeLessThanOrEqual(200);
    await expect(page.locator('.readme-content code')).toBeAttached();
    const tooWide = await page.locator('.preview-content').evaluate((scroller) => {
      const right = scroller.getBoundingClientRect().left + scroller.clientWidth;
      const texts = '.step-text, .widget-activity-entry, .deliverable-label, .readme-content *';
      return {
        by: scroller.scrollWidth - scroller.clientWidth,
        texts: Array.from(scroller.querySelectorAll(texts))
          .filter((element) => element.getBoundingClientRect().right > right + 0.5)
          .map((element) => element.className || element.tagName),
      };
    });
    expect(tooWide).toEqual({ by: 0, texts: [] });
    const sideways = await page.locator('.project-preview').evaluate((view) => {
      const right = view.getBoundingClientRect().right;
      return Array.from(view.querySelectorAll('.project-top *'))
        .filter((element) => element.getBoundingClientRect().right > right + 0.5)
        .map((element) => element.className);
    });
    expect(sideways).toEqual([]);
  } finally {
    await booted.cleanup();
  }
});
