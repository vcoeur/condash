import { test, expect, type Page } from '@playwright/test';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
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

test('a status key that takes the card out of sight leaves the focus in its list', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    // `done` is closed: the previous card when there is no next one, then the header.
    await cardOf(page, 'Item 1').focus();
    await page.keyboard.press('Control+5');
    await expect(cardOf(page, 'Item 1')).toHaveCount(0);
    expect(await focusedTitle(page)).toBe('Item 0');
    await page.keyboard.press('Control+5');
    await expect(cardOf(page, 'Item 0')).toHaveCount(0);
    const header = page.locator('.group-block[data-status="review"] .group-toggle');
    await expect(header).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a status key held down changes one project', async () => {
  const booted = await boot(4);
  try {
    const page = booted.window;
    const statusOnDisk = async (day: number) => {
      const slug = `2026-05-${day}-item`;
      const readme = join(booted.conceptionDir, 'projects', '2026-05', slug, 'README.md');
      return /^status: (.*)$/m.exec(await readFile(readme, 'utf8'))?.[1];
    };
    await cardOf(page, 'Item 0').focus();
    await page.keyboard.down('Control');
    await page.keyboard.down('5');
    await expect(cardOf(page, 'Item 0')).toHaveCount(0);
    expect(await focusedTitle(page)).toBe('Item 1');
    for (let repeats = 0; repeats < 5; repeats++) await page.keyboard.down('5');
    await page.keyboard.up('5');
    await page.keyboard.up('Control');
    expect(await focusedTitle(page)).toBe('Item 1');
    await expect.poll(() => statusOnDisk(28)).toBe('done');
    for (const day of [27, 26, 25]) expect(await statusOnDisk(day)).toBe('review');

    // The key goes no further, also for the status the card already has.
    await page.evaluate(() => {
      window.addEventListener('keydown', (event) => {
        if (event.key === '2') document.body.dataset.heard = 'yes';
      });
    });
    await page.keyboard.press('Control+2');
    await expect(page.locator('body')).not.toHaveAttribute('data-heard');
  } finally {
    await booted.cleanup();
  }
});

test('a child that goes to the closed group of its parent leaves the focus in its list', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const child = cardOf(page, 'Child');
    await page.locator('.child-count', { hasText: '1 in now' }).click();
    await expect(child).toHaveCount(0);
    await writeFile(
      join(booted.conceptionDir, 'projects', '2026-05', '2026-05-30-child', 'README.md'),
      `---\ndate: 2026-05-30\nkind: project\nstatus: review\nparent: 2026-05-31-parent\n---\n\n# Child\n`,
      'utf8',
    );
    await expect(child).toHaveCount(1, { timeout: 10_000 });
    await child.focus();
    await page.keyboard.press('Control+1');
    await expect(child).toHaveCount(0);
    expect(await focusedTitle(page)).toBe('Item 0');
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

/** How far the element that has the focus is below the header of its section. */
const clearOfHeader = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement!;
    const header = focused.closest('.group-block')!.querySelector('.group-header')!;
    if (header.contains(focused)) return 0;
    return focused.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
  });

test('a status key brings the card into view in its new section', async () => {
  const booted = await boot(25);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1200, height: 600 });
    await expect(cardOf(page, 'Item 24')).toBeAttached();
    await cardOf(page, 'Sample project').focus();
    await page.keyboard.press('Control+3');
    const later = page.locator('.group-block[data-status="later"] article.row');
    await expect(later).toBeFocused();
    await expect(later).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Control+1');
    await expect(cardOf(page, 'Sample project')).toBeFocused();
    await expect(cardOf(page, 'Sample project')).toBeInViewport({ ratio: 1 });
    expect(await clearOfHeader(page)).toBeGreaterThanOrEqual(0);
  } finally {
    await booted.cleanup();
  }
});

test('Shift+Tab never stops on something under the header of its section', async () => {
  const booted = await boot(25);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1200, height: 600 });
    await expect(cardOf(page, 'Item 24')).toBeAttached();
    await cardOf(page, 'Item 24').focus();
    const first = cardOf(page, 'Parent');
    for (let presses = 0; presses < 100; presses++) {
      await page.keyboard.press('Shift+Tab');
      expect(await clearOfHeader(page), `press ${presses}`).toBeGreaterThanOrEqual(0);
      if (await first.evaluate((card) => card === document.activeElement)) return;
    }
    throw new Error('Shift+Tab never reached the first card');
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
      expect(await clearOfHeader(page), `press ${presses}`).toBeGreaterThanOrEqual(0);
    }
    expect(await focusedTitle(page)).toBe('Item 0');
  } finally {
    await booted.cleanup();
  }
});

const scrollTop = (page: Page) =>
  page.locator('.projects-stack').evaluate((element) => element.scrollTop);

test('a status change that is refused gives the focus back to the card, without a scroll', async () => {
  const booted = await boot(25);
  const dir = join(booted.conceptionDir, 'projects', '2026-05', '2026-05-31-parent');
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1200, height: 600 });
    await expect(cardOf(page, 'Item 24')).toBeAttached();
    const parent = cardOf(page, 'Parent');
    // The README is replaced through a temporary file in its folder.
    await chmod(dir, 0o555);
    await parent.focus();
    await page.keyboard.press('Control+3');
    await expect(page.locator('.toast')).toContainText('Status change failed');
    await expect(parent).toHaveAttribute('data-status-card', 'now');
    await expect(parent).toBeFocused();
    // Where the key had brought the card, not back at the top.
    expect(await scrollTop(page)).toBeGreaterThan(600);
  } finally {
    await chmod(dir, 0o755);
    await booted.cleanup();
  }
});

test('a focused card whose status changes on disk keeps the focus, without a scroll', async () => {
  const booted = await boot(25);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1200, height: 600 });
    await expect(cardOf(page, 'Item 24')).toBeAttached();
    const write = (status: string) =>
      writeFile(
        join(booted.conceptionDir, 'projects', '2026-05', '2026-05-28-item', 'README.md'),
        `---\ndate: 2026-05-28\nkind: project\nstatus: ${status}\n---\n\n# Item 0\n`,
        'utf8',
      );
    const item = page.locator('article.row', { has: page.getByText('Item 0', { exact: true }) });
    await item.focus();
    const before = await scrollTop(page);
    await write('later');
    await expect(item).toHaveAttribute('data-status-card', 'later', { timeout: 10_000 });
    await expect(item).toBeFocused();
    expect(Math.abs((await scrollTop(page)) - before)).toBeLessThanOrEqual(80);

    // `done` is closed: `later` is empty now, so its header takes the focus.
    await write('done');
    await expect(item).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('.group-block[data-status="later"] .group-toggle')).toBeFocused();
    expect(Math.abs((await scrollTop(page)) - before)).toBeLessThanOrEqual(80);

    // A focus that is elsewhere stays there.
    const filter = page.locator('.projects-filter-input');
    await filter.focus();
    await write('later');
    await expect(item).toHaveCount(1, { timeout: 10_000 });
    await expect(filter).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});
