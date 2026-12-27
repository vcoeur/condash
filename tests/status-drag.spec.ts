import { test, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

const samplePath = (conceptionDir: string) =>
  join(conceptionDir, 'projects', '2026-04', '2026-04-26-sample', 'README.md');

test('status drag rewrites the README on disk', async () => {
  const booted = await bootApp();
  try {
    // The renderer's setStatus + watcher round-trip is what we care about
    // here; exercise the IPC path directly without the pointer gesture.
    const path = samplePath(booted.conceptionDir);
    await booted.window.evaluate(({ p }) => window.condash.setStatus(p, 'done'), { p: path });
    const onDisk = await readFile(path, 'utf8');
    expect(onDisk).toContain('**Status**: done');
  } finally {
    await booted.cleanup();
  }
});

test('pointer-drag a card onto another lane changes its status', async () => {
  const booted = await bootApp();
  try {
    const { window } = booted;
    const card = window.locator('article.row').first();
    await expect(card).toHaveAttribute('data-status-card', 'now');

    // Drive a real pointer gesture (down → past the drag threshold → over the
    // target lane → up). HTML5 drag-and-drop is broken under Wayland Ozone, so
    // the drag is built on pointer events — this test exercises that path.
    const box = await card.boundingBox();
    if (!box) throw new Error('card has no bounding box');
    const startX = box.x + box.width / 2;
    const startY = box.y + 16;
    await window.mouse.move(startX, startY);
    await window.mouse.down();
    // Cross the 4px threshold so the drag begins and empty lanes inflate.
    await window.mouse.move(startX, startY + 14, { steps: 3 });

    // The ghost is a body-appended clone of the card. It must follow the
    // pointer: the clone inherits `.row`'s transitions, and an un-cancelled
    // transform transition eased the ghost after the cursor instead of
    // tracking it (the ghost cancels them in beginDrag).
    const ghost = window.locator('body > article.row[aria-hidden="true"]');
    await expect(ghost).toHaveCount(1);
    const firstGhostBox = await ghost.boundingBox();
    if (!firstGhostBox) throw new Error('ghost has no bounding box');
    expect(firstGhostBox.y).toBeGreaterThan(0);
    await expect
      .poll(async () => await ghost.evaluate((el) => getComputedStyle(el).opacity))
      .toBe('0.55');

    const lane = window.locator('.group-block[data-status="review"]');
    const laneBox = await lane.boundingBox();
    if (!laneBox) throw new Error('review lane has no bounding box');
    const dropX = laneBox.x + laneBox.width / 2;
    const dropY = laneBox.y + laneBox.height / 2;
    await window.mouse.move(dropX, dropY, { steps: 8 });

    // The hovered lane draws the accent rule under its header the moment the
    // pointer is over it, and the rule is gone when the drag ends.
    const indicator = lane.locator('.drop-indicator');
    await expect(indicator).toBeVisible();
    await expect
      .poll(async () => await indicator.evaluate((el) => getComputedStyle(el).backgroundColor))
      .not.toBe('rgba(0, 0, 0, 0)');

    // Ghost travel matches pointer travel — the transform tracks the cursor.
    const movedGhostBox = await ghost.boundingBox();
    if (!movedGhostBox) throw new Error('moved ghost has no bounding box');
    expect(Math.abs(movedGhostBox.x - firstGhostBox.x - (dropX - startX))).toBeLessThan(2);
    expect(Math.abs(movedGhostBox.y - firstGhostBox.y - (dropY - (startY + 14)))).toBeLessThan(2);

    await window.mouse.up();
    await expect(ghost).toHaveCount(0);
    // The drop affordance clears with the gesture.
    await expect(indicator).toHaveCount(0);

    // Optimistic UI moves the card immediately; the README rewrite is the
    // durable proof the drop committed.
    await expect(card).toHaveAttribute('data-status-card', 'review');
    await expect
      .poll(async () => await readFile(samplePath(booted.conceptionDir), 'utf8'))
      .toContain('**Status**: review');
  } finally {
    await booted.cleanup();
  }
});

test('a folded section under the pointer is tinted', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const dir = join(conceptionDir, 'projects', '2026-04', '2026-04-20-parked');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'README.md'),
        '---\ndate: 2026-04-20\nkind: project\nstatus: backlog\n---\n\n# Parked\n',
        'utf8',
      );
    },
  });
  try {
    const { window } = booted;
    const lane = window.locator('.group-block[data-status="backlog"]');
    await expect(lane).toHaveClass(/collapsed/);
    const header = lane.locator('> .group-header');
    const background = () => header.evaluate((el) => getComputedStyle(el).backgroundColor);
    const atRest = await background();

    const box = (await window.locator('article.row').first().boundingBox())!;
    await window.mouse.move(box.x + 200, box.y + 16);
    await window.mouse.down();
    await window.mouse.move(box.x + 200, box.y + 30, { steps: 3 });
    const target = (await header.boundingBox())!;
    await window.mouse.move(target.x + 200, target.y + target.height / 2, { steps: 8 });
    // The header covers the whole folded section, so the tint has to be its own.
    await expect(lane).toHaveClass(/drag-over/);
    await expect.poll(background).not.toBe(atRest);
    await window.mouse.up();
    await expect.poll(background).toBe(atRest);
  } finally {
    await booted.cleanup();
  }
});

test('dropping in the indent beside a child changes the status, and gives no parent', async () => {
  const booted = await bootApp({
    globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
    prepare: async (conceptionDir) => {
      for (const [day, parent] of [
        ['20', ''],
        ['21', 'parent: 2026-04-20-later\n'],
      ]) {
        const dir = join(conceptionDir, 'projects', '2026-04', `2026-04-${day}-later`);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, 'README.md'),
          `---\ndate: 2026-04-${day}\nkind: project\nstatus: later\n${parent}---\n\n# Later ${day}\n`,
          'utf8',
        );
      }
    },
  });
  try {
    const { window } = booted;
    await window.setViewportSize({ width: 1600, height: 900 });
    const lane = window.locator('.group-block[data-status="later"]');
    const laterCards = lane.locator('.row');
    // The drop point below is the space the child leaves on its left.
    await expect
      .poll(async () => {
        const parent = await laterCards.nth(0).boundingBox();
        const child = await laterCards.nth(1).boundingBox();
        return parent && child ? Math.round(child.x - parent.x) : null;
      })
      .toBe(20);

    const card = window.locator('article.row', { hasText: 'Sample project' });
    const box = (await card.boundingBox())!;
    await window.mouse.move(box.x + 200, box.y + 16);
    await window.mouse.down();
    await window.mouse.move(box.x + 200, box.y + 30, { steps: 3 });
    const second = (await laterCards.nth(1).boundingBox())!;
    await window.mouse.move(second.x - 6, second.y + second.height / 2, { steps: 8 });

    // The rule spans the whole section, above its cards.
    const indicator = (await lane.locator('.drop-indicator').boundingBox())!;
    const first = (await laterCards.nth(0).boundingBox())!;
    expect(indicator.y + indicator.height).toBeLessThanOrEqual(first.y);
    expect(indicator.x).toBeLessThanOrEqual(first.x);
    expect(indicator.x + indicator.width).toBeGreaterThanOrEqual(second.x + second.width - 1);

    await window.mouse.up();
    await expect(card).toHaveAttribute('data-status-card', 'later');
    await expect
      .poll(async () => await readFile(samplePath(booted.conceptionDir), 'utf8'))
      .toContain('**Status**: later');
    expect(await readFile(samplePath(booted.conceptionDir), 'utf8')).not.toMatch(/parent/i);
  } finally {
    await booted.cleanup();
  }
});

for (const { status, focused } of [
  { status: 'done', focused: 'Item 1' },
  { status: 'review', focused: 'Item 0' },
]) {
  test(`a card dropped on ${status} after a scroll leaves the list where it is`, async () => {
    const booted = await bootApp({
      globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
      prepare: async (conceptionDir) => {
        const add = async (slug: string, title: string, itemStatus: string) => {
          const dir = join(conceptionDir, 'projects', '2026-05', slug);
          await mkdir(dir, { recursive: true });
          await writeFile(
            join(dir, 'README.md'),
            `---\ndate: ${slug.slice(0, 10)}\nkind: project\nstatus: ${itemStatus}\n---\n\n# ${title}\n`,
            'utf8',
          );
        };
        for (let index = 0; index < 20; index++) {
          const day = String(28 - index).padStart(2, '0');
          await add(`2026-05-${day}-item`, `Item ${index}`, 'now');
          await add(`2026-05-${day}-other`, `Other ${index}`, 'review');
        }
        await add('2026-05-01-finished', 'Finished', 'done');
      },
    });
    try {
      const { window } = booted;
      await window.setViewportSize({ width: 1200, height: 600 });
      await expect(window.locator('article.row')).toHaveCount(41);
      const stack = window.locator('.projects-stack');
      const scrollTop = () => stack.evaluate((element) => element.scrollTop);
      const lane = window.locator(`.group-block[data-status="${status}"]`);

      const box = (await window.locator('article.row', { hasText: 'Item 0' }).boundingBox())!;
      const x = box.x + 200;
      await window.mouse.move(x, box.y + 16);
      await window.mouse.down();
      await window.mouse.move(x, box.y + 60, { steps: 5 });
      // The wheel turns until the end of the section is in view.
      const hidden = async () => {
        const [list, target] = [await stack.boundingBox(), await lane.boundingBox()];
        return target!.y + target!.height - (list!.y + list!.height);
      };
      await expect
        .poll(async () => {
          const rest = await hidden();
          if (rest > 0) await window.mouse.wheel(0, Math.ceil(rest) + 20);
          return rest;
        })
        .toBeLessThanOrEqual(0);
      let settled = -1;
      await expect
        .poll(async () => {
          const previous = settled;
          settled = await scrollTop();
          return settled === previous;
        })
        .toBe(true);
      const end = (await lane.boundingBox())!;
      await window.mouse.move(x, end.y + end.height - 16, { steps: 5 });
      await expect(lane).toHaveClass(/drag-over/);
      const before = await scrollTop();
      expect(before).toBeGreaterThan(600);

      await window.mouse.up();
      await expect(lane.locator('.count')).toHaveText(status === 'done' ? '2' : '21');
      const { top, limit } = await stack.evaluate((element) => ({
        top: element.scrollTop,
        limit: element.scrollHeight - element.clientHeight,
      }));
      // The browser may take off the height of the card that left above.
      expect(Math.abs(top - Math.min(before, limit))).toBeLessThanOrEqual(box.height + 20);
      const title = window.getByText(focused, { exact: true });
      await expect(window.locator('article.row', { has: title })).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}
