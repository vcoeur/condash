import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * The card's slug.
 *
 * Every project card names its item on its meta line, right after the app
 * marks: the dated slug in faint mono — the item's directory name verbatim,
 * prefix included — repeated in the tooltip for a card too narrow to show it
 * all. The `YYYY-MM-DD-` prefix is deliberately *not* stripped: the date is
 * part of the identifier here, not a separate stamp beside it. The default
 * fixture item is `projects/2026-04/2026-04-26-sample/`.
 */
test('a project card shows its dated slug, repeated in the tooltip', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const card = win.locator('article.row').first();
    await expect(card).toBeVisible();

    const slug = card.locator('.slug');
    await expect(slug).toHaveText('2026-04-26-sample');
    await expect(slug).toHaveAttribute('title', 'slug: 2026-04-26-sample');
  } finally {
    await booted.cleanup();
  }
});

/**
 * The last-activity date lives on the meta line, not beside the title. The two
 * are different stamps — the slug's prefix is the item's creation date,
 * `lastDate` is its newest timeline entry — so putting both on the title line
 * would read as one date repeated. (The fixture has no timeline, so its
 * `lastDate` falls back to the slug date; this asserts placement, not the
 * value.)
 */
test('the last-activity date sits on the meta line, not on the title line', async () => {
  const booted = await bootApp();
  try {
    const card = booted.window.locator('article.row').first();
    await expect(card.locator('.title-line .date')).toHaveCount(0);
    await expect(card.locator('.meta .date')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

/**
 * The meta line is pinned to one line (`white-space: nowrap` + ellipsis on the
 * slug, which is the only item allowed to shrink after the spacer yields) so a
 * long slug cannot wrap the line, push the step bar or date off it, nor widen
 * the card. Asserting the CSS declaration would only restate the stylesheet —
 * what matters is the laid-out result, so this measures the rendered boxes:
 * overflowing content (`scrollWidth > clientWidth`) held inside the card's own
 * width, on a single line of text, with the line itself never overflowing the
 * card.
 */
const LONG_SLUG =
  'a-deliberately-overlong-slug-that-no-card-width-can-ever-hope-to-accommodate-in-full';

test('a long slug is clipped to one line instead of wrapping or widening the card', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const dir = join(conceptionDir, 'projects', '2026-04', `2026-04-27-${LONG_SLUG}`);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'README.md'),
        `---\ndate: 2026-04-27\nkind: project\nstatus: now\n---\n\n# Long slug fixture\n\n## Goal\n\nFixture for the slug line's overflow behaviour.\n`,
        'utf8',
      );
    },
  });
  try {
    const win = booted.window;
    const slug = win.locator(`article.row .slug[title="slug: 2026-04-27-${LONG_SLUG}"]`);
    await expect(slug).toBeVisible();

    const box = await slug.evaluate((element) => {
      const card = element.closest('article.row') as HTMLElement;
      const meta = element.closest('.meta') as HTMLElement;
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
      const rect = element.getBoundingClientRect();
      const metaRect = meta.getBoundingClientRect();
      const cardBox = card.getBoundingClientRect();
      return {
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        height: rect.height,
        lineHeight,
        slugRight: rect.right,
        metaRight: metaRect.right,
        cardWidth: cardBox.width,
        cardRight: cardBox.right,
      };
    });

    // Clipped, not wrapped: content wider than the box, box no taller than one
    // line, and the card itself not stretched to fit the slug.
    expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
    expect(box.height).toBeLessThan(box.lineHeight * 1.6);
    expect(box.clientWidth).toBeLessThanOrEqual(box.cardWidth);
    // The meta line never overflows the card: the slug ellipsises (and the
    // spacer yields first) rather than pushing the step bar / date off the
    // right edge.
    expect(box.slugRight).toBeLessThanOrEqual(box.metaRight);
    expect(box.metaRight).toBeLessThanOrEqual(box.cardRight);
  } finally {
    await booted.cleanup();
  }
});

/**
 * The meta line's step-progress bar keeps definite geometry.
 *
 * The track is an empty element (its fill child is absolutely positioned),
 * so its content-based size is 0: a percentage width resolved against the
 * content-sized `.step-progress-inner` and cycled to 0, and a flex basis on
 * the track was ignored when the inner computed its own intrinsic width —
 * the inner sized itself to text+gap while the 56px track overflowed it and
 * the date painted on top of the bar. The CSS now gives the track a fixed
 * width, which feeds that intrinsic calculation; this test pins the
 * rendered result in both themes — track > 0, fill > 0, and the inner
 * actually containing its track (the date never painting on the bar) — so
 * the bar can never silently die again. Fixture steps are half-resolved so
 * the fill's percentage is non-zero too — the geometry of an empty bar is
 * the degenerate case this guards against.
 */
test('the card step bar renders with a definite track and fill in both themes', async () => {
  const writeStepsFixture = async (conceptionDir: string): Promise<void> => {
    const dir = join(conceptionDir, 'projects', '2026-04', '2026-04-28-stepper');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: 2026-04-28\nkind: project\nstatus: now\n---\n\n# Steps fixture\n\n## Goal\n\nFixture for the meta line's step-progress bar.\n\n## Steps\n\n- [x] One\n- [ ] Two\n`,
      'utf8',
    );
  };

  for (const theme of ['dark', 'light'] as const) {
    const booted = await bootApp({ globalConfig: { theme }, prepare: writeStepsFixture });
    try {
      const win = booted.window;
      const card = win.locator('article.row', {
        has: win.locator('.title-text', { hasText: 'Steps fixture' }),
      });
      await expect(card).toBeVisible();
      const widths = await card.locator('.step-progress-inner').evaluate((inner) => {
        const track = inner.querySelector<HTMLElement>('.progress-track')!;
        const fill = track.querySelector<HTMLElement>('.progress-fill')!;
        const date = inner.closest('.meta')!.querySelector<HTMLElement>('.meta-icon.date')!;
        const trackBox = track.getBoundingClientRect();
        return {
          trackWidth: trackBox.width,
          fillWidth: fill.getBoundingClientRect().width,
          innerWidth: inner.getBoundingClientRect().width,
          // The date's negative margin pulls its box left; the rect already
          // reflects that, so a plain left-edge compare is exact.
          dateLeft: date.getBoundingClientRect().left,
          trackRight: trackBox.right,
        };
      });
      expect(widths.trackWidth).toBeGreaterThan(0);
      expect(widths.fillWidth).toBeGreaterThan(0);
      // The inner must contain its own track: an inner that sizes to
      // text+gap while the track overflows it lets the date paint on top
      // of the bar (the failure mode the flex-basis attempt produced).
      expect(widths.innerWidth).toBeGreaterThanOrEqual(widths.trackWidth);
      expect(widths.dateLeft).toBeGreaterThanOrEqual(widths.trackRight);
    } finally {
      await booted.cleanup();
    }
  }
});

/**
 * The meta line's overflow policy, as rendered.
 *
 * The line collapses in one stated order (see `.meta` in projects-pane.css):
 * slug and branch ellipsis away first, then the app dot-marks clip (their
 * container shrinks; the marks never squeeze), then the step bar gives way
 * to its floors, and the flex-none date / month / count hold the tail. Two
 * review rounds watched the earlier "every participant flex-none except the
 * slug" line paint its date past the card's edge under exactly this shape —
 * 2 app marks + a long slug + a branch — so this pins the measured result:
 * on a 316px card the date still ends inside the card, the marks clip
 * instead of overlapping, the bar holds at least its 28px floor, and the
 * line's own `overflow: hidden` (asserted, and the mechanism behind "nothing
 * ever paints past the card edge") bounds every case including the extreme
 * widths where even the flex-none tail can no longer fit.
 *
 * The 316px width is forced with a style injection: the real pane lays cards
 * out at the window's width, so the pressure case has to be manufactured —
 * same trick the drag ghost uses (ghost.style.width in cards.tsx), not an
 * app-code change.
 */
const OVERFLOW_SLUG = LONG_SLUG;

const seedOverflowFixtures = async (conceptionDir: string): Promise<void> => {
  const fixtures: Array<{
    slug: string;
    title: string;
    apps: string[];
    branch: string;
    timeline?: string;
  }> = [
    {
      slug: `2026-04-29-${OVERFLOW_SLUG}`,
      title: 'Overflow fixture',
      apps: ['condash', 'vcoeur'],
      branch: 'work/meta-overflow-policy',
    },
    {
      slug: '2026-04-29-three-apps-and-a-fairly-long-slug-tail',
      title: 'Three apps fixture',
      apps: ['condash', 'vcoeur', 'knoten'],
      branch: 'work/meta-overflow-policy',
    },
    {
      slug: '2026-04-28-done-row-with-two-apps',
      title: 'Done overflow fixture',
      apps: ['condash', 'vcoeur'],
      branch: 'work/meta-overflow-policy',
      timeline: '\n## Timeline\n\n- 2026-04-28 — Closed.\n',
    },
  ];
  for (const fixture of fixtures) {
    const dir = join(conceptionDir, 'projects', '2026-04', fixture.slug);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: ${fixture.slug.slice(0, 10)}\nkind: project\nstatus: ${
        fixture.timeline ? 'done' : 'now'
      }\napps:\n${fixture.apps.map((app) => `  - ${app}`).join('\n')}\nbranch: ${fixture.branch}\n---\n\n# ${
        fixture.title
      }\n\n## Goal\n\nFixture for the meta line's overflow policy.\n${fixture.timeline ?? ''}`,
      'utf8',
    );
  }
};

test.describe('the meta line overflow policy', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`a 316px card collapses its meta line in the stated order (${theme})`, async () => {
      test.setTimeout(90_000);
      const booted = await bootApp({
        globalConfig: { theme, layout: { projects: true, working: 'code', terminal: false } },
        prepare: seedOverflowFixtures,
      });
      const page = booted.window;
      try {
        await page.waitForSelector('.projects-stack .row', { timeout: 30_000 });
        // `done` is collapsed by default today; toggle only if it actually is.
        const done = page.locator('.projects-stack > .group-block[data-status="done"]');
        if (await done.evaluate((el) => el.classList.contains('collapsed'))) {
          await done.locator('> .group-header').click();
        }
        await page.waitForSelector('.group-block[data-status="done"] .row', { timeout: 10_000 });
        await page.addStyleTag({ content: '.projects-stack .row { width: 316px !important; }' });

        const measure = (title: string | RegExp) =>
          page
            .locator('article.row', { has: page.locator('.title-text', { hasText: title }) })
            .evaluate((card) => {
              const cardStyle = getComputedStyle(card);
              const cardContentRight =
                card.getBoundingClientRect().right -
                parseFloat(cardStyle.paddingRight) -
                parseFloat(cardStyle.borderRightWidth);
              const meta = card.querySelector<HTMLElement>('.meta')!;
              const metaStyle = getComputedStyle(meta);
              const apps = meta.querySelector<HTMLElement>('.meta-apps');
              const marks = apps ? Array.from(apps.querySelectorAll<HTMLElement>('.app-mark')) : [];
              const markRects = marks.map((mark) => {
                const box = mark.getBoundingClientRect();
                return { left: box.left, right: box.right };
              });
              const track = meta.querySelector('.progress-track');
              const month = meta.querySelector<HTMLElement>('.meta-icon.month');
              const date = meta.querySelector<HTMLElement>('.meta-icon.date');
              // A meta-icon's border box overhangs its margin box by its own
              // 4px transparent padding (margin: -2px -4px), so the box right
              // edge can legally sit past the clip edge by exactly that
              // padding — the painted tail is the box minus it.
              const visibleRight = (icon: HTMLElement): number =>
                icon.getBoundingClientRect().right -
                parseFloat(getComputedStyle(icon).paddingRight);
              return {
                cardContentRight,
                metaRight: meta.getBoundingClientRect().right,
                metaOverflowX: metaStyle.overflowX,
                dateRight: date ? visibleRight(date) : null,
                appsOverflowX: apps ? getComputedStyle(apps).overflowX : null,
                appsScrollWidth: apps ? apps.scrollWidth : null,
                appsClientWidth: apps ? apps.clientWidth : null,
                markRects,
                trackWidth: track ? track.getBoundingClientRect().width : null,
                monthRight: month ? visibleRight(month) : null,
              };
            });

        // Case 1 — 2 app marks + long slug + branch: the shape two review
        // rounds saw paint its date past the card's edge.
        const twoApps = await measure(/^Overflow fixture$/);
        expect(twoApps.metaOverflowX).toBe('hidden');
        expect(twoApps.metaRight).toBeLessThanOrEqual(twoApps.cardContentRight + 0.5);
        expect(twoApps.dateRight).not.toBeNull();
        expect(twoApps.dateRight!).toBeLessThanOrEqual(twoApps.cardContentRight + 0.5);
        expect(twoApps.appsOverflowX).toBe('hidden');
        // The marks genuinely yielded: the container clips content it cannot
        // show, and no mark overlaps its neighbour.
        expect(twoApps.appsScrollWidth!).toBeGreaterThan(twoApps.appsClientWidth!);
        for (let i = 1; i < twoApps.markRects.length; i++) {
          expect(twoApps.markRects[i].left).toBeGreaterThanOrEqual(
            twoApps.markRects[i - 1].right - 0.5,
          );
        }
        // The bar yields third: still present, never below its 28px floor.
        expect(twoApps.trackWidth).not.toBeNull();
        expect(twoApps.trackWidth!).toBeGreaterThanOrEqual(27.5);

        // Case 2 — 3 app marks: more pressure on the same line, same policy.
        const threeApps = await measure(/^Three apps fixture$/);
        expect(threeApps.metaOverflowX).toBe('hidden');
        expect(threeApps.metaRight).toBeLessThanOrEqual(threeApps.cardContentRight + 0.5);
        expect(threeApps.dateRight).not.toBeNull();
        expect(threeApps.dateRight!).toBeLessThanOrEqual(threeApps.cardContentRight + 0.5);
        expect(threeApps.appsOverflowX).toBe('hidden');
        for (let i = 1; i < threeApps.markRects.length; i++) {
          expect(threeApps.markRects[i].left).toBeGreaterThanOrEqual(
            threeApps.markRects[i - 1].right - 0.5,
          );
        }
        if (threeApps.trackWidth !== null) {
          expect(threeApps.trackWidth).toBeGreaterThanOrEqual(27.5);
        }

        // Case 3 — a done row with its month label: both flex-none tails hold
        // inside the card.
        const doneRow = await measure(/^Done overflow fixture$/);
        expect(doneRow.metaOverflowX).toBe('hidden');
        expect(doneRow.metaRight).toBeLessThanOrEqual(doneRow.cardContentRight + 0.5);
        expect(doneRow.dateRight).not.toBeNull();
        expect(doneRow.dateRight!).toBeLessThanOrEqual(doneRow.cardContentRight + 0.5);
        expect(doneRow.monthRight).not.toBeNull();
        expect(doneRow.monthRight!).toBeLessThanOrEqual(doneRow.cardContentRight + 0.5);
        if (doneRow.trackWidth !== null) {
          expect(doneRow.trackWidth).toBeGreaterThanOrEqual(27.5);
        }
      } finally {
        await booted.cleanup();
      }
    });
  }
});
