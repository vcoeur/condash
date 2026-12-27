import { test, expect, type Page } from '@playwright/test';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

// A repaint gives the focus to its terminal after a wait, and a terminal that
// takes the focus selects its tab: a tab chosen during the wait must stay chosen.

type HeldFrames = { held: FrameRequestCallback[]; release: () => void };

const tab = (page: Page, id: string) => page.locator(`.terminal-tab[data-sid="${id}"]`);

async function repaintsSettled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const counts = window.__condashRepaints;
        return !!counts && counts.started === counts.settled;
      }),
    )
    .toBe(true);
}

/** Boot with `count` terminals that echo what is typed; the last one is active. */
async function bootTerminals(count: number): Promise<{ booted: BootedApp; ids: string[] }> {
  const booted = await bootApp({ globalConfig: { layout: { projects: true, terminal: true } } });
  const { window: page } = booted;
  await page.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const { id } = await page.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: 'cat' }),
    );
    ids.push(id);
    await expect(tab(page, id)).toHaveClass(/active/);
  }
  await repaintsSettled(page);
  return { booted, ids };
}

async function moveToRightColumn(page: Page, id: string): Promise<void> {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await tab(page, id).dispatchEvent('dragstart', { dataTransfer });
  await page.locator('.terminal-split-dropzone').dispatchEvent('drop', { dataTransfer });
  await expect(page.locator('.terminal-column')).toHaveCount(2);
  await repaintsSettled(page);
}

/** Keep every animation frame the page asks for, until `releaseFrames`. */
async function holdFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = window.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => held.push(callback);
    (window as unknown as { __frames: HeldFrames }).__frames = {
      held,
      release: () => {
        window.requestAnimationFrame = original;
        for (const callback of held) original(callback);
      },
    };
  });
}

const releaseFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: HeldFrames }).__frames.release());

/** Wait until `id` is the terminal on screen and its repaint waits for a frame. */
async function repaintHeld(page: Page, id: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((sid) => {
        const { held } = (window as unknown as { __frames: HeldFrames }).__frames;
        const focused = window.__condashXterms?.get(sid)?.element?.contains(document.activeElement);
        return focused === true && held.length > 0;
      }, id),
    )
    .toBe(true);
}

/** Type on the keyboard, and check that only `chosen` received the text. */
async function expectTypingReaches(page: Page, chosen: string, ids: string[]): Promise<void> {
  await repaintsSettled(page);
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1);
  await page.keyboard.type('typed-text');
  const receivers = () =>
    page.evaluate(async (sids) => {
      const received: string[] = [];
      for (const sid of sids) {
        const attached = await window.condash.termAttach(sid);
        if (attached?.output.includes('typed-text')) received.push(sid);
      }
      return received;
    }, ids);
  await expect.poll(async () => (await receivers()).length).toBeGreaterThan(0);
  expect(await receivers()).toEqual([chosen]);
}

test('a tab chosen while another one repaints stays chosen', async () => {
  const { booted, ids } = await bootTerminals(3);
  const { window: page } = booted;
  try {
    const [first, second] = ids;
    await holdFrames(page);
    await tab(page, first).click();
    await repaintHeld(page, first);
    await tab(page, second).click();
    await releaseFrames(page);
    await expectTypingReaches(page, second, ids);
    await expect(tab(page, second)).toHaveClass(/active/);
  } finally {
    await booted.cleanup();
  }
});

test('a column chosen while the other one repaints stays chosen', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    const [left, right] = ids;
    await moveToRightColumn(page, right);
    await tab(page, left).click();
    await repaintsSettled(page);
    await holdFrames(page);
    await tab(page, left).locator('.terminal-tab-refresh').click();
    await repaintHeld(page, left);
    await tab(page, right).click();
    await releaseFrames(page);
    await expectTypingReaches(page, right, ids);
  } finally {
    await booted.cleanup();
  }
});

test('the pane comes back on the column that was chosen', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page, app } = booted;
  try {
    const [left, right] = ids;
    await moveToRightColumn(page, right);
    await tab(page, left).click();
    await repaintsSettled(page);
    const host = page.locator('.terminal-host').first();
    await sendMenu(app, 'toggle-terminal');
    await expect(host).toBeHidden();
    await sendMenu(app, 'toggle-terminal');
    await expect(host).toBeVisible();
    await expectTypingReaches(page, left, ids);
  } finally {
    await booted.cleanup();
  }
});

test('two tab clicks with nothing between them end on the second tab', async () => {
  const { booted, ids } = await bootTerminals(3);
  const { window: page } = booted;
  try {
    const [first, second] = ids;
    await page.evaluate(
      (sids) => {
        for (const sid of sids) {
          document.querySelector<HTMLElement>(`.terminal-tab[data-sid="${sid}"]`)!.click();
        }
      },
      [first, second],
    );
    await expectTypingReaches(page, second, ids);
  } finally {
    await booted.cleanup();
  }
});
