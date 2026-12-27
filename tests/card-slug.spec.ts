import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

async function seedItem(root: string, slug: string, header: string, title: string, body = '') {
  const dir = join(root, 'projects', slug.slice(0, 7), slug);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'README.md'),
    `---\ndate: ${slug.slice(0, 10)}\nkind: project\n${header}\n---\n\n# ${title}\n\n## Goal\n\nFixture.\n${body}`,
    'utf8',
  );
}

/** The slug, the dates and the branch of a project are in one tooltip, not on its card. */
test('the tooltip of a card gives its slug, last activity, apps, branch and closing month', async () => {
  const branch = 'work/on-something';
  const booted = await bootApp({
    prepare: async (root) => {
      const timeline = '\n## Timeline\n\n- 2026-06-02 — Moved on.\n';
      await seedItem(
        root,
        '2026-05-27-busy',
        `status: now\nbranch: ${branch}\napps:\n  - alpha\n  - bravo`,
        'Busy',
        timeline,
      );
      const closed = '\n## Timeline\n\n- 2026-07-10 — Closed.\n';
      await seedItem(root, '2026-05-28-over', 'status: done', 'Over', closed);
    },
  });
  try {
    const win = booted.window;
    const card = (title: string) => win.locator('article.row', { hasText: title });
    await expect(card('Sample project')).toHaveAttribute(
      'title',
      'Slug: 2026-04-26-sample\nLast activity: 2026-04-26',
    );
    await expect(card('Busy')).toHaveAttribute(
      'title',
      `Slug: 2026-05-27-busy\nLast activity: 2026-06-02\nApps: alpha, bravo\nBranch: ${branch}`,
    );
    await expect(card('Busy')).not.toContainText(/2026|work/);
    await win.locator('.group-block[data-status="done"] .group-header').click();
    await expect(card('Over')).toHaveAttribute(
      'title',
      'Slug: 2026-05-28-over\nLast activity: 2026-07-10\nClosed: 2026-07',
    );
    await expect(card('Over')).not.toContainText('2026');
  } finally {
    await booted.cleanup();
  }
});

const LONG_SLUG =
  'a-deliberately-overlong-slug-that-no-card-width-can-ever-hope-to-accommodate-in-full';

test('a long slug or branch neither widens nor heightens its card', async () => {
  const booted = await bootApp({
    prepare: (root) =>
      seedItem(root, `2026-04-27-${LONG_SLUG}`, `status: now\nbranch: ${LONG_SLUG}`, 'Long slug'),
  });
  try {
    const card = (title: string) => booted.window.locator('article.row', { hasText: title });
    const [plain, long] = [await card('Sample').boundingBox(), await card('Long').boundingBox()];
    expect({ width: long!.width, height: long!.height }).toEqual({
      width: plain!.width,
      height: plain!.height,
    });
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
 * the inner sized itself to text+gap while the 56px track overflowed it. The CSS now gives the track a fixed
 * width, which feeds that intrinsic calculation; this test pins the
 * rendered result in both themes — track > 0, fill > 0, and the inner
 * actually containing its track — so
 * the bar can never silently die again. Fixture steps are half-resolved so
 * the fill's percentage is non-zero too — the geometry of an empty bar is
 * the degenerate case this guards against.
 */
test('the card step bar renders with a definite track and fill in both themes', async () => {
  const steps = '\n## Steps\n\n- [x] One\n- [ ] Two\n';
  const writeStepsFixture = (root: string) =>
    seedItem(root, '2026-04-28-stepper', 'status: now', 'Steps fixture', steps);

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
        const trackBox = track.getBoundingClientRect();
        return {
          trackWidth: trackBox.width,
          fillWidth: fill.getBoundingClientRect().width,
          innerWidth: inner.getBoundingClientRect().width,
          textLeft: inner.querySelector('.progress-text')!.getBoundingClientRect().left,
          trackRight: trackBox.right,
        };
      });
      expect(widths.trackWidth).toBeGreaterThan(0);
      expect(widths.fillWidth).toBeGreaterThan(0);
      // The inner must contain its own track, and the count must not be painted on it.
      expect(widths.innerWidth).toBeGreaterThanOrEqual(widths.trackWidth);
      expect(widths.textLeft).toBeGreaterThanOrEqual(widths.trackRight);
    } finally {
      await booted.cleanup();
    }
  }
});

/**
 * The meta line never wraps: the app labels give way first, each with an ellipsis,
 * and the step count always stays inside the card. The width is forced with a style:
 * the real pane is never this narrow.
 */
test.describe('the meta line overflow policy', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`a 316px card shortens its app labels and keeps the rest (${theme})`, async () => {
      test.setTimeout(90_000);
      const booted = await bootApp({
        globalConfig: { theme, layout: { projects: true, working: 'code', terminal: false } },
        prepare: async (root) => {
          const apps = (names: string[]) => `apps:\n${names.map((app) => `  - ${app}`).join('\n')}`;
          const many = ['painting-manager', 'conception', 'agentsconf', 'condash'];
          await seedItem(root, '2026-04-29-many', `status: now\n${apps(many)}`, 'Many apps');
          await seedItem(root, '2026-04-28-one', `status: now\n${apps(['condash'])}`, 'One app');
        },
      });
      const page = booted.window;
      try {
        await page.addStyleTag({ content: '.projects-stack .row { width: 316px !important; }' });
        const measure = (title: string) =>
          page.locator('article.row', { hasText: title }).evaluate((card) => {
            const labels = [...card.querySelectorAll<HTMLElement>('.card-app')];
            const right = (selector: string) =>
              card.querySelector(selector)!.getBoundingClientRect().right;
            return {
              texts: labels.map((label) => label.textContent),
              cut: labels.map((label) => label.scrollWidth > label.clientWidth),
              ellipsis: labels.every((label) => {
                const { display, textOverflow } = getComputedStyle(label);
                return display === 'block' && textOverflow === 'ellipsis';
              }),
              overlap: labels.some(
                (label, index) =>
                  index > 0 &&
                  label.getBoundingClientRect().left <
                    labels[index - 1].getBoundingClientRect().right,
              ),
              height: card.getBoundingClientRect().height,
              track: card.querySelector('.progress-track')!.getBoundingClientRect().width,
              free: card.getBoundingClientRect().right - right('.progress-text'),
              labelsBeforeBar: right('.card-apps') < right('.progress-track'),
            };
          });
        const many = await measure('Many apps');
        const one = await measure('One app');
        // Named without the `#` of a reference.
        expect(many.texts).toEqual(['painting-manager', 'conception', 'agentsconf', 'condash']);
        expect(many.cut).toContain(true);
        expect(many.ellipsis).toBe(true);
        expect(one.cut).toEqual([false]);
        for (const card of [many, one]) {
          expect(card.overlap).toBe(false);
          expect(card.track).toBeGreaterThanOrEqual(27.5);
          expect(card.free).toBeGreaterThanOrEqual(9);
          expect(card.labelsBeforeBar).toBe(true);
        }
        expect(many.height).toBe(one.height);
      } finally {
        await booted.cleanup();
      }
    });
  }
});
