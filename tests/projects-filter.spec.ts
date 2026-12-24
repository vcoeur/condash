import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * The Projects-pane search + filter bar, end to end through the real UI.
 *
 * Three predicates — README search (a main-process query over the search
 * index, answered as matched paths), starred-only, and an apps multiselect —
 * AND together and narrow the cards in place. Under an active filter every
 * section stays (an empty one as its empty header, which is also a drop lane),
 * and one that has matches is forced open even when collapsed by default
 * (`backlog`, `done`), so a match is never behind a fold — and its header stops
 * being a toggle, so a click cannot persist a fold the user cannot see. Worth an
 * app-level spec because every one of those crosses a boundary a unit test
 * can't see: the IPC round-trip and its debounce, the star store's signal, the
 * force-open of collapsed sections, and the portal'd apps menu.
 *
 * Fixture: the default `2026-04-26-sample` (now, no apps) plus four items —
 * a `now` item on `#nodum` whose README says "orchid", a `later` item on
 * `#condash` that says "orchid", a `backlog` item on `#condash` (no orchid),
 * and a `done` item on `#condash` + `#nodum` that says "orchid".
 */
const prepare = async (conceptionDir: string): Promise<void> => {
  const seed = async (slug: string, body: string): Promise<void> => {
    const dir = join(conceptionDir, 'projects', slug.slice(0, 7), slug);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'README.md'), body, 'utf8');
  };
  await seed(
    '2026-04-20-nodum-now',
    `---\ndate: 2026-04-20\nkind: incident\nstatus: now\napps:\n  - nodum\n---\n\n# Nodum now\n\n## Goal\n\nAn orchid in the goal.\n`,
  );
  await seed(
    '2026-04-21-condash-later',
    `---\ndate: 2026-04-21\nkind: project\nstatus: later\napps:\n  - condash\n---\n\n# Condash later\n\n## Goal\n\nAnother orchid.\n`,
  );
  await seed(
    '2026-04-22-condash-backlog',
    `---\ndate: 2026-04-22\nkind: project\nstatus: backlog\napps:\n  - condash\n---\n\n# Condash backlog\n\n## Goal\n\nNo flower here.\n`,
  );
  await seed(
    '2026-04-23-both-done',
    `---\ndate: 2026-04-23\nkind: project\nstatus: done\napps:\n  - condash\n  - nodum\n---\n\n# Both done\n\n## Goal\n\nA closed orchid.\n\n## Timeline\n\n- 2026-04-23 — Closed.\n`,
  );
};

/** Titles of every visible card, in DOM order. */
const visibleTitles = (win: Page) => win.locator('article.row .title-text');

test('the README search narrows the cards and forces matching sections open, keeping empty ones as lanes', async () => {
  const booted = await bootApp({ prepare });
  try {
    const win = booted.window;
    // Idle: five cards exist, but backlog and done start collapsed, so only the
    // now + later cards are laid out; every section header is present.
    await expect(visibleTitles(win)).toHaveText(['Sample project', 'Nodum now', 'Condash later']);
    const review = win.locator('.projects-stack > .group-block[data-status="review"]');
    const done = win.locator('.projects-stack > .group-block[data-status="done"]');
    await expect(review).toBeVisible();
    await expect(done).toHaveClass(/collapsed/);

    // One character is below the search floor: nothing filters, no count.
    await win.fill('.projects-filter-input', 'o');
    await expect(win.locator('.projects-filter-count')).toBeHidden();
    await expect(visibleTitles(win)).toHaveText(['Sample project', 'Nodum now', 'Condash later']);

    await win.fill('.projects-filter-input', 'orchid');
    // The done match is inside a collapsed-by-default section — forced open by
    // the active filter, its card becomes visible. Empty sections stay as their
    // empty headers (they are the drop lanes a card drag needs).
    await expect(visibleTitles(win)).toHaveText(['Nodum now', 'Condash later', 'Both done']);
    await expect(review).toBeVisible();
    await expect(review).toHaveAttribute('data-empty', 'true');
    await expect(win.locator('.projects-filter-count')).toHaveText('3 of 5');

    // The forced-open done header is not a toggle for the duration: clicking it
    // neither closes the section nor persists a collapsed state.
    await expect(done.locator('> .group-header')).toHaveAttribute(
      'title',
      'Held open by the filter',
    );
    await done.locator('> .group-header').click();
    await expect(visibleTitles(win)).toHaveText(['Nodum now', 'Condash later', 'Both done']);
    expect(
      await win.evaluate(() => window.localStorage.getItem('condash:projects:section-collapse')),
    ).toBeNull();

    // A query nothing matches: empty state, sections still present.
    await win.fill('.projects-filter-input', 'zzznomatch');
    await expect(win.locator('.projects-filter-empty')).toBeVisible();
    await expect(win.locator('article.row')).toHaveCount(0);
    await expect(win.locator('.projects-filter-count')).toHaveText('0 of 5');
    await expect(review).toBeVisible();

    // Esc in the field clears the query only; everything comes back and the
    // default folds are restored (done collapsed again, exactly as before).
    await win.press('.projects-filter-input', 'Escape');
    await expect(win.locator('.projects-filter-input')).toHaveValue('');
    await expect(visibleTitles(win)).toHaveText(['Sample project', 'Nodum now', 'Condash later']);
    await expect(win.locator('.projects-filter-count')).toBeHidden();
    await expect(done).toHaveClass(/collapsed/);
  } finally {
    await booted.cleanup();
  }
});

test('the starred toggle keeps only starred cards and combines with the search', async () => {
  // The `backlog` item stands in for the collapsed-section case: a done item
  // cannot be starred (the set is pruned of done slugs on every read), so
  // `backlog` is the only default-collapsed section a star can reach.
  const booted = await bootApp({
    prepare,
    extraConfig: { starredProjects: ['2026-04-26-sample', '2026-04-22-condash-backlog'] },
  });
  try {
    const win = booted.window;
    const starred = win.locator('.projects-filter-starred');
    await starred.click();
    await expect(starred).toHaveAttribute('aria-pressed', 'true');
    // Both starred cards, the backlog one pulled out of its fold.
    await expect(visibleTitles(win)).toHaveText(['Sample project', 'Condash backlog']);
    await expect(win.locator('.projects-filter-count')).toHaveText('2 of 5');

    // AND with the search: only the starred item whose README says flower.
    await win.fill('.projects-filter-input', 'flower');
    await expect(visibleTitles(win)).toHaveText(['Condash backlog']);

    // Clear filters resets every control at once.
    await win.click('.projects-filter-reset');
    await expect(starred).toHaveAttribute('aria-pressed', 'false');
    await expect(win.locator('.projects-filter-input')).toHaveValue('');
    await expect(visibleTitles(win)).toHaveText(['Sample project', 'Nodum now', 'Condash later']);
  } finally {
    await booted.cleanup();
  }
});

test('the apps multiselect is any-of, keeps its menu open across toggles and reports its count', async () => {
  const booted = await bootApp({ prepare });
  try {
    const win = booted.window;
    await win.click('.projects-filter-apps');
    const menu = win.locator('.projects-filter-apps-menu');
    await expect(menu).toBeVisible();
    // A real portal: out of the pane's subtree, fixed, and actually painted
    // (a probe just inside its corner hits it) — `toBeVisible` alone would
    // pass for a menu clipped by a `contain: layout paint` ancestor.
    const paint = await menu.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const probe = document.elementFromPoint(rect.left + 10, rect.top + 4);
      return {
        escaped: !el.closest('.projects-pane'),
        position: getComputedStyle(el).position,
        hit: el === probe || el.contains(probe as Node),
        background: getComputedStyle(el).backgroundColor,
      };
    });
    expect(paint.escaped).toBe(true);
    expect(paint.position).toBe('fixed');
    expect(paint.hit).toBe(true);
    expect(paint.background).not.toBe('rgba(0, 0, 0, 0)');
    // Options are the handles the list mentions, sorted, one each.
    await expect(menu.locator('.projects-filter-apps-option')).toHaveText(['#condash', '#nodum']);

    await menu
      .locator('.projects-filter-apps-option', { hasText: '#nodum' })
      .locator('input')
      .check();
    // The menu stays open (a multiselect that closes per click is unusable),
    // the trigger shows the count, and the cards narrow to nodum items —
    // including the done one, forced out of its fold.
    await expect(menu).toBeVisible();
    await expect(win.locator('.projects-filter-apps .projects-filter-chip-count')).toHaveText('1');
    await expect(visibleTitles(win)).toHaveText(['Nodum now', 'Both done']);

    // Any-of: adding condash widens the result, it does not intersect.
    await menu
      .locator('.projects-filter-apps-option', { hasText: '#condash' })
      .locator('input')
      .check();
    await expect(win.locator('.projects-filter-apps .projects-filter-chip-count')).toHaveText('2');
    await expect(visibleTitles(win)).toHaveText([
      'Nodum now',
      'Condash later',
      'Condash backlog',
      'Both done',
    ]);
    await expect(win.locator('.projects-filter-count')).toHaveText('4 of 5');

    // Clear apps from inside the menu; Escape closes it.
    await menu.locator('.projects-filter-apps-clear').click();
    await expect(win.locator('.projects-filter-apps .projects-filter-chip-count')).toHaveCount(0);
    await win.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(visibleTitles(win)).toHaveText(['Sample project', 'Nodum now', 'Condash later']);
  } finally {
    await booted.cleanup();
  }
});

test('a section that (re)mounts while held open is a working toggle again once the filter clears', async () => {
  // Solid binds an event handler expression once at mount. A header whose
  // `onClick` was `forceOpen ? undefined : toggle` therefore stayed inert for
  // its whole life if its GroupBlock mounted while the filter was active — and
  // a section whose membership the filter did not change is *reused* (not
  // remounted) when the filter clears, so the dead handler survived the
  // clear. Reproduce that exact shape: apps = #condash (every `later` item is
  // on #condash, so `later`'s membership is unchanged by the filter), then a
  // status flip on disk moves the backlog item into `later` — new membership,
  // the `later` Group is rebuilt and its block remounts under forceOpen — then
  // Clear filters reuses it, and its header must still collapse on click.
  // (A README *content* patch is not enough: the store reconciles in place,
  // so the Project object — and the Group — keep their identity.)
  const booted = await bootApp({ prepare });
  try {
    const win = booted.window;
    const later = win.locator('.projects-stack > .group-block[data-status="later"]');
    await win.click('.projects-filter-apps');
    await win
      .locator('.projects-filter-apps-menu .projects-filter-apps-option', { hasText: '#condash' })
      .locator('input')
      .check();
    await win.keyboard.press('Escape');
    await expect(later.locator('article.row .title-text')).toHaveText(['Condash later']);
    await expect(later.locator('> .group-header')).toHaveAttribute(
      'title',
      'Held open by the filter',
    );

    // Move the backlog item into `later` on disk: `later`'s membership changes,
    // its Group is rebuilt and the block remounts while forced open.
    await writeFile(
      join(booted.conceptionDir, 'projects', '2026-04', '2026-04-22-condash-backlog', 'README.md'),
      `---\ndate: 2026-04-22\nkind: project\nstatus: later\napps:\n  - condash\n---\n\n# Condash backlog\n\n## Goal\n\nNo flower here.\n`,
      'utf8',
    );
    await expect(later.locator('article.row .title-text')).toHaveText(
      ['Condash backlog', 'Condash later'],
      { timeout: 10_000 },
    );

    // Clear filters: `later`'s membership is what it was, so the block is reused.
    await win.click('.projects-filter-reset');
    await expect(later.locator('> .group-header')).toHaveAttribute('title', 'Collapse section');
    await later.locator('> .group-header').click();
    await expect(later).toHaveClass(/collapsed/);
    await expect(later.locator('article.row')).toHaveCount(0);
    // …and it reopens.
    await later.locator('> .group-header').click();
    await expect(later).not.toHaveClass(/collapsed/);
    await expect(later.locator('article.row')).toHaveCount(2);
  } finally {
    await booted.cleanup();
  }
});

test('the segmented status switcher narrows the list to one status and resets through All', async () => {
  // One segment per status with a live count. The counts answer "what
  // would I see if I switched here", so they stay the per-section totals even
  // while one status is selected.
  const booted = await bootApp({ prepare });
  try {
    const win = booted.window;
    const switcher = win.locator('.projects-filter-status');
    await expect(switcher).toBeVisible();

    // Live counts over the fixture: now ×2, review ×0, later ×1, backlog ×1
    // (collapsed, but counted), done ×1.
    const countOf = (status: string) =>
      switcher.locator(
        `.projects-filter-status-option[data-status="${status}"] .projects-filter-status-count`,
      );
    await expect(countOf('now')).toHaveText('2');
    await expect(countOf('review')).toHaveText('0');
    await expect(countOf('later')).toHaveText('1');
    await expect(countOf('backlog')).toHaveText('1');
    await expect(countOf('done')).toHaveText('1');

    // Pick `later`: only its card shows; every other section stays mounted as
    // its (forced-open) empty header — the drop lane a card drag needs.
    await switcher.locator('.projects-filter-status-option[data-status="later"]').click();
    await expect(
      switcher.locator('.projects-filter-status-option[data-status="later"]'),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(visibleTitles(win)).toHaveText(['Condash later']);
    await expect(win.locator('.projects-filter-count')).toHaveText('1 of 5');

    // The counts do not collapse to the selection: switching lenses still
    // shows what the other sections hold.
    await expect(countOf('now')).toHaveText('2');

    // Back through All: every section returns to its resting state.
    await switcher.locator('.projects-filter-status-option:not([data-status])').first().click();
    await expect(visibleTitles(win)).toHaveText(['Sample project', 'Nodum now', 'Condash later']);
    await expect(win.locator('.projects-filter-count')).toBeHidden();
  } finally {
    await booted.cleanup();
  }
});

/** Items per status; `wip` is not a known one, so those land in the `?` section. */
type StatusCounts = Record<'now' | 'review' | 'later' | 'backlog' | 'done' | 'wip', number>;

/** The widest content the toolbar has to hold: six statuses, four-digit counts
 *  in the two that grow without bound, three apps on every item. */
const WORST_CASE_COUNTS: StatusCounts = {
  now: 18,
  review: 17,
  later: 17,
  backlog: 1143,
  done: 1143,
  wip: 11,
};
const WORST_CASE_APPS = ['alpha', 'bravo', 'charlie'];
const STATUS_SEGMENTS = ['now', 'review', 'later', 'backlog', 'done', '?'];

const countedSlugs = (counts: StatusCounts, status: keyof StatusCounts): string[] =>
  Array.from({ length: counts[status] }, (_, index) => `2025-01-01-${status}-${index}`);

const prepareCounts =
  (counts: StatusCounts) =>
  async (conceptionDir: string): Promise<void> => {
    const apps = WORST_CASE_APPS.map((app) => `  - ${app}\n`).join('');
    for (const status of Object.keys(counts) as Array<keyof StatusCounts>) {
      await Promise.all(
        countedSlugs(counts, status).map(async (slug) => {
          const dir = join(conceptionDir, 'projects', '2025-01', slug);
          await mkdir(dir, { recursive: true });
          await writeFile(
            join(dir, 'README.md'),
            `---\ndate: 2025-01-01\nkind: project\nstatus: ${status}\napps:\n${apps}---\n\n# Orchid\n`,
            'utf8',
          );
        }),
      );
    }
  };

/** Every pane width where the toolbar is not one 40px row, at rest and with the
 *  search open, where opening it moves another control, or where the open field
 *  has less than `minTextRoom` px for text: the range in steps, plus one pixel
 *  either side of each container-query limit inside it. */
const toolbarViolations = (
  win: Page,
  state: string,
  range: { from: number; to: number; step: number; minTextRoom: number },
): Promise<string[]> =>
  win.evaluate(
    ({ state, range }) => {
      const pane = document.querySelector<HTMLElement>('.projects-pane')!;
      const toolbar = pane.querySelector<HTMLElement>('.projects-toolbar')!;
      const input = pane.querySelector<HTMLInputElement>('.projects-filter-input')!;
      const limits = Array.from(document.styleSheets)
        .flatMap((sheet) => Array.from(sheet.cssRules))
        .filter((rule): rule is CSSContainerRule => rule instanceof CSSContainerRule)
        .filter((rule) => rule.containerName === 'projects-pane')
        .map((rule) => Number(/(\d+)px/.exec(rule.containerQuery)![1]));
      if (limits.length === 0) throw new Error('no projects-pane container query found');
      const widths = new Set(
        limits
          .flatMap((limit) => [limit - 1, limit, limit + 1])
          .filter((width) => width >= range.from && width <= range.to),
      );
      for (let width = range.from; width <= range.to; width += range.step) widths.add(width);

      // The field's final width is under test, not its animation.
      pane.querySelector<HTMLElement>('.projects-filter-search-field')!.style.transition = 'none';
      const buttonsLeft = (): string =>
        Array.from(toolbar.querySelectorAll('button:not(.projects-filter-clear-query)'))
          .map(
            (button) => button.getBoundingClientRect().left - toolbar.getBoundingClientRect().left,
          )
          .join();

      const found: string[] = [];
      for (const width of widths) {
        pane.style.width = `${width}px`;
        const measuredWidth = pane.getBoundingClientRect().width;
        input.blur();
        const restHeight = toolbar.getBoundingClientRect().height;
        const restWidth = input.getBoundingClientRect().width;
        const restLeft = buttonsLeft();
        input.focus({ preventScroll: true });
        const moved = buttonsLeft() !== restLeft;
        const bar = toolbar.getBoundingClientRect();
        const boxes = Array.from(toolbar.querySelectorAll('button, input')).map((control) =>
          control.getBoundingClientRect(),
        );
        const style = getComputedStyle(input);
        const textRoom =
          input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const singleRow =
          Math.max(...boxes.map((box) => box.top)) < Math.min(...boxes.map((box) => box.bottom));
        const overflows = boxes.some((box) => box.right > bar.right);
        const listTop = pane.querySelector('.projects-stack')!.getBoundingClientRect().top;
        if (
          measuredWidth !== width ||
          bar.height > 40 ||
          restHeight !== bar.height ||
          restWidth > 112 ||
          moved ||
          listTop - pane.getBoundingClientRect().top !== bar.height ||
          !singleRow ||
          overflows ||
          textRoom < range.minTextRoom
        ) {
          found.push(
            `${state} @${width}: pane ${measuredWidth}, height ${restHeight} / ${bar.height}, field at rest ${restWidth}, text room ${textRoom}, moved ${moved}`,
          );
        }
      }
      pane.style.width = '';
      input.blur();
      return found;
    },
    { state, range },
  );

test('the toolbar is one row with a usable search field at every pane width, at worst-case counts', async () => {
  test.setTimeout(120_000);
  const booted = await bootApp({
    prepare: prepareCounts(WORST_CASE_COUNTS),
    // A done item cannot be starred, so the starred state peaks on `backlog`.
    extraConfig: { starredProjects: countedSlugs(WORST_CASE_COUNTS, 'backlog') },
    globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
  });
  try {
    const win = booted.window;
    await win.setViewportSize({ width: 1720, height: 900 });
    await expect(win.locator('.projects-filter-status-option[data-status="done"]')).toHaveAttribute(
      'aria-label',
      'done 1143',
    );
    // The cards are not under test, and laying out a thousand of them per width is slow.
    await win.addStyleTag({ content: '.group-body { display: none !important; }' });
    const violations = (state: string) =>
      toolbarViolations(win, state, { from: 480, to: 1600, step: 20, minTextRoom: 80 });

    const found = await violations('no filter');

    await win.click('.projects-filter-apps');
    for (const app of WORST_CASE_APPS) {
      await win
        .locator('.projects-filter-apps-option', { hasText: `#${app}` })
        .locator('input')
        .check();
    }
    await win.keyboard.press('Escape');
    await win.fill('.projects-filter-input', 'orchid');
    // Every seeded item matches; the fixture's own sample does not.
    await expect(win.locator('.projects-filter-count')).toHaveText('2349 of 2350');
    found.push(...(await violations('all')));
    for (const status of STATUS_SEGMENTS) {
      await win.click(`.projects-filter-status-option[data-status="${status}"]`);
      found.push(...(await violations(status)));
    }

    await win.click('.projects-filter-status-option[data-status="backlog"]');
    await win.click('.projects-filter-starred');
    await expect(win.locator('.projects-filter-count')).toHaveText('1143 of 2350');
    found.push(...(await violations('backlog, starred')));

    expect(found).toEqual([]);
  } finally {
    await booted.cleanup();
  }
});

/** Left edge of the open search field and of every button, at pane widths from
 *  380px to 1600px, both sides of each container-query limit included. */
const openToolbarLayouts = (win: Page): Promise<string[]> =>
  win.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.projects-pane')!;
    const input = pane.querySelector<HTMLInputElement>('.projects-filter-input')!;
    pane.querySelector<HTMLElement>('.projects-filter-search-field')!.style.transition = 'none';
    input.focus({ preventScroll: true });
    const widths = [479, 729, 899, 1299];
    for (let width = 380; width <= 1600; width += 10) widths.push(width);
    const layouts = widths.map((width) => {
      pane.style.width = `${width}px`;
      const controls = pane.querySelectorAll(
        '.projects-toolbar :is(button:not(.projects-filter-clear-query), input)',
      );
      const lefts = Array.from(controls, (el) => el.getBoundingClientRect().left.toFixed(1));
      return `@${width}: ${lefts.join(' ')}`;
    });
    pane.style.width = '';
    return layouts;
  });

test('typing a query moves neither the open search field nor any other control', async () => {
  test.setTimeout(120_000);
  const booted = await bootApp({
    prepare: prepareCounts({ now: 12, review: 12, later: 12, backlog: 128, done: 1143, wip: 12 }),
    globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
  });
  try {
    const win = booted.window;
    await win.setViewportSize({ width: 1720, height: 900 });
    await expect(win.locator('.projects-filter-status-option[data-status="done"]')).toHaveAttribute(
      'aria-label',
      'done 1143',
    );
    await win.addStyleTag({ content: '.group-body { display: none !important; }' });
    const input = win.locator('.projects-filter-input');
    const count = win.locator('.projects-filter-count');

    for (const status of [null, 'backlog', 'done']) {
      if (status) await win.click(`.projects-filter-status-option[data-status="${status}"]`);
      const empty = await openToolbarLayouts(win);
      // Below the search floor, then few matches, then none.
      await input.fill('s');
      expect(await openToolbarLayouts(win)).toEqual(empty);
      await input.fill('sample');
      await expect(count).toHaveText(status ? '0 of 1320' : '1 of 1320');
      await expect(count).toBeVisible();
      expect(await openToolbarLayouts(win)).toEqual(empty);
      await input.fill('zzznomatch');
      await expect(count).toHaveText('0 of 1320');
      expect(await openToolbarLayouts(win)).toEqual(empty);
      await input.fill('');
    }
  } finally {
    await booted.cleanup();
  }
});

test('the clear button empties the search and leaves the cursor in the open field', async () => {
  const booted = await bootApp({
    prepare,
    globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
  });
  try {
    const win = booted.window;
    await win.setViewportSize({ width: 1600, height: 900 });
    const input = win.locator('.projects-filter-input');
    const widthOf = async () => Math.round((await input.boundingBox())!.width);
    const expectClearedAndOpen = async (): Promise<void> => {
      await expect(input).toHaveValue('');
      await expect(input).toBeFocused();
      expect(await widthOf()).toBe(360);
    };

    await input.click();
    await win.keyboard.type('orchid');
    await win.click('.projects-filter-clear-query');
    await expectClearedAndOpen();
    await win.keyboard.type('flower');
    await expect(input).toHaveValue('flower');

    // From the closed field too.
    await input.blur();
    await expect.poll(widthOf).toBe(112);
    await win.click('.projects-filter-clear-query');
    await expectClearedAndOpen();
  } finally {
    await booted.cleanup();
  }
});

test('a first window has a one-row toolbar, with no filter and with one status picked', async () => {
  test.setTimeout(120_000);
  // No layout and no window size: exactly what a fresh install opens with.
  const booted = await bootApp({
    prepare: prepareCounts({
      now: 128,
      review: 128,
      later: 128,
      backlog: 128,
      done: 128,
      wip: 128,
    }),
  });
  try {
    const win = booted.window;
    await expect(win.locator('.projects-filter-status-option[data-status="done"]')).toHaveAttribute(
      'aria-label',
      'done 128',
    );
    expect(await win.evaluate(() => window.innerWidth)).toBe(1280);
    const pane = win.getByRole('region', { name: 'Projects', exact: true });
    const defaultWidth = (await pane.boundingBox())!.width;
    expect(defaultWidth).toBeGreaterThanOrEqual(380);
    expect(defaultWidth).toBeLessThan(480);
    await win.addStyleTag({ content: '.group-body { display: none !important; }' });

    const found: string[] = [];
    const check = async (state: string): Promise<void> => {
      const height = (await win.locator('.projects-toolbar').boundingBox())!.height;
      if (height > 40) found.push(`${state} in the default window: height ${height}`);
      found.push(
        ...(await toolbarViolations(win, state, { from: 380, to: 480, step: 1, minTextRoom: 60 })),
      );
    };
    await check('no filter');
    for (const status of STATUS_SEGMENTS) {
      await win.click(`.projects-filter-status-option[data-status="${status}"]`);
      await expect(win.locator('.projects-filter-reset')).toBeVisible();
      await check(status);
    }
    expect(found).toEqual([]);

    // Apps is an icon here, and keeps its name and tooltip.
    const apps = pane.getByRole('button', { name: 'Apps', exact: true });
    await expect(apps.locator('svg').first()).toBeVisible();
    await expect(apps.locator('.projects-filter-apps-label')).toBeHidden();
    await expect(apps).toHaveAttribute('title', 'Filter by app');
  } finally {
    await booted.cleanup();
  }
});

test('the search field opens only while focused, moves nothing else, and keeps its query', async () => {
  const booted = await bootApp({
    prepare,
    globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
  });
  try {
    const win = booted.window;
    await win.setViewportSize({ width: 1600, height: 900 });
    const input = win.getByRole('textbox', { name: 'Search project READMEs' });
    const newButton = win.locator('.new-project-button');
    const widthOf = async () => Math.round((await input.boundingBox())!.width);
    const accent = await newButton.evaluate((el) => {
      el.style.color = 'var(--accent)';
      const { color } = getComputedStyle(el);
      el.style.color = '';
      return color;
    });

    // Tab order is the visual order: filters, then search, then `+ New`.
    const controls = win.locator('.projects-toolbar').locator('button, input');
    const lefts = await controls.evaluateAll((all) =>
      all.map((el) => el.getBoundingClientRect().left),
    );
    expect(lefts).toEqual([...lefts].sort((a, b) => a - b));

    expect(await widthOf()).toBe(112);
    await expect(input).not.toHaveCSS('border-color', accent);
    const right = (await input.boundingBox())!.x + 112;
    const newLeft = (await newButton.boundingBox())!.x;

    await input.click();
    await expect.poll(widthOf).toBe(360);
    const open = (await input.boundingBox())!;
    expect(open.x + open.width).toBeCloseTo(right, 0);
    expect((await newButton.boundingBox())!.x).toBe(newLeft);

    // A click on another control while the field is open lands on it.
    const query = 'nodum now orchid goal';
    await input.fill(query);
    await expect(visibleTitles(win)).toHaveText(['Nodum now']);
    const starred = win.locator('.projects-filter-starred');
    const starredBox = (await starred.boundingBox())!;
    await win.mouse.click(starredBox.x + 4, starredBox.y + 4);
    await expect(starred).toHaveAttribute('aria-pressed', 'true');
    await starred.click();

    // Closed again, the query is still applied and marked.
    await expect.poll(widthOf).toBe(112);
    await expect(input).toHaveValue(query);
    await expect(input).toHaveCSS('text-overflow', 'ellipsis');
    await expect(input).toHaveCSS('border-color', accent);
    await expect(visibleTitles(win)).toHaveText(['Nodum now']);

    // The fixture zeroes every duration, so the property is what tells them apart.
    const transition = () =>
      win
        .locator('.projects-filter-search-field')
        .evaluate((el) => getComputedStyle(el).transitionProperty);
    await win.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await transition()).toBe('width');
    await win.emulateMedia({ reducedMotion: 'reduce' });
    expect(await transition()).toBe('none');
  } finally {
    await booted.cleanup();
  }
});

test('the "?" segment shows the items whose status is not a known one', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      await prepare(conceptionDir);
      const dir = join(conceptionDir, 'projects', '2026-04', '2026-04-24-odd');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'README.md'),
        '---\ndate: 2026-04-24\nkind: project\nstatus: wip\n---\n\n# Odd status\n',
        'utf8',
      );
    },
  });
  try {
    const win = booted.window;
    await win.click('.projects-filter-status-option[data-status="?"]');
    await expect(visibleTitles(win)).toHaveText(['Odd status']);
    const section = win.locator('.projects-stack > .group-block[data-status="?"]');
    await expect(section).toBeVisible();
    await expect(section.locator('article.row')).toHaveCount(1);
    await expect(win.locator('.projects-filter-count')).toHaveText('1 of 6');
  } finally {
    await booted.cleanup();
  }
});

test('the "+ New" button wears the app focus ring, and its menu stays inside a narrow window', async () => {
  const booted = await bootApp({
    prepare,
    globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
  });
  try {
    const win = booted.window;
    const trigger = win.locator('.new-project-button');
    const ringOf = async (selector: string) => {
      await win.locator(selector).focus();
      return win.locator(selector).evaluate((el) => {
        const { outlineStyle, outlineWidth, outlineColor, outlineOffset } = getComputedStyle(el);
        return { outlineStyle, outlineWidth, outlineColor, outlineOffset };
      });
    };
    // A key press puts the page in the modality where focus draws its ring.
    await win.keyboard.press('Tab');
    const ring = await ringOf('.new-project-button');
    expect(ring.outlineStyle).toBe('solid');
    expect(ring).toEqual(await ringOf('.projects-toolbar-refresh'));

    // The menu hangs from the trigger's right edge while there is room…
    const menu = win.locator('.action-dropdown-menu');
    const rightGap = async () => {
      const triggerBox = (await trigger.boundingBox())!;
      const menuBox = (await menu.boundingBox())!;
      return Math.round(triggerBox.x + triggerBox.width - menuBox.x - menuBox.width);
    };
    await win.setViewportSize({ width: 900, height: 900 });
    await trigger.click();
    await expect.poll(rightGap).toBe(0);
    await win.keyboard.press('Escape');

    // …and moves right when it would cross the window's left edge.
    await win.setViewportSize({ width: 300, height: 900 });
    await trigger.click();
    await expect.poll(async () => (await menu.boundingBox())!.x).toBe(8);
    expect(await rightGap()).toBeLessThan(0);
  } finally {
    await booted.cleanup();
  }
});

test('the match count lives in one live region that outlasts the filter', async () => {
  const booted = await bootApp({ prepare });
  try {
    const win = booted.window;
    const announcement = await win.waitForSelector('.projects-filter [aria-live="polite"]', {
      state: 'attached',
    });
    expect(await announcement.textContent()).toBe('');
    await win.click('.projects-filter-status-option[data-status="later"]');
    // The same node, not one inserted together with its text.
    await expect.poll(() => announcement.textContent()).toBe('1 of 5');
    expect(await announcement.evaluate((el) => el.isConnected)).toBe(true);
    await win.click('.projects-filter-reset');
    await expect.poll(() => announcement.textContent()).toBe('');
  } finally {
    await booted.cleanup();
  }
});

test('the Apps menu stays inside a narrow window', async () => {
  const booted = await bootApp({
    prepare,
    globalConfig: { layout: { projects: true, working: 'none', terminal: false } },
  });
  try {
    const win = booted.window;
    await win.setViewportSize({ width: 556, height: 900 });
    await win.click('.projects-filter-apps');
    const menu = win.locator('.projects-filter-apps-menu');
    await expect(menu).toBeVisible();
    const edges = () =>
      menu.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return box.left >= 0 && box.right <= window.innerWidth;
      });
    await expect.poll(edges).toBe(true);

    // With room to the right it stays on its trigger's left edge.
    await win.keyboard.press('Escape');
    await win.setViewportSize({ width: 1200, height: 900 });
    await win.click('.projects-filter-apps');
    await expect
      .poll(async () => {
        const trigger = (await win.locator('.projects-filter-apps').boundingBox())!;
        return (await menu.boundingBox())!.x - trigger.x;
      })
      .toBe(0);
  } finally {
    await booted.cleanup();
  }
});

test('controls keep their accessible name when the compact toolbar hides their label', async () => {
  const booted = await bootApp({
    prepare,
    globalConfig: {
      layout: { projects: true, working: 'code', terminal: false, projectsSplit: 0.5 },
    },
  });
  try {
    const win = booted.window;
    await win.setViewportSize({ width: 1600, height: 1000 });
    const pane = win.getByRole('region', { name: 'Projects', exact: true });
    const starred = pane.getByRole('button', { name: 'Starred', exact: true });
    await expect(starred.locator('.projects-filter-label')).toBeHidden();
    await expect(pane.getByRole('button', { name: 'Active tab', exact: true })).toBeVisible();
    await expect(pane.getByRole('button', { name: 'Refresh projects' })).toBeVisible();
    await expect(pane.getByRole('button', { name: /^New project/ })).toBeVisible();

    // An unselected segment is dot + count; picking it brings its label back.
    const later = pane.getByRole('button', { name: 'later 1', exact: true });
    await expect(later.locator('.projects-filter-label')).toBeHidden();
    await expect(later).toHaveAttribute('title', 'Show later only (1)');
    await later.click();
    await expect(later.locator('.projects-filter-label')).toBeVisible();

    // With the working pane hidden there is room for every label.
    await win.locator('.rail-item[title^="Code"]').click();
    await expect(starred.locator('.projects-filter-label')).toBeVisible();
    await expect(
      pane.getByRole('button', { name: 'now 2', exact: true }).locator('.projects-filter-label'),
    ).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});
