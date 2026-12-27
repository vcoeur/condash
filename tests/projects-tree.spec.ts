import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * Parent and child projects as a tree in the Projects pane.
 *
 * The shape of the tree is pinned by the unit tests of `projects-parts/tree.ts`.
 * These specs pin what only the built app can show: the geometry, the lines, the
 * fold, what opens what, what stays mounted, and what a drag moves.
 */

const shots = resolve(__dirname, 'screenshots-out', 'projects-tree');

interface Item {
  slug: string;
  status: string;
  parent?: string;
}

const day = (index: number): string => `2026-05-${String(index).padStart(2, '0')}`;

const readmePath = (root: string, slug: string): string =>
  join(root, 'projects', '2026-05', slug, 'README.md');

async function writeItem(root: string, item: Item, title = item.slug.slice(11)): Promise<void> {
  await mkdir(join(root, 'projects', '2026-05', item.slug), { recursive: true });
  const parent = item.parent ? `parent: ${item.parent}\n` : '';
  await writeFile(
    readmePath(root, item.slug),
    `---\ndate: ${item.slug.slice(0, 10)}\nkind: project\nstatus: ${item.status}\n${parent}---\n\n# ${title}\n`,
    'utf8',
  );
}

const ROOT = `${day(1)}-root`;
const MIDDLE = `${day(2)}-middle`;

/** root > (middle > leaf, twin) in `now`, with two children elsewhere. */
const FAMILY: Item[] = [
  { slug: ROOT, status: 'now' },
  { slug: MIDDLE, status: 'now', parent: ROOT },
  { slug: `${day(3)}-twin`, status: 'now', parent: ROOT },
  { slug: `${day(4)}-leaf`, status: 'now', parent: MIDDLE },
  { slug: `${day(5)}-reviewed`, status: 'review', parent: ROOT },
  { slug: `${day(6)}-finished`, status: 'done', parent: ROOT },
  { slug: `${day(7)}-alone`, status: 'now' },
];

const boot = (items: Item[], globalConfig: Record<string, unknown> = {}) =>
  bootApp({
    globalConfig: {
      layout: { projects: true, working: 'code', terminal: false, projectsSplit: 0.4 },
      ...globalConfig,
    },
    prepare: async (root) => {
      for (const item of items) await writeItem(root, item);
    },
  });

const section = (page: Page, status: string): Locator =>
  page.locator(`.group-block[data-status="${status}"]`);
const card = (scope: Locator, title: string): Locator =>
  scope.locator('article.row').filter({ hasText: title });
const titles = (scope: Locator): Promise<string[]> =>
  scope.locator('.title-text').allTextContents();
const counts = (scope: Locator): Locator => scope.locator('.child-count');
const box = async (locator: Locator) => (await locator.boundingBox())!;

test('a family is a tree: order, indent, lines, counts and tab order', async () => {
  const booted = await boot(FAMILY);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1400, height: 900 });
    const now = section(page, 'now');
    await expect(now.locator('.count')).toHaveText('6');
    // `alone` is the newest; the family follows its newest member in the section.
    expect(await titles(now)).toEqual([
      'alone',
      'root',
      'middle',
      'leaf',
      'twin',
      'Sample project',
    ]);

    const [root, middle, leaf] = await Promise.all(
      ['root', 'middle', 'leaf'].map((title) => box(card(now, title))),
    );
    expect(middle.x - root.x).toBe(20);
    expect(leaf.x - middle.x).toBe(20);
    for (const child of [middle, leaf]) {
      expect(child.x + child.width).toBeCloseTo(root.x + root.width, 1);
    }

    // Painted, not only declared: a line starts at the bottom edge of the counts
    // and reaches the child at its elbow, 11px left of it.
    const line = await box(now.locator('.children-line').first());
    expect(line.y).toBeGreaterThan(root.y + root.height);
    expect(line.y + line.height).toBeLessThan(middle.y);
    const lineBox = await card(now, 'middle').evaluate((element) => {
      const entry = element.parentElement!;
      const style = getComputedStyle(entry, '::before');
      const { left, top } = entry.getBoundingClientRect();
      return { x: left + parseFloat(style.left), y: top + parseFloat(style.top) };
    });
    expect(lineBox.x).toBeCloseTo(middle.x - 11, 1);
    expect(lineBox.y).toBeCloseTo(line.y + line.height, 1);
    await page.mouse.move(0, 0);
    const clip = { x: root.x, y: line.y + line.height + 1, width: 20, height: 40 };
    const png = (await page.screenshot({ clip })).toString('base64');
    const painted = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixel = (x: number, y: number) => context.getImageData(x, y, 1, 1).data.join();
      const ground = pixel(2, 2);
      const inked = (points: number[][]) => points.some(([x, y]) => pixel(x, y) !== ground);
      const around = [8, 9, 10];
      return {
        fromParent: inked(around.map((x) => [x, 1])),
        downwards: inked(around.map((x) => [x, 36])),
        toChild: inked([25, 26, 27, 28, 29].map((y) => [15, y])),
      };
    }, png);
    expect(painted).toEqual({ fromParent: true, downwards: true, toChild: true });

    // Only the count of the cards on screen starts open.
    const [inNow, inReview, inDone] = [0, 1, 2].map((index) => counts(now).nth(index));
    await expect(counts(now)).toHaveText(['2 in now', '1 in review', '1 in done', '1 in now']);
    await expect(inNow).toHaveAttribute('aria-expanded', 'true');
    for (const count of [inReview, inDone]) {
      await expect(count).toHaveAttribute('aria-expanded', 'false');
    }
    await expect(now.locator('.other-child')).toHaveCount(0);
    await inReview.click();
    await expect(now.locator('.other-child')).toHaveText(['reviewedreview']);
    await inDone.click();
    await expect(now.locator('.other-child')).toHaveText(['reviewedreview', 'finisheddone']);
    await expect(page.locator('.project-preview')).toHaveCount(0);

    // Tab follows the visual order.
    const focusOrder = await now
      .locator('article.row, .project-line, .child-count')
      .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top));
    expect(focusOrder).toEqual([...focusOrder].sort((a, b) => a - b));
    await inDone.focus();
    await page.keyboard.press('Tab');
    await expect(card(now, 'middle')).toBeFocused();

    // Each count folds its own, and folding the section forgets nothing.
    await inNow.click();
    expect(await titles(now)).toEqual(['alone', 'root', 'Sample project']);
    await expect(now.locator('.other-child')).toHaveCount(2);
    await now.locator('.group-header').click();
    await expect(counts(now)).toHaveCount(0);
    await now.locator('.group-header').click();
    await expect(counts(now)).toHaveText(['2 in now', '1 in review', '1 in done']);
    expect(await titles(now)).toEqual(['alone', 'root', 'Sample project']);

    await now.locator('.other-child', { hasText: 'finished' }).click();
    await expect(page.locator('.project-preview:visible .project-title')).toHaveText('finished');
  } finally {
    await booted.cleanup();
  }
});

test('an absent parent is named above its children, and opens from there', async () => {
  const booted = await boot([
    ...FAMILY.map((item) => (item.slug === MIDDLE ? { ...item, status: 'later' } : item)),
    { slug: `${day(8)}-orphan`, status: 'now', parent: '2026-01-01-never-existed' },
    { slug: `${day(9)}-second`, status: 'now', parent: '2026-01-01-never-existed' },
  ]);
  try {
    const page = booted.window;
    const now = section(page, 'now');
    // The middle of the chain is elsewhere: the leaf leaves the grandparent.
    const links = now.locator('.parent-link');
    await expect(links).toHaveText(['Parent:2026-01-01-never-existed', 'Parent:middlelater']);
    expect(await titles(now)).toEqual([
      'second',
      'orphan',
      'alone',
      'leaf',
      'root',
      'twin',
      'Sample project',
    ]);
    const family = now.getByRole('group', { name: 'Subprojects of root' });
    await expect(counts(family)).toHaveText(['1 in now', '1 in review', '1 in later', '1 in done']);
    // Under its link as under a card, and the link that leads nowhere is text.
    expect((await box(card(now, 'leaf'))).x - (await box(links.nth(1))).x).toBe(20);
    expect(await links.evaluateAll((elements) => elements.map((el) => el.tagName))).toEqual([
      'DIV',
      'BUTTON',
    ]);
    await links.nth(1).click();
    await expect(page.locator('.project-preview:visible .project-title')).toHaveText('middle');

    // From the other side, the parent stands under a link to its own parent.
    await expect(section(page, 'later').locator('.parent-link')).toHaveText('Parent:rootnow');
    await expect(counts(section(page, 'later'))).toHaveText([
      '1 in now',
      '1 in review',
      '1 in later',
      '1 in done',
      '1 in now',
    ]);
  } finally {
    await booted.cleanup();
  }
});

test('a filtered-out project counts as absent, and a loop shows each project once', async () => {
  const booted = await boot([
    ...FAMILY,
    { slug: `${day(11)}-loop-one`, status: 'now', parent: `${day(12)}-loop-two` },
    { slug: `${day(12)}-loop-two`, status: 'now', parent: `${day(11)}-loop-one` },
  ]);
  try {
    const page = booted.window;
    const now = section(page, 'now');
    await expect(now.locator('.count')).toHaveText('8');
    expect(await titles(now)).toEqual([
      'loop-one',
      'loop-two',
      'alone',
      'root',
      'middle',
      'leaf',
      'twin',
      'Sample project',
    ]);

    await page.locator('.projects-filter-input').fill('twin');
    await expect(now.locator('.title-text')).toHaveText(['twin']);
    await expect(now.locator('.parent-link')).toHaveText('Parent:rootnow');
    await expect(counts(now)).toHaveText([
      '1 in now',
      '1 hidden by the filter',
      '1 in review',
      '1 in done',
    ]);
    await counts(now).nth(1).click();
    await expect(now.locator('.other-child')).toHaveText(['middlenow']);
    await expect(now.locator('.count')).toHaveText('1');
  } finally {
    await booted.cleanup();
  }
});

test('a change elsewhere keeps every other card mounted', async () => {
  const booted = await boot(FAMILY);
  try {
    const page = booted.window;
    const now = section(page, 'now');
    await expect(now.locator('article.row')).toHaveCount(6);
    await page.evaluate(() => {
      for (const element of document.querySelectorAll('article.row')) {
        (element as unknown as { seen: boolean }).seen = true;
      }
    });
    const remounted = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('article.row'))
          .filter((element) => !(element as unknown as { seen?: boolean }).seen)
          .map((element) => element.querySelector('.title-text')!.textContent),
      );

    // A child of another section moves on: the counts follow, no card remounts.
    const { conceptionDir } = booted;
    await writeItem(conceptionDir, { ...FAMILY[4], status: 'later' });
    const family = now.getByRole('group', { name: 'Subprojects of root' });
    await expect(counts(family)).toHaveText(['2 in now', '1 in later', '1 in done', '1 in now'], {
      timeout: 10_000,
    });
    expect(await remounted()).toEqual(['reviewed']);

    // A card changes in place, among its mounted neighbours.
    await writeItem(conceptionDir, FAMILY[2], 'renamed');
    await expect(now.locator('.title-text', { hasText: 'renamed' })).toBeVisible({
      timeout: 10_000,
    });
    expect(await remounted()).toEqual(['reviewed']);

    // A middle parent leaves: only the child that hung from it moves.
    await writeItem(conceptionDir, { ...FAMILY[1], status: 'review' });
    await expect(now.locator('.parent-link')).toHaveText('Parent:middlereview', {
      timeout: 10_000,
    });
    expect((await remounted()).sort()).toEqual(['leaf', 'middle', 'reviewed']);

    // A mounted card gains its first child: `twin`, now "renamed", stays.
    await writeItem(conceptionDir, { ...FAMILY[6], parent: FAMILY[2].slug });
    const children = now.getByRole('group', { name: 'Subprojects of renamed' });
    await expect(children.locator('.title-text')).toHaveText(['alone'], { timeout: 10_000 });
    expect((await remounted()).sort()).toEqual(['alone', 'leaf', 'middle', 'reviewed']);
  } finally {
    await booted.cleanup();
  }
});

test('a focused card that changes parent on disk keeps the keyboard focus', async () => {
  const booted = await boot(FAMILY);
  try {
    const now = section(booted.window, 'now');
    await card(now, 'leaf').focus();
    await writeItem(booted.conceptionDir, { ...FAMILY[3], parent: FAMILY[2].slug });
    const children = now.getByRole('group', { name: 'Subprojects of twin' });
    await expect(children.locator('.title-text')).toHaveText(['leaf'], { timeout: 10_000 });
    await expect(card(now, 'leaf')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a card moved by a change on disk keeps the focus of its button, and takes none', async () => {
  const kid: Item = { slug: `${day(8)}-kid`, status: 'now', parent: FAMILY[3].slug };
  const booted = await boot([...FAMILY, kid]);
  try {
    const page = booted.window;
    const now = section(page, 'now');
    const family = now.getByRole('group', { name: 'Subprojects of root' });
    // `leaf` and its newest child go from one parent to the other and back, which
    // puts the parent that receives them first.
    const moveLeaf = async (parent: Item, order: string[]) => {
      await writeItem(booted.conceptionDir, { ...FAMILY[3], parent: parent.slug });
      await expect(family.locator('.title-text')).toHaveText(order, { timeout: 10_000 });
    };
    await expect(family.locator('.title-text')).toHaveText(['middle', 'leaf', 'kid', 'twin']);

    const star = card(now, 'twin').locator('.star-toggle');
    await star.focus();
    await moveLeaf(FAMILY[2], ['twin', 'leaf', 'kid', 'middle']);
    await expect(star).toBeFocused();

    const filter = page.locator('.projects-filter-input');
    await filter.focus();
    await moveLeaf(FAMILY[1], ['middle', 'leaf', 'kid', 'twin']);
    await expect(filter).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a title takes the room of the hidden buttons, and gives it back to them', async () => {
  const long = 'a title much too long to fit on the one line that a card of this pane has';
  const booted = await boot([]);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1000, height: 900 });
    const { conceptionDir } = booted;
    await writeItem(conceptionDir, FAMILY[0], `root, ${long}`);
    await writeItem(conceptionDir, FAMILY[1], `middle, ${long}`);
    const middle = card(section(page, 'now'), 'middle,');
    await expect(middle).toBeVisible({ timeout: 10_000 });
    expect((await box(page.locator('.pane-projects'))).width).toBe(400);

    const buttons = middle.locator('.title-actions > button');
    const widths = async () => {
      const [cardBox, title] = [await box(middle), await box(middle.locator('.title'))];
      return { title: title.width, height: cardBox.height, free: cardBox.width - title.width };
    };
    // The tile of the kind, the paddings and borders of the card, and nothing else.
    const atRest = await widths();
    expect(atRest.free).toBeCloseTo(61, 0);
    for (const button of await buttons.all()) await expect(button).toHaveCSS('opacity', '0');
    const places = () => Promise.all([0, 1].map((index) => box(buttons.nth(index))));
    const placesAtRest = await places();

    const shown = async (state: string) => {
      const title = await box(middle.locator('.title'));
      let left = title.x + title.width;
      for (const button of await buttons.all()) {
        await expect(button, state).toHaveCSS('opacity', '1');
        const { x, width } = await box(button);
        expect(x, state).toBeGreaterThan(left);
        left = x + width;
      }
      const cardBox = await box(middle);
      expect(left, state).toBeLessThan(cardBox.x + cardBox.width);
      expect(cardBox.height, state).toBe(atRest.height);
    };
    await middle.hover();
    await shown('hover');
    // They appear where they were waiting: a click never lands on a neighbour.
    expect(await places()).toEqual(placesAtRest);
    await page.mouse.move(900, 800);
    expect(await widths()).toEqual(atRest);

    // Link is disabled without a terminal tab, so Tab passes it.
    await middle.focus();
    await shown('focus');
    await page.keyboard.press('Tab');
    await expect(middle.locator('.star-toggle')).toBeFocused();
    await shown('focus on the star');
    await page.keyboard.press('Enter');
    await expect(middle.locator('.star-toggle')).toHaveClass(/starred/);

    // A starred star keeps its place at rest, and the title stops before it.
    const star = await box(middle.locator('.star-toggle'));
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await box(middle.locator('.star-toggle'))).toEqual(star);
    const title = await box(middle.locator('.title'));
    expect(star.x - (title.x + title.width)).toBeCloseTo(8, 0);
  } finally {
    await booted.cleanup();
  }
});

test('a drag and the keyboard move one project, never its children', async () => {
  const booted = await boot(FAMILY);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1400, height: 900 });
    const now = section(page, 'now');
    const statusOf = async (slug: string) =>
      /^status: (.*)$/m.exec(await readFile(readmePath(booted.conceptionDir, slug), 'utf8'))![1];

    const root = await box(card(now, 'root'));
    await page.mouse.move(root.x + root.width / 2, root.y + 16);
    await page.mouse.down();
    await page.mouse.move(root.x + root.width / 2, root.y + 30, { steps: 3 });
    const ghost = page.locator('body > article.row[aria-hidden="true"]');
    await expect(ghost).toHaveCount(1);
    await expect(ghost.locator('.title-text')).toHaveText(['root']);
    expect((await box(ghost)).height).toBeCloseTo(root.height, 0);
    const lane = await box(section(page, 'later').locator('.group-header'));
    await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(section(page, 'later').locator('.title-text')).toHaveText(['root']);
    await expect(now.locator('.parent-link')).toHaveText('Parent:rootlater');
    await expect.poll(() => statusOf(ROOT)).toBe('later');

    await card(now, 'middle').focus();
    await page.keyboard.press('Control+2');
    await expect.poll(() => statusOf(MIDDLE)).toBe('review');
    // The keyboard stays on the project it moved.
    await expect(card(section(page, 'review'), 'middle')).toBeFocused();
    for (const item of [FAMILY[2], FAMILY[3]]) expect(await statusOf(item.slug)).toBe('now');
  } finally {
    await booted.cleanup();
  }
});

/** Presses on a card and moves far enough for the drag to begin. */
async function startDrag(page: Page, source: Locator): Promise<{ x: number; y: number }> {
  const { x: left, y: top, width } = await box(source);
  const start = { x: left + width / 2, y: top + 16 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, start.y + 14, { steps: 3 });
  await expect(page.locator('body > article.row')).toHaveCount(1);
  return start;
}

async function expectNoDragLeft(page: Page): Promise<void> {
  await expect(page.locator('body > article.row')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-dragging');
  await expect(page.locator('.drop-indicator')).toHaveCount(0);
}

test('a drag survives its card being reordered by a change on disk', async () => {
  const kid: Item = { slug: `${day(8)}-kid`, status: 'now', parent: FAMILY[3].slug };
  const booted = await boot([...FAMILY, kid]);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1400, height: 900 });
    const now = section(page, 'now');
    const family = now.getByRole('group', { name: 'Subprojects of root' });
    await expect(family.locator('.title-text')).toHaveText(['middle', 'leaf', 'kid', 'twin']);

    await startDrag(page, card(now, 'twin'));
    // `leaf` and its newest child go under `twin`, which passes before `middle`.
    await writeItem(booted.conceptionDir, { ...FAMILY[3], parent: FAMILY[2].slug });
    await expect(family.locator('.title-text')).toHaveText(['twin', 'leaf', 'kid', 'middle'], {
      timeout: 10_000,
    });
    const lane = await box(section(page, 'later').locator('.group-header'));
    await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2, { steps: 5 });
    await expect(section(page, 'later').locator('.drop-indicator')).toBeVisible();
    await page.mouse.up();

    await expectNoDragLeft(page);
    const readme = (item: Item) => readFile(readmePath(booted.conceptionDir, item.slug), 'utf8');
    await expect.poll(() => readme(FAMILY[2])).toMatch(/^status: later$/m);
    for (const item of [FAMILY[0], FAMILY[1], FAMILY[3], kid]) {
      expect(await readme(item)).toMatch(/^status: now$/m);
    }

    await card(now, 'alone').click();
    await expect(page.locator('.project-preview:visible .project-title')).toHaveText('alone');
  } finally {
    await booted.cleanup();
  }
});

test('every end of a drag leaves nothing behind, writes nothing and opens nothing', async () => {
  const booted = await boot(FAMILY, {
    layout: { projects: true, working: 'code', terminal: true, projectsSplit: 0.4 },
  });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1400, height: 1000 });
    const now = section(page, 'now');
    const alone = card(now, 'alone');
    const statusOf = async (item: Item) =>
      /^status: (.*)$/m.exec(
        await readFile(readmePath(booted.conceptionDir, item.slug), 'utf8'),
      )![1];
    const expectNothingDone = async () => {
      await expectNoDragLeft(page);
      // A listener left behind would start or follow a drag here.
      await page.mouse.move(300, 300, { steps: 3 });
      await expectNoDragLeft(page);
      await expect(page.locator('.project-preview')).toHaveCount(0);
      expect(await statusOf(FAMILY[6])).toBe('now');
    };

    // Released on the card itself.
    const start = await startDrag(page, alone);
    await page.mouse.move(start.x, start.y);
    await page.mouse.up();
    await expectNothingDone();

    // Released over the terminal, then outside the window.
    const terminal = await box(page.locator('.terminal-pane'));
    for (const [x, y] of [
      [terminal.x + terminal.width / 2, terminal.y + terminal.height / 2],
      [-40, 200],
    ]) {
      await startDrag(page, alone);
      await page.mouse.move(x, y, { steps: 5 });
      await page.mouse.up();
      await expectNothingDone();
    }

    // Cancelled by the system.
    await startDrag(page, alone);
    await alone.dispatchEvent('pointercancel', { pointerId: 1 });
    await expectNoDragLeft(page);
    await page.mouse.up();
    await expectNothingDone();

    // The card leaves its section while it is dragged.
    await startDrag(page, card(now, 'twin'));
    await writeItem(booted.conceptionDir, { ...FAMILY[2], status: 'review' });
    await expect(section(page, 'review').locator('.title-text', { hasText: 'twin' })).toBeVisible({
      timeout: 10_000,
    });
    await expectNoDragLeft(page);
    const lane = await box(section(page, 'later').locator('.group-header'));
    await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2, { steps: 5 });
    await page.mouse.up();
    await expectNothingDone();
    expect(await statusOf(FAMILY[2])).toBe('review');

    await alone.click();
    await expect(page.locator('.project-preview:visible .project-title')).toHaveText('alone');
  } finally {
    await booted.cleanup();
  }
});

test('a press whose release never came moves nothing, then or in the next drag', async () => {
  const booted = await boot(FAMILY);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1400, height: 900 });
    const now = section(page, 'now');
    const [pressed, dragged] = [FAMILY[6], FAMILY[2]];
    const readme = (item: Item) => readFile(readmePath(booted.conceptionDir, item.slug), 'utf8');
    const before = await Promise.all(FAMILY.map(readme));

    // Sent over CDP: `page.mouse` would keep the button down until its own `up`.
    const cdp = await page.context().newCDPSession(page);
    const alone = await box(card(now, 'alone'));
    const start = { x: alone.x + alone.width / 2, y: alone.y + 16 };
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...start,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    for (const offset of [7, 14, 21]) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: start.x,
        y: start.y + offset,
        button: 'none',
        buttons: 0,
      });
    }
    await expect.soft(page.locator('body > article.row')).toHaveCount(0);

    await startDrag(page, card(now, 'twin'));
    await expect(page.locator('body > article.row .title-text')).toHaveText(['twin']);
    const lane = await box(section(page, 'later').locator('.group-header'));
    await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2, { steps: 5 });
    await page.mouse.up();
    await expectNoDragLeft(page);
    await expect(section(page, 'later').locator('.title-text')).toHaveText(['twin']);
    await expect.poll(() => readme(dragged)).toMatch(/^status: later$/m);
    expect(await readme(pressed)).toMatch(/^status: now$/m);
    for (const [index, item] of FAMILY.entries()) {
      if (item !== dragged) expect(await readme(item)).toBe(before[index]);
    }
  } finally {
    await booted.cleanup();
  }
});

for (const theme of ['light', 'dark']) {
  test(`an indented card on screen joins the right side, ${theme}`, async () => {
    const booted = await boot(
      [...FAMILY, { slug: `${day(8)}-orphan`, status: 'now', parent: `${day(5)}-reviewed` }],
      { theme },
    );
    try {
      const page = booted.window;
      await page.setViewportSize({ width: 1400, height: 900 });
      const leaf = card(section(page, 'now'), 'leaf');
      const atRest = await box(leaf);
      await counts(section(page, 'now')).filter({ hasText: 'in done' }).first().click();
      await leaf.click();
      await page.mouse.move(0, 0);
      await expect(leaf).toHaveAttribute('aria-current', 'true');
      const joined = await box(page.locator('.open-card-join'));
      const list = await box(page.locator('.projects-list'));
      const open = await box(leaf);
      expect({ x: open.x, width: open.width }).toEqual({ x: atRest.x, width: atRest.width });
      expect(joined.x).toBeCloseTo(open.x + open.width - 1, 0);
      expect(joined.x + joined.width).toBeCloseTo(list.x + list.width, 0);
      expect(joined.y).toBeCloseTo(open.y, 0);
      expect(joined.height).toBeCloseTo(open.height, 0);
      await mkdir(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `tree-${theme}.png`) });
    } finally {
      await booted.cleanup();
    }
  });
}

test('each parent remembers its counts, also after a restart', async () => {
  const booted = await boot([
    ...FAMILY,
    { slug: `${day(8)}-other`, status: 'now' },
    { slug: `${day(9)}-kid`, status: 'now', parent: `${day(8)}-other` },
    { slug: `${day(10)}-late`, status: 'review', parent: `${day(8)}-other` },
  ]);
  try {
    const family = (page: Page, title: string) =>
      section(page, 'now').getByRole('group', { name: `Subprojects of ${title}` });
    const expectState = async (page: Page) => {
      await expect(family(page, 'root').locator('.title-text')).toHaveCount(0);
      await expect(family(page, 'root').locator('.other-child')).toHaveText(['reviewedreview']);
      await expect(family(page, 'other').locator('.title-text')).toHaveText(['kid']);
      await expect(family(page, 'other').locator('.other-child')).toHaveCount(0);
    };
    const root = family(booted.window, 'root');
    await counts(root).filter({ hasText: 'in review' }).click();
    await counts(root).filter({ hasText: '2 in now' }).click();
    await expectState(booted.window);
    const { window } = await booted.restart();
    await expectState(window);
  } finally {
    await booted.cleanup();
  }
});

test('a closed count says that a project it hides waits for the user', async () => {
  const booted = await boot(FAMILY);
  try {
    const page = booted.window;
    const now = section(page, 'now');
    const family = now.getByRole('group', { name: 'Subprojects of root' });
    const waiting = page.getByRole('img', { name: 'One of them waits for you' });
    await expect(counts(family).first()).toHaveText('2 in now');
    await expect(waiting).toHaveCount(0);

    // `leaf` is two levels under `root`, `reviewed` is one of its short lines.
    for (const item of [FAMILY[3], FAMILY[4]]) {
      const readme = readmePath(booted.conceptionDir, item.slug);
      const text = await readFile(readme, 'utf8');
      await writeFile(readme, text.replace('kind: project', 'kind: project\nnext: user'), 'utf8');
    }
    const inReview = counts(family).filter({ hasText: 'in review' });
    await expect(inReview.getByRole('img')).toBeVisible({ timeout: 10_000 });
    await expect(card(now, 'leaf').locator('.next-icon')).toBeVisible({ timeout: 10_000 });
    await expect(waiting).toHaveCount(1);
    await counts(family).first().click();
    await expect(waiting).toHaveCount(2);

    // Once open, the short line says it itself.
    await inReview.click();
    await expect(waiting).toHaveCount(1);
    const line = now.locator('.other-child', { hasText: 'reviewed' });
    await expect(line.getByRole('img', { name: 'Waiting for you' })).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('a filter opens the count that hides a match, and gives the folds back', async () => {
  const booted = await boot(FAMILY);
  try {
    const page = booted.window;
    const now = section(page, 'now');
    const family = now.getByRole('group', { name: 'Subprojects of root' });
    const filter = page.locator('.projects-filter-input');
    await expect(counts(family).first()).toHaveText('2 in now');
    await counts(family).first().click();
    await expect(titles(now)).resolves.toEqual(['alone', 'root', 'Sample project']);
    const stored = () =>
      page.evaluate(() => localStorage.getItem('condash:projects:section-collapse'));
    const before = await stored();

    // Every README of the family but `root` and `reviewed` lacks the word.
    for (const slug of [ROOT, FAMILY[4].slug, FAMILY[2].slug]) {
      const readme = readmePath(booted.conceptionDir, slug);
      await writeFile(readme, `${await readFile(readme, 'utf8')}\nAn orchid.\n`, 'utf8');
    }
    await filter.fill('orchid');
    await expect(now.locator('.title-text')).toHaveText(['root', 'twin'], { timeout: 10_000 });
    await expect(counts(family)).toHaveText([
      '1 in now',
      '1 hidden by the filter',
      '1 in review',
      '1 in done',
    ]);
    await expect(family.locator('.other-child')).toHaveText(['reviewedreview']);
    for (const label of ['1 in now', '1 in review']) {
      const count = counts(family).filter({ hasText: label });
      await expect(count).toHaveAttribute('title', 'Held open by the filter');
      // Marked disabled for assistive tools: Playwright would wait for it.
      await count.click({ force: true });
      await expect(count).toHaveAttribute('aria-expanded', 'true');
    }
    expect(await stored()).toBe(before);

    await filter.fill('');
    await expect(now.locator('.title-text')).toHaveText(['alone', 'root', 'Sample project']);
    await expect(now.locator('.other-child')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});
