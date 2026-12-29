import { test, expect, type Page } from '@playwright/test';
import { bootTerminals, tab } from './fixtures/terminal-tabs';

// xterm parses slower than a program can print. A change of tab must not wait for
// the output of the tab that is left.

/** Click the tab `chosen`, and give the time until it shows and has the focus. */
const changeTo = (page: Page, chosen: string): Promise<number> =>
  page.evaluate(
    (sid) =>
      new Promise<number>((resolve) => {
        const start = performance.now();
        document.querySelector<HTMLElement>(`.terminal-tab[data-sid="${sid}"]`)!.click();
        const look = setInterval(() => {
          const waited = performance.now() - start;
          const terminal = document.getElementById(`terminal-${sid}`);
          const ready = terminal?.offsetParent && terminal.contains(document.activeElement);
          if (!ready && waited < 10_000) return;
          clearInterval(look);
          resolve(waited);
        }, 5);
      }),
    chosen,
  );

/** Go to `chosen`, which shows in less than two seconds and takes the keys at once. */
async function expectQuickChange(page: Page, chosen: string): Promise<void> {
  const elapsed = await changeTo(page, chosen);
  await page.keyboard.type('typed-text');
  expect(elapsed).toBeLessThan(2000);
  await expect
    .poll(
      async () => (await page.evaluate((sid) => window.condash.termAttach(sid), chosen))!.output,
    )
    .toContain('typed-text');
}

async function openFlood(page: Page, command: string): Promise<string> {
  const { id } = await page.evaluate(
    (value) => window.condash.termSpawn({ side: 'my', command: value }),
    command,
  );
  await expect(tab(page, id)).toHaveClass(/active/);
  return id;
}

test('a change of tab away from an endless output is quick', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    const flood = await openFlood(page, 'timeout 20 yes');
    await page.waitForTimeout(3000);
    await expectQuickChange(page, ids[0]);
    // The terminal of the flood goes to the worker, whatever it had left to parse.
    await expect
      .poll(() => page.evaluate((sid) => window.__condashXterms!.has(sid), flood))
      .toBe(false);
  } finally {
    await booted.cleanup();
  }
});

test('a return to an endless output is quick, and so is the change after it', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    const flood = await openFlood(page, 'timeout 20 yes');
    await page.waitForTimeout(3000);
    await changeTo(page, ids[0]);
    await page.waitForTimeout(500);
    expect(await changeTo(page, flood)).toBeLessThan(2000);
    await page.waitForTimeout(1000);
    await changeTo(page, ids[0]);
    await page.waitForTimeout(1100);
    expect(await changeTo(page, ids[1])).toBeLessThan(1000);
  } finally {
    await booted.cleanup();
  }
});

test('the end of an output that stops just after the change of tab is not lost', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    const flood = await openFlood(page, 'timeout 3 yes; echo THE-END; exec cat');
    await page.waitForTimeout(2500);
    await expectQuickChange(page, ids[0]);
    const mounted = () => page.evaluate((sid) => window.__condashXterms!.has(sid), flood);
    await expect.poll(mounted).toBe(false);
    // The worker parses what it was given.
    await page.waitForTimeout(3000);
    await tab(page, flood).click();
    await expect.poll(mounted).toBe(true);
    const lastLine = () =>
      page.evaluate((sid) => {
        const buffer = window.__condashXterms!.get(sid)!.buffer.active;
        return buffer.getLine(buffer.baseY + buffer.cursorY - 1)?.translateToString(true);
      }, flood);
    // What was left to parse is lost, up to the middle of a line.
    await expect.poll(lastLine).toMatch(/THE-END$/);
  } finally {
    await booted.cleanup();
  }
});
