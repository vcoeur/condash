import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/** The open project gives its room to the text: a short header, and full width. */

const LONG_TEXT = 'every pane reads the same settings '.repeat(20).trim();
const LONG_REASON = 'Choose which of the two loaders stays, '.repeat(12).trim();
const NARROW = 400;

const readmeOf = (root: string, name: string): string =>
  join(root, 'projects', '2026-09', `2026-09-12-${name}`, 'README.md');

interface Item {
  status?: string;
  /** Header lines beyond the usual ones. */
  extra?: string;
  steps?: number;
}

async function writeItem(root: string, name: string, item: Item = {}): Promise<void> {
  const { status = 'now', extra = '', steps = 4 } = item;
  await mkdir(join(readmeOf(root, name), '..'), { recursive: true });
  await writeFile(
    readmeOf(root, name),
    `---
date: 2026-09-12
kind: project
status: ${status}
branch: one-loader
apps:
  - condash
${extra}---

# The ${name}

## Goal

${LONG_TEXT}

## Steps

- [x] ${LONG_TEXT}
${Array.from({ length: steps - 1 }, (_, index) => `- [ ] Step ${index + 2}`).join('\n')}

## Background

${LONG_TEXT}

## Timeline

- 2026-09-12 — ${LONG_TEXT}
`,
    'utf8',
  );
}

async function boot() {
  const booted = await bootApp({
    prepare: async (root) => {
      await writeItem(root, 'plain');
      await writeItem(root, 'waiting', {
        extra: `next: user\nnext_reason: "${LONG_REASON}"\n`,
        steps: 30,
      });
      await writeItem(root, 'blocked', {
        extra: 'next: blocked\nnext_blocked_by:\n  - 2026-09-12-plain\n',
      });
      await writeItem(root, 'review', { status: 'review', extra: 'parent: 2026-09-12-plain\n' });
    },
  });
  const page = booted.window;
  await page.setViewportSize({ width: 1500, height: 900 });
  return { ...booted, page };
}

async function open(page: Page, name: string): Promise<void> {
  await page.locator('article.row', { hasText: `The ${name}` }).click();
  await expect(page.locator('.project-title:visible')).toHaveText(`The ${name}`);
}

const setRightSide = async (page: Page, width: number): Promise<void> => {
  await page.locator('.right-side').evaluate((element, value) => {
    element.style.flex = 'none';
    element.style.width = `${value}px`;
  }, width);
  await expect
    .poll(() => page.locator('.project-preview:visible').evaluate((view) => view.clientWidth))
    .toBeLessThanOrEqual(width);
};

/** The boxes of the parts of the header, and what sticks out of it. */
const headerOf = (page: Page) =>
  page.locator('.project-top:visible').evaluate((top) => {
    const boxOf = (selector: string) => {
      const box = top.querySelector(selector)?.getBoundingClientRect();
      return box && { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
    };
    const own = top.getBoundingClientRect();
    return {
      height: own.height,
      bottom: own.bottom,
      left: own.left,
      right: own.right,
      day: boxOf('.project-fact:last-of-type')!,
      next: boxOf('.project-next-button'),
      beam: boxOf('.project-beam'),
      border: getComputedStyle(top).borderBottomWidth,
      outside: Array.from(top.querySelectorAll('*'))
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.right > own.right + 0.5 || box.bottom > own.bottom + 0.5;
        })
        .map((element) => element.className),
    };
  });

test('the text of every section goes to the end of a wide pane', async () => {
  const { page, cleanup } = await boot();
  try {
    await page.setViewportSize({ width: 1920, height: 900 });
    await open(page, 'plain');
    await expect(page.locator('.readme-content p')).toBeAttached();
    const widths = await page.locator('.preview-content').evaluate((content) => {
      const style = getComputedStyle(content);
      const room =
        content.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const longestLine = (selector: string): number => {
        const range = document.createRange();
        range.selectNodeContents(content.querySelector(selector)!);
        const box = range.getBoundingClientRect();
        return box.width / room;
      };
      return {
        goal: longestLine('[data-section="goal"] > p'),
        step: longestLine('.step-text'),
        activity: longestLine('.widget-activity-entry'),
        readme: longestLine('.readme-content p'),
      };
    });
    for (const [section, share] of Object.entries(widths)) {
      expect(share, section).toBeGreaterThan(0.9);
      expect(share, section).toBeLessThanOrEqual(1);
    }
  } finally {
    await cleanup();
  }
});

test('the header is short: Waits for is on the row of the facts, the steps are its edge', async () => {
  const { page, conceptionDir, cleanup } = await boot();
  try {
    await open(page, 'plain');
    const unset = await headerOf(page);
    expect(unset.height).toBeLessThanOrEqual(105);
    expect(unset.next!.top).toBeLessThan(unset.day.bottom);
    expect(unset.next!.bottom).toBeGreaterThan(unset.day.top);
    expect(unset.next!.left).toBeGreaterThan(unset.day.right);
    expect(unset.beam).toMatchObject({
      bottom: unset.bottom,
      left: unset.left,
      right: unset.right,
    });
    expect(unset.border).toBe('0px');
    await expect(page.getByRole('img', { name: '1 of 4 steps done' })).toBeVisible();

    // The state comes while its button has the focus: same row, same button.
    const button = page.locator('.project-next-button:visible');
    await button.focus();
    await writeItem(conceptionDir, 'plain', { extra: 'next: user\nnext_reason: A or B\n' });
    await expect(button).toHaveText('Waiting for you — A or B', { timeout: 10_000 });
    await expect(button).toBeFocused();
    const set = await headerOf(page);
    expect(set.height).toBe(unset.height);
    expect(set.next!.left).toBe(unset.next!.left);

    // Its short text needs no row of its own in a narrow pane either.
    await writeItem(conceptionDir, 'plain');
    await expect(button).toHaveText('Waits for…', { timeout: 10_000 });
    await setRightSide(page, 620);
    const narrow = await headerOf(page);
    expect(narrow.next!.top).toBeLessThan(narrow.day.bottom);
    expect(narrow.next!.left).toBeGreaterThan(narrow.day.right);
  } finally {
    await cleanup();
  }
});

test('a long reason starts beside the facts and shows whole, at any width', async () => {
  const { page, conceptionDir, cleanup } = await boot();
  try {
    // Room beside the facts also when their date shows its year, as it does from 2027 on.
    await page.setViewportSize({ width: 1600, height: 900 });
    await open(page, 'waiting');
    await expect(page.locator('.project-next-button')).toContainText(LONG_REASON);
    const wide = await headerOf(page);
    expect(wide.next!.top).toBeLessThan(wide.day.bottom);
    expect(wide.next!.left).toBeGreaterThan(wide.day.right);
    expect(wide.outside).toEqual([]);
    // The padding of the button is beyond the text: only its hover shows it.
    expect(wide.right - wide.next!.right).toBeCloseTo(4, 0);
    // Too many steps for segments: one bar, still the edge.
    await expect(page.locator('.project-beam-plain')).toBeVisible();
    expect(wide.beam!.bottom).toBe(wide.bottom);

    // Squeezed beside the facts, it would need many more lines than below them.
    for (const width of [500, 560, 620, 700, 800]) {
      await setRightSide(page, width);
      const { height, outside } = await headerOf(page);
      const next = page.locator('.project-next:visible');
      await next.evaluate((element) => (element.style.flexBasis = '100%'));
      const onItsOwnRow = (await headerOf(page)).height;
      await next.evaluate((element) => (element.style.flexBasis = ''));
      expect(height, `${width}px`).toBeLessThanOrEqual(onItsOwnRow + 20);
      expect(outside, `${width}px`).toEqual([]);
    }

    await setRightSide(page, NARROW);
    const narrow = await headerOf(page);
    expect(narrow.outside).toEqual([]);
    expect(narrow.next!.top).toBeGreaterThanOrEqual(narrow.day.bottom - 2);
    // The outline of the focus stays inside: around, it cuts the letters above.
    await page.locator('.project-next-button').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(page.locator('.project-next-button')).toBeFocused();
    await expect(page.locator('.project-next-button')).toHaveCSS('outline-offset', '-2px');
    expect(narrow.beam!.bottom).toBe(narrow.bottom);
    const reasonCut = await page
      .locator('.project-next-button')
      .evaluate((element) => element.scrollHeight > element.clientHeight);
    expect(reasonCut).toBe(false);

    const longWord = 'w'.repeat(300);
    await writeItem(conceptionDir, 'waiting', { extra: `next: user\nnext_reason: ${longWord}\n` });
    await expect(page.locator('.project-next-button')).toContainText(longWord, { timeout: 10_000 });
    for (const width of [NARROW, 700, 1000]) {
      await setRightSide(page, width);
      expect((await headerOf(page)).outside, `${width}px`).toEqual([]);
    }
  } finally {
    await cleanup();
  }
});

test('blocking projects, a parent and no steps keep their place in the header', async () => {
  const { page, conceptionDir, cleanup } = await boot();
  try {
    await open(page, 'blocked');
    const blocked = await headerOf(page);
    expect(blocked.next!.top).toBeLessThan(blocked.day.bottom);
    const blocker = (await page.locator('.project-blocker:visible').boundingBox())!;
    // The button lies 2px over the line below it, and gets the clicks there.
    expect(blocker.y).toBeGreaterThanOrEqual(blocked.next!.bottom - 2);
    expect(blocked.next!.bottom - blocked.next!.top).toBe(24);
    const edgesHit = await page.locator('.project-next-button:visible').evaluate((button) => {
      const { left, top, bottom } = button.getBoundingClientRect();
      return [top + 0.5, bottom - 0.5].map((y) =>
        button.contains(document.elementFromPoint(left + 12, y)),
      );
    });
    expect(edgesHit).toEqual([true, true]);

    await open(page, 'review');
    await expect(page.locator('.parent-banner:visible')).toBeInViewport();
    expect((await headerOf(page)).outside).toEqual([]);

    await writeFile(
      readmeOf(conceptionDir, 'review'),
      '---\ndate: 2026-09-12\nkind: project\nstatus: review\n---\n\n# The review\n',
      'utf8',
    );
    await expect(page.locator('.project-beam:visible')).toHaveCount(0, { timeout: 10_000 });
    expect((await headerOf(page)).border).toBe('1px');
  } finally {
    await cleanup();
  }
});
