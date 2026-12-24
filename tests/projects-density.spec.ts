import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * The Projects pane's spacing contract, as rendered.
 *
 * This exists because the pane's spacing is reasoned about in prose. The rules
 * carry long comments asserting geometry ("a single dim line", "the row floors
 * at 20px on the star's box"), and those numbers are load-bearing —
 * they are the argument for why each value is what it is. Prose cannot be
 * wrong loudly: two review rounds found comments that had drifted from the CSS
 * they sat above, including one that stated an asymmetry backwards and one that
 * attributed a height to a border the rule had removed.
 *
 * Three things here are invisible to a reader of the CSS alone, and are what
 * this spec is really guarding:
 *
 *   - `.projects-stack` has no flex gap, so a section's margin is the whole
 *     distance to the one above it. A gap added back would silently inflate
 *     every margin in the stack.
 *   - The work-on control does not take the 26px box `.row .row-action`
 *     declares — `.action-dropdown-button.row-action.work-on` resets it to
 *     `width/height: auto` at higher specificity — so its height comes from its
 *     own padding, and the title line's real floor is the star's 20px box.
 *   - The column count is `cardMinWidth.projects` reaching `.card-grid` through
 *     two CSS variables; any broken hop leaves the setting silently inert.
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
    // The `Closed.` timeline entry is what stamps a done item's close date —
    // the source of the card's right-aligned month label (`closedAt` →
    // `doneMonth`) — so it belongs only on the done items — on a live one it
    // is incoherent.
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

/** Adds a card whose parent is done, so it wears the `done` pill. */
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

/** Rendered column count of the NOW section's card grid. */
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
          // One column at this window width.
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
          workOnHeight: card
            ? round(
                rect(card.querySelector('.title-actions .action-dropdown-button.row-action')!)
                  .height,
              )
            : null,
        };
      });

      expect(geometry.laneOrder).toEqual(['now', 'review', 'later:empty', 'backlog:empty', 'done']);
      expect(geometry.emptyLaneHasPanelAbove).toBe(true);
      expect(geometry.emptyLaneHasPanelBelow).toBe(true);
      expect(geometry.cardCount).toBe(3);
      expect(geometry.cardsShareAColumn).toBe(true);

      // Cards are separate boxes 12px apart; two sections that both show cards
      // sit further from each other.
      expect(geometry.cardGap).toBe(12);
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

      // The title line floors on the title's line box — the star's 20px
      // box and the work-on control are both at or under it, so trimming
      // either control further would only cost hit area, not height.
      expect(geometry.titleLineHeight).toBe(geometry.titleTextHeight);
      expect(geometry.starBox).toBe(20);
      expect(geometry.starBox).toBeLessThanOrEqual(geometry.titleLineHeight);
      expect(geometry.workOnHeight).toBeLessThan(geometry.titleLineHeight);
    } finally {
      await booted.cleanup();
    }
  });

  test('cards split into columns when the pane is wide enough, keyed on cardMinWidth.projects', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
      prepare: seed,
    });
    const page = booted.window;
    try {
      await page.setViewportSize({ width: 900, height: 900 });
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      expect(await nowColumns(page)).toBe(1);

      await page.setViewportSize({ width: 1600, height: 900 });
      await expect.poll(() => nowColumns(page)).toBe(2);
      // Side by side, and 12px apart horizontally too.
      const columnGap = await page.evaluate(() => {
        const [first, second] = Array.from(
          document.querySelectorAll('.group-block[data-status="now"] .row'),
        ).map((card) => card.getBoundingClientRect());
        return { x: Math.round(second.left - first.right), y: second.top - first.top };
      });
      expect(columnGap).toEqual({ x: 12, y: 0 });

      // A taller card (an opened fold) leaves its row neighbour at its own height.
      const cards = page.locator('.group-block[data-status="now"] .row');
      const before = (await cards.nth(1).boundingBox())!.height;
      await cards.nth(0).evaluate((card) => {
        card.style.minHeight = '300px';
      });
      expect((await cards.nth(1).boundingBox())!.height).toBe(before);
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
        await expect(card.locator('.rel-status-pill')).toHaveText('done', { timeout: 30_000 });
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
            const result = {
              surface,
              ground: contrast(
                surface,
                getComputedStyle(document.querySelector('.projects-stack')!).backgroundColor,
              ),
              body: against('--text-body'),
              muted: against('--text-muted'),
              faint: against('--text-faint'),
              donePill: contrast(
                getComputedStyle(card.querySelector('.rel-status-pill')!).color,
                surface,
              ),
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
          expect(state.donePill).toBeGreaterThanOrEqual(3);
        }
      } finally {
        await booted.cleanup();
      }
    });
  }

  test('a smaller cardMinWidth.projects yields more columns at the same width', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: {
        layout: { projects: true, working: 'none', terminal: false },
        cardMinWidth: { projects: 400 },
      },
      prepare: seed,
    });
    const page = booted.window;
    try {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      await expect.poll(() => nowColumns(page)).toBe(3);
    } finally {
      await booted.cleanup();
    }
  });

  test('the meta line stays inside the card at the narrowest pane width', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: {
        layout: { projects: true, working: 'none', terminal: false },
        cardMinWidth: { projects: 240 },
      },
      prepare: seed,
    });
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      // Just over two 240px columns: the narrowest a grid cell gets here.
      await page.setViewportSize({ width: 590, height: 900 });
      await expect.poll(() => nowColumns(page)).toBe(2);
      const overflowing = await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('.row')).filter((card) => {
            const date = card.querySelector('.meta .date')!.getBoundingClientRect();
            const track = card.querySelector('.progress-track')!.getBoundingClientRect();
            return date.right > card.getBoundingClientRect().right || track.width < 28;
          }).length,
      );
      expect(overflowing).toBe(0);
    } finally {
      await booted.cleanup();
    }
  });

  test('the last column keeps its right border when cards have a fractional width', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: {
        theme: 'dark',
        layout: { projects: true, working: 'none', terminal: false },
        cardMinWidth: { projects: 360 },
      },
      prepare: seed,
    });
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      const chrome = await page.evaluate(
        () =>
          window.innerWidth -
          document.querySelector('.projects-pane')!.getBoundingClientRect().width,
      );
      await page.setViewportSize({ width: 765 + chrome, height: 900 });
      await expect.poll(() => nowColumns(page)).toBe(2);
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
          surface: pixel(4, middle),
          outside: pixel(image.width - 1, middle),
          rightEdge: [4, 3, 2].map((fromEnd) => pixel(image.width - fromEnd, middle)),
        };
      }, png);
      expect(painted.surface).not.toBe(painted.outside);
      // Clipped, the edge goes straight from the card's surface to the pane's.
      expect(
        painted.rightEdge.filter((color) => ![painted.surface, painted.outside].includes(color)),
      ).toHaveLength(1);
    } finally {
      await booted.cleanup();
    }
  });

  test('a branch or app list too long for the meta line ends in an ellipsis', async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
      prepare: async (conceptionDir) => {
        const dir = join(conceptionDir, 'projects', '2026-08', '2026-08-26-long-branch');
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, 'README.md'),
          `---\ndate: 2026-08-26\nkind: project\nstatus: now\nbranch: consolidate-the-divergent-settings-loaders-again\napps:\n  - condash\n  - conception\n  - agentsconf\n---\n\n# Long branch\n`,
          'utf8',
        );
      },
    });
    const page = booted.window;
    try {
      await page.setViewportSize({ width: 556, height: 900 });
      const card = page.locator('.row', { hasText: 'Long branch' });
      for (const part of ['.meta-icon.branch', '.meta-apps']) {
        // `text-overflow` draws nothing in a flex container, whatever it declares.
        const cut = await card.locator(part).evaluate((el) => ({
          truncated: el.scrollWidth > el.clientWidth,
          display: getComputedStyle(el).display,
          textOverflow: getComputedStyle(el).textOverflow,
        }));
        expect(cut).toEqual({ truncated: true, display: 'block', textOverflow: 'ellipsis' });
      }
    } finally {
      await booted.cleanup();
    }
  });

  test('Done rows carry their close month as a right-aligned label', async () => {
    test.setTimeout(90_000);
    const booted = await boot('dark');
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      // `done` is collapsed by default today; toggle only if it actually is, so
      // a change to that default cannot turn this into a collapse.
      const done = page.locator('.projects-stack > .group-block[data-status="done"]');
      if (await done.evaluate((el) => el.classList.contains('collapsed'))) {
        await done.locator('> .group-header').click();
      }
      await page.waitForSelector('.group-block[data-status="done"] .row', { timeout: 10_000 });

      const months = await page.evaluate(() => {
        const rect = (el: Element): DOMRect => el.getBoundingClientRect();
        const section = document.querySelector(
          '.projects-stack > .group-block[data-status="done"]',
        )!;
        const rows = Array.from(section.querySelectorAll('.row'));
        return rows.map((row) => {
          const label = row.querySelector<HTMLElement>('.meta .month')!;
          // The month label is a right-aligned tail of the meta line: it must
          // sit at the row's right edge, after every other meta item.
          const rowBox = rect(row);
          const labelBox = rect(label);
          return {
            text: label.textContent ?? '',
            // Within the card's own right padding and border.
            atRightEdge: Math.abs(labelBox.right - rowBox.right) < 8,
            afterDate: labelBox.left > rect(row.querySelector('.meta .date')!).right,
          };
        });
      });

      // Newest close first (slug-descending order), each labelled with its own
      // close month — the subgroup chrome demoted to the one row that knows it.
      expect(months.map((m) => m.text)).toEqual(['2026-07', '2026-06']);
      for (const m of months) {
        expect(m.atRightEdge).toBe(true);
        expect(m.afterDate).toBe(true);
      }
    } finally {
      await booted.cleanup();
    }
  });

  test('a done card floors its title line on the Link button instead of the star', async () => {
    test.setTimeout(90_000);
    const booted = await boot('dark');
    const page = booted.window;
    try {
      await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
      const done = page.locator('.projects-stack > .group-block[data-status="done"]');
      if (await done.evaluate((el) => el.classList.contains('collapsed'))) {
        await done.locator('> .group-header').click();
      }
      await page.waitForSelector('.group-block[data-status="done"] .row', { timeout: 10_000 });

      const doneCard = await page.evaluate(() => {
        const round = (n: number): number => Math.round(n);
        const rect = (el: Element): DOMRect => el.getBoundingClientRect();
        const card = document.querySelector('.group-block[data-status="done"] .row')!;
        return {
          hasStar: card.querySelector('.star-toggle') !== null,
          titleLine: round(rect(card.querySelector('.title-line')!).height),
          titleText: round(rect(card.querySelector('.title')!).height),
          link: round(rect(card.querySelector('.link-button')!).height),
          workOn: round(
            rect(card.querySelector('.title-actions .action-dropdown-button.row-action')!).height,
          ),
        };
      });

      // The CSS justifies the work-on control's padding partly by "a done card
      // renders no star, so there the floor is the 19px Link button and this
      // control matches it exactly". That is a relationship, so assert the
      // relationship — a change to the Link button's padding or font would
      // otherwise leave that sentence quietly false. The title line itself
      // floors on the title's line box now, not on either control.
      expect(doneCard.hasStar).toBe(false);
      expect(doneCard.workOn).toBe(doneCard.link);
      expect(doneCard.titleLine).toBe(doneCard.titleText);
    } finally {
      await booted.cleanup();
    }
  });
});
