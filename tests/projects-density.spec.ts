import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { APP_COLOR_SLOT_COUNT, appColorSlot } from '../src/shared/app-color';
import { bootApp } from './fixtures/electron-app';

/**
 * The Projects pane's spacing contract, as rendered.
 *
 * This exists because the pane's spacing is reasoned about in prose. The rules
 * carry comments asserting geometry ("a single dim line"), and those numbers are load-bearing —
 * they are the argument for why each value is what it is. Prose cannot be
 * wrong loudly: two review rounds found comments that had drifted from the CSS
 * they sat above, including one that stated an asymmetry backwards and one that
 * attributed a height to a border the rule had removed.
 *
 * Two things here are invisible to a reader of the CSS alone, and are what
 * this spec is really guarding:
 *
 *   - `.projects-stack` has no flex gap, so a section's margin is the whole
 *     distance to the one above it. A gap added back would silently inflate
 *     every margin in the stack.
 *   - The cards are one column at any width, and no stored setting changes that.
 *
 * **Assert rendered distances, never declarations**, so every distance below is
 * measured between two rectangles.
 *
 * **What belongs here.** Every geometry fact a comment actually claims — in
 * this file or in the rules it covers. That is the completion bar and also the
 * limit: paddings and sizes no comment argues for are deliberately not pinned,
 * because a test that freezes every number stops being a contract and starts
 * being a diff.
 */

/** `now` ×3 (two seeded here plus the `2026-04-26-sample` every `bootApp`
 *  fixture carries), `review` ×1, `later`/`backlog` empty, `done` ×2 across two
 *  months — the shape that exercises every spacing rule at once. */
const seed = async (conceptionDir: string): Promise<void> => {
  const items: Array<[string, string, string, string]> = [
    ['2026-08', '2026-08-26-alpha', 'now', 'Alpha in now'],
    ['2026-08', '2026-08-25-beta', 'now', 'Beta in now'],
    ['2026-08', '2026-08-24-gamma', 'review', 'Gamma in review'],
    ['2026-07', '2026-07-10-delta', 'done', 'Delta done in July'],
    ['2026-06', '2026-06-10-epsilon', 'done', 'Epsilon done in June'],
  ];
  for (const [month, slug, status, title] of items) {
    const dir = join(conceptionDir, 'projects', month, slug);
    await mkdir(dir, { recursive: true });
    // Only on a done item: on a live one it is incoherent.
    const timeline = status === 'done' ? `\n## Timeline\n\n- ${slug.slice(0, 10)} — Closed.\n` : '';
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: ${slug.slice(0, 10)}\nkind: project\nstatus: ${status}\napps:\n  - condash\n---\n\n# ${title}\n\n## Goal\n\nSpacing fixture.\n${timeline}`,
      'utf8',
    );
  }
};

const boot = (theme: 'light' | 'dark', prepare = seed) =>
  bootApp({
    globalConfig: { theme, layout: { projects: true, working: 'code', terminal: false } },
    prepare,
  });

/** Adds a card whose parent is done, so its link wears the `done` status. */
const seedWithDoneParent = async (conceptionDir: string): Promise<void> => {
  await seed(conceptionDir);
  const dir = join(conceptionDir, 'projects', '2026-08', '2026-08-27-zeta');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'README.md'),
    `---\ndate: 2026-08-27\nkind: project\nstatus: now\nparent: 2026-07-10-delta\n---\n\n# Zeta in now\n`,
    'utf8',
  );
};

/** One card per app colour, over every kind and every state. */
const seedColours = async (conceptionDir: string): Promise<void> => {
  // One name for each of the twenty colours.
  const apps = new Map<number, string>();
  for (let index = 0; apps.size < APP_COLOR_SLOT_COUNT; index++) {
    const slot = appColorSlot(`app-${index}`);
    if (!apps.has(slot)) apps.set(slot, `app-${index}`);
  }
  const kinds = ['project', 'incident', 'document'];
  const states = ['user', 'agent', 'working', 'blocked', 'nobody'];
  for (const [slot, app] of apps) {
    const slug = `2026-08-01-colour-${slot}`;
    const dir = join(conceptionDir, 'projects', '2026-08', slug);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: 2026-08-01\nkind: ${kinds[slot % 3]}\nstatus: now\nnext: ${states[slot % 5]}\napps:\n  - ${app}\n---\n\n# Colour ${slot}\n`,
      'utf8',
    );
  }
};

/** Rendered column count of the NOW section's cards. */
const nowColumns = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.group-block[data-status="now"] .row'));
    return new Set(cards.map((card) => Math.round(card.getBoundingClientRect().left))).size;
  });

test.describe('Projects pane spacing', () => {
  test('cards, sections and empty lanes render their declared distances', async () => {
    // An Electron cold start can eat most of the default 30s budget, which
    // would otherwise expire before the in-page waits could report anything.
    test.setTimeout(90_000);
    const booted = await boot('dark');
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });

      const geometry = await page.evaluate(() => {
        const round = (n: number): number => Math.round(n);
        const rect = (el: Element): DOMRect => el.getBoundingClientRect();
        const gapBetween = (a: Element, b: Element): number => round(rect(b).top - rect(a).bottom);
        const stack = document.querySelector('.projects-stack')!;
        const lanes = Array.from(stack.querySelectorAll(':scope > .group-block'));
        const at = (status: string): Element =>
          lanes.find((el) => el.getAttribute('data-status') === status)!;

        const isEmptyLane = (el: Element): boolean => el.getAttribute('data-empty') === 'true';
        const firstEmptyIndex = lanes.findIndex(isEmptyLane);
        let lastEmptyIndex = firstEmptyIndex;
        while (
          firstEmptyIndex >= 0 &&
          lastEmptyIndex + 1 < lanes.length &&
          isEmptyLane(lanes[lastEmptyIndex + 1])
        ) {
          lastEmptyIndex += 1;
        }
        // Every index below is guarded, so a fixture that stopped producing
        // empty lanes reports through `laneOrder` instead of throwing an opaque
        // getComputedStyle TypeError before any assertion can run.
        const firstEmpty = firstEmptyIndex >= 0 ? lanes[firstEmptyIndex] : null;
        const lastEmpty = firstEmptyIndex >= 0 ? lanes[lastEmptyIndex] : null;
        const above = firstEmptyIndex > 0 ? lanes[firstEmptyIndex - 1] : null;
        const below = firstEmptyIndex >= 0 ? (lanes[lastEmptyIndex + 1] ?? null) : null;

        const now = at('now');
        const stackBox = rect(stack);
        const cards = Array.from(now.querySelectorAll('.row'));
        const card = cards[0] ?? null;

        return {
          laneOrder: lanes.map(
            (el) => `${el.getAttribute('data-status')}${isEmptyLane(el) ? ':empty' : ''}`,
          ),
          emptyLaneHasPanelAbove: above !== null,
          emptyLaneHasPanelBelow: below !== null,
          cardCount: cards.length,
          cardGap: cards.length > 1 ? gapBetween(cards[0], cards[1]) : null,
          cardsShareAColumn:
            cards.length > 1 ? round(rect(cards[0]).left) === round(rect(cards[1]).left) : null,
          sectionGap: gapBetween(now, at('review')),
          // The top section sits flush to the stack, with no margin of its own.
          topSectionOffset: lanes.length ? round(rect(lanes[0]).top - stackBox.top) : null,
          aboveEmptyLane: above && firstEmpty ? gapBetween(above, firstEmpty) : null,
          belowEmptyLane: below && lastEmpty ? gapBetween(lastEmpty, below) : null,
          // Both surrounding gaps are immune to the lane's own height, so the
          // "single dim line" claim needs its own assertion.
          emptyLaneHeight: firstEmpty ? round(rect(firstEmpty).height) : null,
          betweenEmptyLanes:
            lastEmptyIndex > firstEmptyIndex && firstEmptyIndex >= 0
              ? gapBetween(lanes[firstEmptyIndex], lanes[firstEmptyIndex + 1])
              : null,
          listInset: card ? round(rect(card).left - stackBox.left) : null,
          emptyLaneBorder: firstEmpty ? getComputedStyle(firstEmpty).borderTopWidth : null,
          emptyLaneBackground: firstEmpty ? getComputedStyle(firstEmpty).backgroundColor : null,
          // The section is a plain typographic block — no box chrome anywhere.
          sectionBorderWidth: getComputedStyle(now).borderTopWidth,
          sectionRadius: getComputedStyle(now).borderTopLeftRadius,
          cardBorderWidth: card ? getComputedStyle(card).borderWidth : null,
          cardShadow: card ? getComputedStyle(card).boxShadow : null,
          headerRule: getComputedStyle(now.querySelector('.group-header')!).borderBottomWidth,
          titleLineHeight: card ? round(rect(card.querySelector('.title-line')!).height) : null,
          titleTextHeight: card ? round(rect(card.querySelector('.title')!).height) : null,
          starBox: card ? round(rect(card.querySelector('.star-toggle')!).height) : null,
        };
      });

      expect(geometry.laneOrder).toEqual(['now', 'review', 'later:empty', 'backlog:empty', 'done']);
      expect(geometry.emptyLaneHasPanelAbove).toBe(true);
      expect(geometry.emptyLaneHasPanelBelow).toBe(true);
      expect(geometry.cardCount).toBe(3);
      expect(geometry.cardsShareAColumn).toBe(true);

      // Cards are separate boxes 7px apart; two sections that both show cards
      // sit further from each other.
      expect(geometry.cardGap).toBe(7);
      expect(geometry.sectionGap).toBe(16);
      expect(geometry.listInset).toBe(12);

      // An empty or folded section (`done` starts collapsed) is one line, so it
      // packs tight against its neighbours on both sides.
      expect(geometry.aboveEmptyLane).toBe(4);
      expect(geometry.belowEmptyLane).toBe(4);
      expect(geometry.betweenEmptyLanes).toBe(4);
      // "Empty sections collapse to a single dim line" — a line, not a panel.
      expect(geometry.emptyLaneHeight).toBeLessThan(30);
      // The first section carries no margin of its own.
      expect(geometry.topSectionOffset).toBe(0);
      expect(geometry.emptyLaneBorder).toBe('0px');
      expect(geometry.emptyLaneBackground).toBe('rgba(0, 0, 0, 0)');

      // The section carries no box chrome of its own; a standalone card wears
      // one even neutral hairline and the resting shadow, with no status edge.
      expect(geometry.sectionBorderWidth).toBe('0px');
      expect(geometry.cardBorderWidth).toBe('1px');
      expect(geometry.cardShadow).not.toBe('none');
      // The sticky header's hairline, the one drawn edge a section owns.
      expect(geometry.headerRule).toBe('1px');

      // The title line has a height of its own, which the star and Link fit in:
      // they come and go without moving anything.
      expect(geometry.titleLineHeight).toBe(21);
      expect(geometry.titleTextHeight).toBeLessThanOrEqual(21);
      expect(geometry.starBox).toBe(20);
    } finally {
      await booted.cleanup();
    }
  });

  test('cards are one column at any width, whatever the retired width setting says', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: {
        theme: 'light',
        layout: { projects: true, working: 'none', terminal: false },
        cardMinWidth: { projects: 240, code: 500 },
      },
      prepare: seed,
    });
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      // The file still loads: the settings next to the retired one are in force.
      expect(
        await page.evaluate(() => ({
          theme: document.documentElement.dataset.theme,
          code: document.documentElement.style.getPropertyValue('--card-min-code'),
        })),
      ).toEqual({ theme: 'light', code: '500px' });
      for (const width of [600, 1600, 2400]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await nowColumns(page)).toBe(1);
      }
    } finally {
      await booted.cleanup();
    }
  });

  test('a card is 51px high, and 76px with its linked tabs', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: {
        layout: { projects: true, working: 'code', terminal: true, projectsSplit: 0.3 },
      },
      prepare: seed,
    });
    const page = booted.window;
    try {
      await page.setViewportSize({ width: 1500, height: 900 });
      await page.addStyleTag({
        content: '.top-band { grid-template-columns: 430px 0 minmax(0, 1fr) !important; }',
      });
      const pane = page.locator('.projects-pane');
      await expect.poll(async () => (await pane.boundingBox())!.width).toBe(430);
      const card = page.locator('.row', { hasText: 'Alpha in now' });
      const height = async () => (await card.boundingBox())!.height;
      // 2px for the font of another machine.
      expect(Math.abs((await height()) - 51)).toBeLessThanOrEqual(2);
      // The title and the kind start at the plain padding of the card.
      const outer = (await card.boundingBox())!;
      const title = (await card.locator('.title').boundingBox())!;
      const glyph = (await card.locator('.kind-glyph').boundingBox())!;
      expect(title.x - outer.x).toBe(10);
      expect(glyph.x - outer.x).toBe(10);
      expect(glyph.y).toBeGreaterThanOrEqual(title.y + title.height);

      const { id } = await page.evaluate(() =>
        window.condash.termSpawn({ side: 'my', command: 'sleep 60' }),
      );
      await page.locator(`[data-sid="${id}"]`).waitFor({ state: 'attached' });
      await card.locator('.link-button').click();
      await expect(card.locator('.card-tab')).toHaveCount(1);
      expect(Math.abs((await height()) - 76)).toBeLessThanOrEqual(2);
    } finally {
      await booted.cleanup();
    }
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`cards stand out from the pane and keep their text contrast, ${theme}`, async () => {
      test.setTimeout(90_000);
      const booted = await boot(theme, seedWithDoneParent);
      const page = booted.window;
      try {
        const card = page.locator('.row', { hasText: 'Zeta in now' });
        await expect(page.locator('.parent-link .project-line-status')).toHaveText('done', {
          timeout: 30_000,
        });
        const measure = () =>
          card.evaluate((card: HTMLElement) => {
            const luminance = (color: string): number => {
              const channels = color.match(/[\d.]+/g)!.map(Number);
              const [r, g, b] = channels.slice(0, 3).map((value) => {
                const c = value / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const contrast = (a: string, b: string): number => {
              const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
              return (high + 0.05) / (low + 0.05);
            };
            card.style.transition = 'none';
            const surface = getComputedStyle(card).backgroundColor;
            const probe = document.createElement('i');
            card.append(probe);
            const against = (token: string): number => {
              probe.style.color = `var(${token})`;
              return contrast(getComputedStyle(probe).color, surface);
            };
            // The pane paints no ground of its own: take the first one behind it.
            let behind: Element = document.querySelector('.projects-stack')!;
            while (getComputedStyle(behind).backgroundColor === 'rgba(0, 0, 0, 0)') {
              behind = behind.parentElement!;
            }
            const ground = getComputedStyle(behind).backgroundColor;
            const onGround = (selector: string): number =>
              contrast(getComputedStyle(document.querySelector(selector)!).color, ground);
            const result = {
              surface,
              ground: contrast(surface, ground),
              parentLink: onGround('.parent-link'),
              doneStatus: onGround('.parent-link .project-line-status'),
              body: against('--text-body'),
              muted: against('--text-muted'),
              faint: against('--text-faint'),
              border: getComputedStyle(card).borderTopColor,
            };
            probe.remove();
            return result;
          });
        await page.mouse.move(0, 0);
        const rest = await measure();
        await card.locator('.title').hover();
        const hovered = await measure();
        expect(hovered.surface).not.toBe(rest.surface);
        expect(hovered.border).not.toBe(rest.border);
        expect(rest.ground).toBeGreaterThan(1.12);
        for (const state of [rest, hovered]) {
          expect(state.body).toBeGreaterThanOrEqual(4.5);
          expect(state.muted).toBeGreaterThanOrEqual(4.5);
          expect(state.faint).toBeGreaterThanOrEqual(3);
          expect(state.parentLink).toBeGreaterThanOrEqual(4.5);
          expect(state.doneStatus).toBeGreaterThanOrEqual(3);
        }
      } finally {
        await booted.cleanup();
      }
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test(`the kind, the state and the apps of a card are readable, ${theme}`, async () => {
      test.setTimeout(90_000);
      const booted = await boot(theme, seedColours);
      const page = booted.window;
      try {
        await expect(page.locator('.card-app')).toHaveCount(APP_COLOR_SLOT_COUNT);
        await page.mouse.move(0, 0);
        const measured = await page.evaluate(() => {
          const context = new OffscreenCanvas(1, 1).getContext('2d', {
            willReadFrequently: true,
          })!;
          // Painted one over the other, since a background can be translucent.
          const luminance = (...layers: string[]): number => {
            for (const layer of layers) {
              context.fillStyle = layer;
              context.fillRect(0, 0, 1, 1);
            }
            const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
              const c = value / 255;
              return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const lowest = new Map<string, number>();
          for (const card of document.querySelectorAll('.row')) {
            for (const selector of ['.kind-glyph', '.next-icon', '.card-app']) {
              const element = card.querySelector(selector);
              if (!element) continue;
              const { color, backgroundColor } = getComputedStyle(element);
              const surface = [getComputedStyle(card).backgroundColor, backgroundColor];
              const [low, high] = [luminance(...surface), luminance(...surface, color)].sort(
                (a, b) => a - b,
              );
              const ratio = (high + 0.05) / (low + 0.05);
              lowest.set(selector, Math.min(ratio, lowest.get(selector) ?? ratio));
            }
          }
          return Object.fromEntries(lowest);
        });
        expect(measured['.kind-glyph']).toBeGreaterThanOrEqual(3);
        expect(measured['.next-icon']).toBeGreaterThanOrEqual(3);
        expect(measured['.card-app']).toBeGreaterThanOrEqual(4.5);
      } finally {
        await booted.cleanup();
      }
    });
  }

  test('the meta line stays inside a deeply nested card at the minimum pane width, its icon whole', async () => {
    test.setTimeout(90_000);
    const slugs = Array.from({ length: 7 }, (_, index) => `2026-09-0${index + 1}-level`);
    const booted = await bootApp({
      globalConfig: {
        layout: { projects: true, working: 'code', terminal: false, projectsSplit: 0.02 },
      },
      prepare: async (conceptionDir) => {
        for (const [index, slug] of slugs.entries()) {
          const dir = join(conceptionDir, 'projects', '2026-09', slug);
          await mkdir(dir, { recursive: true });
          const parent = index > 0 ? `parent: ${slugs[index - 1]}\n` : '';
          await writeFile(
            join(dir, 'README.md'),
            `---\ndate: ${slug.slice(0, 10)}\nkind: project\nstatus: now\n${parent}apps:\n  - condash\n  - an-app-whose-name-is-longer-than-the-line\n---\n\n# Level ${index}\n`,
            'utf8',
          );
        }
      },
    });
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      await expect
        .poll(async () => (await page.locator('.projects-pane').boundingBox())!.width)
        .toBe(400);
      const widths = await page
        .locator('.row')
        .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().width));
      expect(Math.max(...widths) - Math.min(...widths)).toBe(6 * 20);
      const overflowing = await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('.row')).filter((card) => {
            const count = card.querySelector('.progress-text')!.getBoundingClientRect();
            const track = card.querySelector('.progress-track')!.getBoundingClientRect();
            return count.right > card.getBoundingClientRect().right || track.width < 28;
          }).length,
      );
      expect(overflowing).toBe(0);
      const icons = await page.locator('.row', { hasText: 'Level' }).evaluateAll((cards) =>
        cards.map((card) => {
          const icon = card.querySelector('.meta > .kind-glyph')!.getBoundingClientRect();
          const apps = card.querySelector('.card-apps')!.getBoundingClientRect();
          return { width: icon.width, height: icon.height, gap: apps.left - icon.right };
        }),
      );
      expect(icons).toEqual(slugs.map(() => ({ width: 14, height: 14, gap: 6 })));
    } finally {
      await booted.cleanup();
    }
  });

  test('cards keep their right border when they have a fractional width', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: {
        theme: 'dark',
        layout: { projects: true, working: 'none', terminal: false },
      },
      prepare: seed,
    });
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      await page.addStyleTag({ content: '.projects-stack { padding-right: 12.5px; }' });
      const card = page.locator('.group-block[data-status="now"] .row').nth(1);
      const box = (await card.boundingBox())!;
      expect(box.width % 1).toBe(0.5);

      // Read the painted pixels: a clipped border still has its full box.
      const clip = {
        x: Math.floor(box.x),
        y: Math.floor(box.y),
        width: Math.ceil(box.width) + 2,
        height: Math.ceil(box.height),
      };
      const png = (await page.screenshot({ clip })).toString('base64');
      const painted = await page.evaluate(async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        const middle = Math.floor(image.height / 2);
        const pixel = (x: number, y: number): string =>
          context.getImageData(x, y, 1, 1).data.join();
        return {
          leftBorder: pixel(0, middle),
          surface: pixel(4, middle),
          outside: pixel(image.width - 1, middle),
          rightEdge: [4, 3, 2].map((fromEnd) => pixel(image.width - fromEnd, middle)),
        };
      }, png);
      expect(painted.surface).not.toBe(painted.outside);
      // Clipped, the edge goes straight from the card's surface to the pane's.
      expect(painted.leftBorder).not.toBe(painted.surface);
      expect(painted.rightEdge).toContain(painted.leftBorder);
    } finally {
      await booted.cleanup();
    }
  });

  test('a done card is as high as the others, without a star', async () => {
    test.setTimeout(90_000);
    const booted = await boot('dark');
    const page = booted.window;
    try {
      await page.locator('.group-block[data-status="done"] > .group-header').click();
      const done = page.locator('.group-block[data-status="done"] .row').first();
      await expect(done).toBeVisible();
      await expect(done.locator('.star-toggle')).toHaveCount(0);
      const height = async (card: typeof done) => (await card.boundingBox())!.height;
      expect(await height(done)).toBe(await height(page.locator('.row').first()));
    } finally {
      await booted.cleanup();
    }
  });
});
