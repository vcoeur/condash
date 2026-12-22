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
