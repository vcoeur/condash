/**
 * The Projects ↔ working-surface splitter survives a window resize.
 *
 * Regression guard: the splitter position used to persist as an absolute pixel
 * width (`layout.projectsWidth`), so narrowing the window left the Projects
 * pane at its stored size and pushed the splitter — and the entire working
 * surface — off the right edge, where it could not be dragged back. It is now a
 * fraction of the band (`layout.projectsSplit`) rendered through a clamped
 * percentage, so the split stays proportional and the handle stays reachable.
 */

import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, type BootedApp } from './fixtures/electron-app';

/** Left edge and width of the splitter, in viewport coordinates. */
async function splitterBox(booted: BootedApp): Promise<{ x: number; width: number }> {
  const box = await booted.window.locator('.top-band-splitter').boundingBox();
  if (!box) throw new Error('splitter has no bounding box — is the band in split mode?');
  return { x: box.x, width: box.width };
}

async function bandBox(booted: BootedApp): Promise<{ x: number; width: number }> {
  const box = await booted.window.locator('.top-band').boundingBox();
  if (!box) throw new Error('top band has no bounding box');
  return { x: box.x, width: box.width };
}

/**
 * Where the handle sits *within the band*, 0–1.
 *
 * Must subtract the band's own left edge: the splitter's `x` is viewport-
 * absolute, so dividing it by the band width folds in the fixed chrome on the
 * band's left. That offset does not scale with the viewport, so it lands
 * differently at each width and reads as drift on a splitter that is in fact
 * exactly proportional.
 */
async function splitFraction(booted: BootedApp): Promise<number> {
  const [splitter, band] = await Promise.all([splitterBox(booted), bandBox(booted)]);
  return (splitter.x - band.x) / band.width;
}

test('the splitter stays proportional and on screen across a window resize', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({
    extraConfig: {},
    globalConfig: {
      layout: {
        projects: true,
        leftView: 'projects',
        working: 'code',
        terminal: false,
        projectsSplit: 0.5,
      },
    },
  });
  try {
    const page = booted.window;
    await page.locator('.top-band-splitter').waitFor({ state: 'visible', timeout: 15_000 });

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForTimeout(300);
    const wide = await splitterBox(booted);
    const wideFraction = await splitFraction(booted);
    // Seeded at 0.5, so the handle sits at the middle of the band. Tight bounds:
    // with the coordinate basis correct this should be 0.5 within rounding, and
    // a loose window here is what let the old assertion pass on a wrong metric.
    expect(wideFraction).toBeGreaterThan(0.48);
    expect(wideFraction).toBeLessThan(0.52);

    // Narrow hard — this is the case that used to strand the splitter. Half of
    // this band is still above the pane's own minimum.
    await page.setViewportSize({ width: 960, height: 900 });
    await page.waitForTimeout(300);
    const narrow = await splitterBox(booted);
    const narrowFraction = await splitFraction(booted);

    // Proportional: the handle holds the same relative position. Two decimal
    // places — the fraction is exact by construction, so the only slack needed
    // is sub-pixel rounding.
    expect(narrowFraction).toBeCloseTo(wideFraction, 2);
    // …and therefore actually moved left in absolute terms.
    expect(narrow.x).toBeLessThan(wide.x);

    // Reachable: fully inside the viewport, with room to grab it.
    expect(narrow.x).toBeGreaterThan(0);
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(960);

    // The working surface keeps a usable width rather than collapsing.
    const codePane = await page.locator('.top-band > *').last().boundingBox();
    expect(codePane?.width ?? 0).toBeGreaterThan(100);
  } finally {
    await booted.cleanup();
  }
});

test('a drag on a band too narrow for both minimums leaves the stored split alone', async () => {
  // Regression guard, both directions. When the band cannot hold both minimums
  // the px clamp pins the rendered width for every pointer position, so the pane
  // does not move and the gesture expresses nothing. Any fraction derived from
  // it would squeeze one side once the window is widened again: the stored
  // preference must simply survive.
  test.setTimeout(90_000);
  const booted = await bootApp({
    extraConfig: {},
    globalConfig: {
      layout: {
        projects: true,
        leftView: 'projects',
        working: 'code',
        terminal: false,
        projectsSplit: 0.5,
      },
    },
  });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  try {
    const page = booted.window;
    await page.locator('.top-band-splitter').waitFor({ state: 'visible', timeout: 15_000 });
    await page.setViewportSize({ width: 600, height: 800 });
    await page.waitForTimeout(300);

    const band = await bandBox(booted);
    expect(band.width).toBeLessThan(400 + 1 + 200);

    const storedSplit = async (): Promise<number | undefined> =>
      JSON.parse(await readFile(globalPath, 'utf8')).layout?.projectsSplit;

    const dragTo = async (targetX: number): Promise<void> => {
      const handle = await splitterBox(booted);
      await page.mouse.move(handle.x + handle.width / 2, 400);
      await page.mouse.down();
      await page.mouse.move(targetX, 400, { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(400);
    };

    // Hard left — "make Projects small".
    await dragTo(band.x + 20);
    expect(await storedSplit()).toBe(0.5);

    // Hard right — "make Projects big".
    await dragTo(band.x + band.width - 20);
    expect(await storedSplit()).toBe(0.5);
  } finally {
    await booted.cleanup();
  }
});

test('a drag released before the next frame still commits where it ended', async () => {
  // Regression guard: `onMove` only records the pointer and schedules `flush`,
  // and the committed fraction moves only inside `flush`. `onUp` used to cancel
  // the queued frame outright, so a nudge that started and finished inside one
  // ~16ms frame — an ordinary small adjustment — never flushed: the handle
  // snapped back and nothing was persisted. `mouse.move` with no `steps`
  // dispatches a single event, which is the tightest version of that race.
  test.setTimeout(90_000);
  const booted = await bootApp({
    extraConfig: {},
    globalConfig: {
      layout: {
        projects: true,
        leftView: 'projects',
        working: 'code',
        terminal: false,
        projectsSplit: 0.5,
      },
    },
  });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  try {
    const page = booted.window;
    await page.locator('.top-band-splitter').waitFor({ state: 'visible', timeout: 15_000 });
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForTimeout(300);

    // Dispatched synchronously inside one task, so no animation frame can run
    // between the move and the release. Playwright's own mouse API cannot
    // express this — each action is a separate round-trip, which always leaves
    // room for a frame, so a test driven through it passes even with the bug.
    await page.evaluate(() => {
      const handle = document.querySelector('.top-band-splitter');
      const band = document.querySelector('.top-band');
      if (!handle || !band) throw new Error('splitter or band missing');
      const bandRect = band.getBoundingClientRect();
      const handleRect = handle.getBoundingClientRect();
      const target = bandRect.left + bandRect.width * 0.35;
      handle.dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          clientX: handleRect.left + handleRect.width / 2,
          clientY: 400,
        }),
      );
      window.dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true, clientX: target, clientY: 400 }),
      );
      window.dispatchEvent(
        new MouseEvent('mouseup', { bubbles: true, clientX: target, clientY: 400 }),
      );
    });

    await expect
      .poll(async () => JSON.parse(await readFile(globalPath, 'utf8')).layout?.projectsSplit)
      .toBeLessThan(0.4);
  } finally {
    await booted.cleanup();
  }
});

test('a very narrow window still leaves the splitter grabbable', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({
    extraConfig: {},
    globalConfig: {
      layout: {
        projects: true,
        leftView: 'projects',
        working: 'code',
        terminal: false,
        // Far right: the worst case for a stranded handle.
        projectsSplit: 0.9,
      },
    },
  });
  try {
    const page = booted.window;
    await page.locator('.top-band-splitter').waitFor({ state: 'visible', timeout: 15_000 });
    await page.setViewportSize({ width: 620, height: 800 });
    await page.waitForTimeout(300);

    const box = await splitterBox(booted);
    expect(box.x).toBeGreaterThan(0);
    expect(box.x + box.width).toBeLessThanOrEqual(620);
    // The right side keeps its 200px, whatever the stored fraction, and in a band
    // too narrow for both minimums the Projects pane gives way.
    const band = await bandBox(booted);
    expect(band.width).toBeLessThan(400 + 1 + 200);
    expect(band.x + band.width - (box.x + box.width)).toBeCloseTo(200, 0);
  } finally {
    await booted.cleanup();
  }
});

test('the Projects pane is never narrower than 400px, restored or dragged', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({
    extraConfig: {},
    globalConfig: {
      layout: { projects: true, working: 'code', terminal: false, projectsSplit: 0.1 },
    },
  });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  try {
    const page = booted.window;
    await page.locator('.top-band-splitter').waitFor({ state: 'visible', timeout: 15_000 });
    await page.setViewportSize({ width: 1400, height: 900 });
    const paneWidth = async (): Promise<number> =>
      (await splitterBox(booted)).x - (await bandBox(booted)).x;
    // The stored 10% is far below the minimum.
    await expect.poll(paneWidth).toBeCloseTo(400, 0);

    const drag = async (offset: number, release: boolean): Promise<void> => {
      const band = await bandBox(booted);
      await page.mouse.move((await splitterBox(booted)).x + 0.5, 400);
      await page.mouse.down();
      await page.mouse.move(band.x + offset, 400, { steps: 8 });
      if (release) await page.mouse.up();
    };
    await drag(700, true);
    await expect.poll(paneWidth).toBeCloseTo(700, 0);
    await drag(50, false);
    await expect.poll(paneWidth).toBeCloseTo(400, 0);
    // The handle does not jump on release, and that width is what is stored.
    await page.mouse.up();
    const band = await bandBox(booted);
    await expect
      .poll(async () => JSON.parse(await readFile(globalPath, 'utf8')).layout?.projectsSplit)
      .toBeCloseTo(400 / band.width, 3);
    expect(await paneWidth()).toBeCloseTo(400, 0);

    // The other way, the right side keeps its own 200px.
    await drag(band.width, true);
    await expect.poll(paneWidth).toBeCloseTo(band.width - 201, 0);
  } finally {
    await booted.cleanup();
  }
});

test('the arrows move the splitter, within the limits of the mouse', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({
    extraConfig: {},
    globalConfig: {
      layout: { projects: true, working: 'code', terminal: false, projectsSplit: 0.5 },
    },
  });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1400, height: 900 });
    const splitter = page.getByRole('separator', { name: 'Width of the Projects pane' });
    const paneWidth = async (): Promise<number> =>
      (await splitterBox(booted)).x - (await bandBox(booted)).x;
    const attribute = async (name: string) => Number(await splitter.getAttribute(name));
    const bandWidth = (await bandBox(booted)).width;
    await expect.poll(paneWidth).toBeCloseTo(bandWidth / 2, 0);
    await expect(splitter).toHaveAttribute('aria-orientation', 'vertical');

    await page.locator('.projects-toolbar-refresh').focus();
    for (let presses = 0; presses < 20; presses++) {
      await page.keyboard.press('Tab');
      if (await splitter.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(splitter).toBeFocused();
    await expect(splitter).toHaveCSS('box-shadow', /2px 0px/);

    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(paneWidth).toBeCloseTo(bandWidth / 2 + 20, 0);
    expect(await attribute('aria-valuenow')).toBe(Math.round(bandWidth / 2 + 20));
    await expect(splitter).toBeFocused();
    await expect
      .poll(async () => JSON.parse(await readFile(globalPath, 'utf8')).layout?.projectsSplit)
      .toBeCloseTo((bandWidth / 2 + 20) / bandWidth, 3);

    for (let presses = 0; presses < 50; presses++) await page.keyboard.press('ArrowLeft');
    await expect.poll(paneWidth).toBeCloseTo(400, 0);
    expect(await attribute('aria-valuemin')).toBe(400);
    expect(await attribute('aria-valuenow')).toBe(400);
    for (let presses = 0; presses < 60; presses++) await page.keyboard.press('ArrowRight');
    await expect.poll(paneWidth).toBeCloseTo(bandWidth - 201, 0);
    expect(await attribute('aria-valuenow')).toBe(await attribute('aria-valuemax'));

    // The limits follow the window, and a drag moves the value too.
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect.poll(() => attribute('aria-valuemax')).toBe((await bandBox(booted)).width - 201);
    await page.mouse.move((await splitterBox(booted)).x + 0.5, 400);
    await page.mouse.down();
    await page.mouse.move((await bandBox(booted)).x + 500, 400, { steps: 5 });
    await page.mouse.up();
    await expect
      .poll(async () => Math.abs((await attribute('aria-valuenow')) - 500))
      .toBeLessThan(2);
  } finally {
    await booted.cleanup();
  }
});
