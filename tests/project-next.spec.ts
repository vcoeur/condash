import { test, expect, type Locator } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/** The card's icon that says who or what moves the project next. */

const API = '2026-05-01-api';
const SCHEMA = '2026-05-02-schema';
const LONG = 'with a title much too long to fit on the one line that a card of this pane has';

async function writeItem(root: string, slug: string, status: string, next = ''): Promise<void> {
  const dir = join(root, 'projects', '2026-05', slug);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'README.md'),
    `---\ndate: ${slug.slice(0, 10)}\nkind: project\nstatus: ${status}\n${next}---\n\n# ${slug.slice(11)} ${LONG}\n`,
    'utf8',
  );
}

const blockedBy = (...slugs: string[]): string =>
  `next: blocked\nnext_blocked_by:\n${slugs.map((slug) => `  - ${slug}\n`).join('')}`;

const boot = () =>
  bootApp({
    globalConfig: {
      layout: { projects: true, working: 'code', terminal: false, projectsSplit: 0.4 },
    },
    prepare: async (root) => {
      await writeItem(root, API, 'done', 'next: user\nnext_reason: Left over\n');
      await writeItem(root, SCHEMA, 'review');
      await writeItem(root, '2026-05-03-plain', 'now');
      await writeItem(root, '2026-05-04-mine', 'now', 'next: user\nnext_reason: "Pick: A or B"\n');
      await writeItem(root, '2026-05-05-ready', 'now', 'next: agent\n');
      await writeItem(root, '2026-05-06-busy', 'now', 'next: working\n');
      await writeItem(root, '2026-05-07-stuck', 'now', blockedBy(API, SCHEMA));
      await writeItem(root, '2026-05-08-freed', 'now', blockedBy(API));
      await writeItem(root, '2026-05-09-newer', 'now', 'next: reviewer\n');
    },
  });

const box = async (locator: Locator) => (await locator.boundingBox())!;

test('each state has its icon, and a change of a blocking project shows at once', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const card = (name: string): Locator =>
      page.locator('article.row').filter({ hasText: `${name} with a title` });
    const api = `api ${LONG}`;
    const schema = `schema ${LONG}`;
    const expected: [string, string, string, string][] = [
      ['mine', 'user', 'Waiting for you', 'Waiting for you\nPick: A or B'],
      ['ready', 'agent', 'Ready for an agent', 'Ready for an agent'],
      ['busy', 'working', 'Agent working', 'Agent working'],
      ['stuck', 'blocked', 'Blocked', `Blocked by:\n• ${api} (done)\n• ${schema}`],
      [
        'freed',
        'lifted',
        'No longer blocked',
        `No longer blocked\nWas blocked by:\n• ${api} (done)`,
      ],
      ['newer', 'unknown', 'Unknown state: reviewer', 'Unknown state: reviewer'],
    ];
    const shapes = new Set<string>();
    const places = new Set<string>();
    const plainHeight = (await box(card('plain'))).height;
    for (const [name, state, label, tooltip] of expected) {
      const icon = card(name).getByRole('img', { name: label, exact: true });
      await expect(icon).toBeVisible({ timeout: 15_000 });
      await expect(icon).toHaveAttribute('data-next', state);
      await expect(icon).toHaveAttribute('title', tooltip);
      shapes.add(await icon.innerHTML());
      const { x, width, height } = await box(icon);
      places.add(JSON.stringify({ x, width, height }));
      expect((await box(card(name))).height, state).toBe(plainHeight);
    }
    expect(shapes.size).toBe(expected.length);
    expect(places.size, [...places].join(' ')).toBe(1);

    await expect(card('plain')).toBeVisible();
    await expect(card('plain').locator('.next-icon')).toHaveCount(0);
    await page.locator('.group-block[data-status="done"] .group-header').click();
    await expect(card('api')).toBeVisible();
    await expect(card('api').locator('.next-icon')).toHaveCount(0);

    await writeItem(booted.conceptionDir, SCHEMA, 'done');
    await expect(card('stuck').locator('.next-icon')).toHaveAttribute('data-next', 'lifted', {
      timeout: 10_000,
    });
    await writeItem(booted.conceptionDir, SCHEMA, 'now');
    await expect(card('stuck').locator('.next-icon')).toHaveAttribute('data-next', 'blocked', {
      timeout: 10_000,
    });
  } finally {
    await booted.cleanup();
  }
});

test('the icon keeps its place on the title line of the narrowest pane', async ({}, testInfo) => {
  const booted = await boot();
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1000, height: 900 });
    const card = page.locator('article.row').filter({ hasText: 'mine with a title' });
    const icon = card.locator('.next-icon');
    const star = card.locator('.star-toggle');
    await expect(icon).toBeVisible({ timeout: 15_000 });
    expect((await box(page.locator('.pane-projects'))).width).toBe(400);
    await page.mouse.move(900, 800);

    const plain = page.locator('article.row').filter({ hasText: 'plain with a title' });
    const atRest = await box(icon);
    const checkLine = async (beforeIcon: Locator, state: string): Promise<void> => {
      expect((await box(icon)).x, state).toBe(atRest.x);
      const [outer, before] = [await box(card), await box(beforeIcon)];
      expect(atRest.x + atRest.width, state).toBeLessThan(outer.x + outer.width);
      expect(before.x + before.width, state).toBeLessThan(atRest.x);
      expect(outer.height, state).toBe((await box(plain)).height);
      const line = card.locator('.title-line');
      expect(await line.evaluate((el) => el.scrollWidth - el.clientWidth), state).toBe(0);
    };
    await checkLine(card.locator('.title'), 'at rest');
    const starAtRest = await box(star);

    await card.hover();
    await checkLine(star, 'hover');
    expect(await box(star)).toEqual(starAtRest);
    await star.click();
    await expect(star).toHaveClass(/starred/);

    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.mouse.move(900, 800);
    await checkLine(star, 'starred, at rest');
    expect((await box(star)).x).toBe(starAtRest.x);
    const title = await box(card.locator('.title'));
    expect(title.x + title.width).toBeLessThan(starAtRest.x);
    await page
      .locator('.pane-projects')
      .screenshot({ path: testInfo.outputPath('next-icons.png') });
  } finally {
    await booted.cleanup();
  }
});
