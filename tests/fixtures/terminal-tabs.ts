import { expect, type Page } from '@playwright/test';
import { bootApp, type BootedApp } from './electron-app';

export const tab = (page: Page, id: string) => page.locator(`.terminal-tab[data-sid="${id}"]`);

export async function repaintsSettled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const counts = window.__condashRepaints;
        return !!counts && counts.started === counts.settled;
      }),
    )
    .toBe(true);
}

export async function moveToRightColumn(page: Page, id: string): Promise<void> {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await tab(page, id).dispatchEvent('dragstart', { dataTransfer });
  await page.locator('.terminal-split-dropzone').dispatchEvent('drop', { dataTransfer });
  await expect(page.locator('.terminal-column')).toHaveCount(2);
  await repaintsSettled(page);
}

/** Boot with `count` terminals that echo what is typed; the last one is active. */
export async function bootTerminals(
  count: number,
  terminal: Record<string, unknown> = {},
): Promise<{ booted: BootedApp; ids: string[] }> {
  const booted = await bootApp({
    globalConfig: {
      layout: { projects: true, terminal: true },
      terminal,
    },
  });
  const { window: page } = booted;
  await page.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    // The shell stays until the end: GNU `cat` closes the terminal just before it exits, and is
    // then sometimes reported as hung up, which keeps its tab.
    const { id } = await page.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: 'cat; exit' }),
    );
    ids.push(id);
    await expect(tab(page, id)).toHaveClass(/active/);
  }
  if (count > 0) await repaintsSettled(page);
  return { booted, ids };
}

/** Type on the keyboard, and check that only `chosen` received the text. */
export async function expectTypingReaches(
  page: Page,
  chosen: string,
  ids: string[],
): Promise<void> {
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
