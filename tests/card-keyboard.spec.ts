import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/** The Projects pane without a mouse: from card to card, and into a project. */

async function seed(root: string, count: number): Promise<void> {
  const add = async (slug: string, title: string, header: string): Promise<void> => {
    const dir = join(root, 'projects', '2026-05', slug);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: ${slug.slice(0, 10)}\nkind: project\n${header}\n---\n\n# ${title}\n`,
      'utf8',
    );
  };
  await add('2026-05-31-parent', 'Parent', 'status: now');
  await add('2026-05-30-child', 'Child', 'status: now\nparent: 2026-05-31-parent');
  await add('2026-05-29-elsewhere', 'Elsewhere', 'status: done\nparent: 2026-05-31-parent');
  for (let index = 0; index < count; index++) {
    const day = String(28 - index).padStart(2, '0');
    await add(`2026-05-${day}-item`, `Item ${index}`, 'status: review');
  }
}

const boot = (count = 2) =>
  bootApp({
    prepare: (root) => seed(root, count),
    globalConfig: { layout: { projects: true, working: 'code', terminal: false } },
  });

const focusedTitle = (page: Page) =>
  page.evaluate(() =>
    document.activeElement?.matches('article.row')
      ? document.activeElement.querySelector('.title-text')!.textContent
      : document.activeElement?.className,
  );
const cardOf = (page: Page, title: string) => page.locator('article.row', { hasText: title });

test('Up and Down go through the cards drawn, across parents and sections', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const order = ['Parent', 'Child', 'Sample project', 'Item 0', 'Item 1'];
    await expect(page.locator('article.row .title-text')).toHaveText(order);
    await cardOf(page, 'Parent').focus();
    for (const title of [...order.slice(1), 'Item 1']) {
      await page.keyboard.press('ArrowDown');
      expect(await focusedTitle(page)).toBe(title);
    }
    for (const title of [...order.slice(0, -1).reverse(), 'Parent']) {
      await page.keyboard.press('ArrowUp');
      expect(await focusedTitle(page)).toBe(title);
    }

    // A closed count takes its cards out of the way.
    await page.locator('.child-count', { hasText: '1 in now' }).click();
    await cardOf(page, 'Parent').focus();
    await page.keyboard.press('ArrowDown');
    expect(await focusedTitle(page)).toBe('Sample project');

    // Tab still stops on everything, the buttons of the card and the counts included.
    await cardOf(page, 'Parent').focus();
    await page.keyboard.press('Tab');
    await expect(cardOf(page, 'Parent').locator('.star-toggle')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('.child-count').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cardOf(page, 'Child')).toBeVisible();
    await expect(page.locator('.project-preview')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('Enter opens the project and the focus stays on its card', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const title = page.locator('.project-preview:visible .project-title');
    await cardOf(page, 'Parent').focus();
    await page.keyboard.press('Enter');
    await expect(title).toHaveText('Parent');
    await expect(cardOf(page, 'Parent')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(title).toHaveText('Child');
    await expect(cardOf(page, 'Child')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a button inside a card keeps its own keys', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const star = cardOf(page, 'Parent').locator('.star-toggle');
    await star.focus();
    await page.keyboard.press('Enter');
    await expect(star).toHaveClass(/starred/);
    await page.keyboard.press('ArrowDown');
    await expect(star).toBeFocused();
    await expect(page.locator('.project-preview')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a card reached with an arrow is never under the header of its section', async () => {
  const booted = await boot(25);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1200, height: 600 });
    await expect(cardOf(page, 'Item 24')).toBeAttached();
    await cardOf(page, 'Item 24').focus();
    for (let presses = 0; presses < 24; presses++) {
      await page.keyboard.press('ArrowUp');
      const free = await page.evaluate(() => {
        const card = document.activeElement!;
        const header = card.closest('.group-block')!.querySelector('.group-header')!;
        return card.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
      });
      expect(free, `press ${presses}`).toBeGreaterThanOrEqual(0);
    }
    expect(await focusedTitle(page)).toBe('Item 0');
  } finally {
    await booted.cleanup();
  }
});
