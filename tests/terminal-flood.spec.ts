import { test, expect, type Page } from '@playwright/test';
import { bootTerminals, tab } from './fixtures/terminal-tabs';

// xterm parses slower than a program can print. A change of tab must not wait for
// the output of the tab that is left.

/** Go to `chosen`, which shows in less than two seconds and takes the keys at once. */
async function expectQuickChange(page: Page, chosen: string): Promise<void> {
  const elapsed = await page.evaluate(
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
    await expect.poll(lastLine).toBe('THE-END');
  } finally {
    await booted.cleanup();
  }
});

test('a change of tab is quick when xterm refuses more output', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    const flood = await openFlood(page, 'cat');
    const refused = page.waitForEvent('pageerror');
    // As fast as xterm parses, so that it holds too much for the whole change of tab.
    const refill = await booted.app.evaluateHandle(({ BrowserWindow }, id) => {
      const { webContents } = BrowserWindow.getAllWindows()[0];
      const data = 'y\r\n'.repeat(20_000);
      const send = (count: number): void => {
        for (let i = 0; i < count; i++) {
          webContents.send('termData', { id, data, epoch: Number.MAX_SAFE_INTEGER });
        }
      };
      send(900);
      return setInterval(() => send(5), 10);
    }, flood);
    expect((await refused).message).toContain('write data discarded');
    await expectQuickChange(page, ids[0]);
    await refill.evaluate((timer) => clearInterval(timer));
  } finally {
    await booted.cleanup();
  }
});
