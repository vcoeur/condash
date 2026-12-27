import { test, expect, type Page } from '@playwright/test';
import { bootApp, type BootedApp } from './fixtures/electron-app';

// Playwright marks each `down` of a key that is already down as a repeat.

const tab = (page: Page, id: string) => page.locator(`.terminal-tab[data-sid="${id}"]`);
const terminalInput = (page: Page) => page.locator('.terminal-pane .xterm-helper-textarea:focus');

const output = (page: Page, id: string): Promise<string> =>
  page.evaluate(async (sid) => (await window.condash.termAttach(sid))?.output ?? '', id);

/** Every shell is a `cat`, which shows what is typed, and each line again once submitted. */
async function boot(): Promise<BootedApp> {
  const booted = await bootApp({
    globalConfig: {
      layout: { projects: true, terminal: true },
      terminal: { shell: '/bin/cat', memory: { enabled: false } },
    },
  });
  await booted.window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  return booted;
}

const expectKeysReach = (page: Page, id: string) =>
  expect
    .poll(() =>
      page.evaluate(
        (sid) => window.__condashXterms?.get(sid)?.textarea === document.activeElement,
        id,
      ),
    )
    .toBe(true);

async function openTab(page: Page): Promise<string> {
  const { id } = await page.evaluate(() => window.condash.termSpawn({ side: 'my' }));
  await expect(tab(page, id)).toHaveClass(/active/);
  await expectKeysReach(page, id);
  return id;
}

async function repeat(page: Page, key: string, times: number): Promise<void> {
  for (let count = 0; count < times; count++) await page.keyboard.down(key);
}

/** Press Enter on "Work on" in the menu of the card and hold it, until the terminal has
 *  the focus and for some repeats more. */
async function holdEnterOnWorkOn(page: Page): Promise<string> {
  await page.locator('article.row').first().click({ button: 'right' });
  await page.locator('.card-menu').getByRole('menuitem', { name: 'Work on' }).focus();
  await page.keyboard.down('Enter');
  await expect(async () => {
    await page.keyboard.down('Enter');
    await expect(terminalInput(page)).toHaveCount(1, { timeout: 50 });
  }).toPass();
  const id = (await page.locator('.terminal-tab.active').getAttribute('data-sid'))!;
  await expect.poll(() => output(page, id)).toContain('work on');
  await repeat(page, 'Enter', 5);
  return id;
}

/** The text is there once, not submitted; the next Enter submits it. */
async function expectNextEnterSubmits(page: Page, id: string): Promise<void> {
  await page.keyboard.type('!');
  await expect.poll(() => output(page, id)).toContain('!');
  expect(await output(page, id)).toMatch(/^work on [^\r\n]*!$/);
  await page.keyboard.press('Enter');
  await expect.poll(() => output(page, id)).toMatch(/^(work on [^\r\n]*!)\r\n\1\r\n$/);
}

for (const target of ['a live terminal', 'a new shell']) {
  test(`Enter held on "Work on" does not submit the text in ${target}`, async () => {
    const booted = await boot();
    const { window: page } = booted;
    try {
      if (target === 'a live terminal') await openTab(page);
      const id = await holdEnterOnWorkOn(page);
      await page.keyboard.up('Enter');
      await expectNextEnterSubmits(page, id);
    } finally {
      await booted.cleanup();
    }
  });
}

test('Enter works again when it was released while the window did not have the focus', async () => {
  const booted = await boot();
  const { window: page } = booted;
  try {
    await openTab(page);
    const id = await holdEnterOnWorkOn(page);
    expect(await output(page, id)).toMatch(/^work on [^\r\n]*$/);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    // The release was never seen, so this press comes marked as a repeat.
    await page.keyboard.down('Enter');
    await expect.poll(() => output(page, id)).toMatch(/^(work on [^\r\n]*)\r\n\1\r\n$/);
  } finally {
    await booted.cleanup();
  }
});

test('a key held in a terminal repeats there, and not in the tab that replaces it', async () => {
  const booted = await boot();
  const { window: page } = booted;
  try {
    const [first, second] = [await openTab(page), await openTab(page)];
    await repeat(page, 'z', 4);
    await expect.poll(() => output(page, second)).toBe('zzzz');
    await page.evaluate((sid) => window.condash.termClose(sid), second);
    await expect(tab(page, first)).toHaveClass(/active/);
    await expectKeysReach(page, first);
    await repeat(page, 'z', 4);
    await page.keyboard.up('z');
    await page.keyboard.type('!');
    await expect.poll(() => output(page, first)).toContain('!');
    expect(await output(page, first)).toBe('!');
  } finally {
    await booted.cleanup();
  }
});
