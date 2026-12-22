import { test, expect } from '@playwright/test';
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
 *   - `.projects-stack` is a flex column with `gap: 8px`, and a flex gap ADDS to
 *     a margin. Every margin in the section stack therefore renders 8px larger
 *     than it reads, which is why the 28px section margin produces a 36px gap.
 *   - The work-on control does not take the 26px box `.row .row-action`
 *     declares — `.action-dropdown-button.row-action.work-on` resets it to
 *     `width/height: auto` at higher specificity — so its height comes from its
 *     own padding, and the title line's real floor is the star's 20px box.
 *   - The grouped-list rows are contiguous: the hairline that divides two rows
 *     is a border-top, not a gap, so `cardGap` must be 0.
 *
 * **Assert rendered distances, never declarations.** A `marginTop` readback is
 * blind to the one failure mode this file exists for — a container gap silently
 * adding to the margin — so every distance below is measured between two
 * rectangles. There are exactly two exceptions, the stack's own `gap` and the
 * section `margin-top`, asserted as declarations *because* they are the shared
 * premise of all those comments: pinning only the sums would let someone
 * rebalance gap against margin and leave every number in the prose false while
 * the suite stayed green.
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

const boot = (theme: 'dark') =>
  bootApp({
    globalConfig: { theme, layout: { projects: true, working: 'code', terminal: false } },
    prepare: seed,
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

        // Mirrors the CSS selector, which excludes `now` from the empty-lane
        // margin. This fixture always has cards in `now`, so the exclusion
        // never fires here — the mirror keeps the predicate correct, it does
        // not cover that branch, which stays untested.
        const isEmptyLane = (el: Element): boolean =>
          el.getAttribute('data-empty') === 'true' && el.getAttribute('data-status') !== 'now';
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
          // One column at this window width, and the rows are contiguous —
          // the hairline that divides them is a border-top, not a gap.
          cardsShareAColumn:
            cards.length > 1 ? round(rect(cards[0]).left) === round(rect(cards[1]).left) : null,
          sectionGap: gapBetween(now, at('review')),
          // The `:not(:first-child)` half of the section-margin selector: the
          // top section sits flush to the stack, carrying no margin of its own.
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
          // Asserted directly, not inferred: this is the premise every spacing
          // comment in the pane is written against.
          stackRowGap: getComputedStyle(stack).rowGap,
          sectionMarginTop: getComputedStyle(at('review')).marginTop,
          emptyLaneBorder: firstEmpty ? getComputedStyle(firstEmpty).borderTopWidth : null,
          emptyLaneBackground: firstEmpty ? getComputedStyle(firstEmpty).backgroundColor : null,
          // The section is a plain typographic block — no box chrome anywhere.
          sectionBorderWidth: getComputedStyle(now).borderTopWidth,
          sectionRadius: getComputedStyle(now).borderTopLeftRadius,
          // The row's status edge and its divider hairline. The FIRST row in a
          // section carries no divider (the sticky header's rule is the
          // boundary there); every later row opens with one.
          cardLeftBorderWidth: card ? getComputedStyle(card).borderLeftWidth : null,
          cardTopBorderWidth: card ? getComputedStyle(card).borderTopWidth : null,
          secondRowTopBorderWidth:
            cards.length > 1 ? getComputedStyle(cards[1]).borderTopWidth : null,
          cardRadius: card ? getComputedStyle(card).borderTopLeftRadius : null,
          headerRule: getComputedStyle(now.querySelector('.group-header')!).borderBottomWidth,
          titleLineHeight: card ? round(rect(card.querySelector('.title-line')!).height) : null,
          titleTextHeight: card ? round(rect(card.querySelector('.title-text')!).height) : null,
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

      // The premise, pinned on its own so the sums below cannot be rebalanced
      // against it while every comment naming 8px / 28px quietly goes false.
      expect(geometry.stackRowGap).toBe('8px');
      expect(geometry.sectionMarginTop).toBe('28px');

      // Rows are contiguous (hairline-divided, gap 0); sections are an order
      // further apart. The 36px is that 28px margin plus the stack's 8px gap.
      expect(geometry.cardGap).toBe(0);
      expect(geometry.sectionGap).toBe(36);
      expect(geometry.sectionGap).toBeGreaterThan(0);

      // An empty lane floats between two sections rather than reading as the
      // footer of the one above it: symmetric, never flush.
      expect(geometry.aboveEmptyLane).toBe(36);
      expect(geometry.belowEmptyLane).toBe(36);
      expect(geometry.betweenEmptyLanes).toBe(36);
      // "Empty sections collapse to a single dim line" — a line, not a panel.
      expect(geometry.emptyLaneHeight).toBeLessThan(30);
      // The first section carries no margin of its own.
      expect(geometry.topSectionOffset).toBe(0);
      expect(geometry.emptyLaneBorder).toBe('0px');
      expect(geometry.emptyLaneBackground).toBe('rgba(0, 0, 0, 0)');

      // The section carries no box chrome of its own (the boxes-in-boxes the
      // redesign removed); the row carries the status edge and the divider —
      // on later rows only, since the sticky header's rule already bounds the
      // first.
      expect(geometry.sectionBorderWidth).toBe('0px');
      expect(geometry.cardLeftBorderWidth).toBe('3px');
      expect(geometry.cardTopBorderWidth).toBe('0px');
      expect(geometry.secondRowTopBorderWidth).toBe('1px');
      expect(geometry.cardRadius).toBe('0px');
      // The sticky header's hairline, the one drawn edge a section owns.
      expect(geometry.headerRule).toBe('1px');

      // The title line floors on the serif title's line box — the star's 20px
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
            atRightEdge: Math.abs(labelBox.right - rowBox.right) < 2,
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
          titleText: round(rect(card.querySelector('.title-text')!).height),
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
      // floors on the serif title's line box now, not on either control.
      expect(doneCard.hasStar).toBe(false);
      expect(doneCard.workOn).toBe(doneCard.link);
      expect(doneCard.titleLine).toBe(doneCard.titleText);
    } finally {
      await booted.cleanup();
    }
  });
});
