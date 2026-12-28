import { expect, test, type Locator, type Page } from '@playwright/test';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sendMenu } from './fixtures/electron-app';
import { conception, withFixture, type Fixture } from './fixtures/unsaved-windows';

/** A mistake in the personal settings.json, made while the app runs, loses nothing: the
 *  app neither moves the file nor writes to it until it is repaired. */

const API_KEY = 'sk-fake-key-of-the-test';
const AGENTS = ['one', 'two'].map((id) => ({ id, label: id, command: id }));

const settingsPath = ({ userDataDir }: Fixture): string =>
  join(userDataDir, 'condash', 'settings.json');
const settingsFiles = async (fixture: Fixture): Promise<string[]> =>
  (await readdir(dirname(settingsPath(fixture)))).filter((name) => name.startsWith('settings'));

const errors = (page: Page): Locator => page.locator('.settings-modal .modal-error');
const saveButton = (page: Page): Locator => page.locator('.settings-save');
const interval = (page: Page): Locator => page.getByLabel(/^Commit interval/);
const toast = (page: Page): Locator => page.locator('.toast');

/** Give the file more to lose, then break it. `kept` is what a save keeps of the
 *  good file: all but the settings of the removed voice, and their key. */
async function breakFile(
  fixture: Fixture,
): Promise<{ good: string; kept: Record<string, unknown>; broken: string }> {
  const path = settingsPath(fixture);
  const read = JSON.parse(await readFile(path, 'utf8'));
  const kept = {
    ...read,
    agents: AGENTS,
    layout: { ...read.layout, projectsSplit: 0.5 },
  };
  const good = JSON.stringify({ ...kept, voice: { openrouterApiKey: API_KEY } }, null, 2) + '\n';
  const broken = good.replace(',\n', '\n');
  await writeFile(path, broken);
  return { good, kept, broken };
}

async function expectUntouched(fixture: Fixture, content: string): Promise<void> {
  expect(await settingsFiles(fixture)).toEqual(['settings.json']);
  expect(await readFile(settingsPath(fixture), 'utf8')).toBe(content);
}

/** As a user who sees fields that look empty: type, and press Save. */
async function tryToSave(page: Page): Promise<void> {
  await interval(page).scrollIntoViewIfNeeded();
  await interval(page).click({ force: true });
  await page.keyboard.type('15');
  await saveButton(page).click({ force: true });
  // Long enough for a write.
  await page.waitForTimeout(500);
}

const readAgain = (page: Page): Promise<void> =>
  errors(page).first().getByRole('button', { name: 'Read again', exact: true }).click();

const WAYS: Record<string, (fixture: Fixture) => Promise<void>> = {
  'reading it again': async ({ window: page }) => {
    await readAgain(page);
    await page.waitForTimeout(300);
  },
  'opening Settings again': async ({ app, window: page }) => {
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-modal')).toHaveCount(0);
    await sendMenu(app, 'open-settings');
    await page.waitForTimeout(300);
  },
};

for (const [name, lookAgain] of Object.entries(WAYS)) {
  test(
    `a broken settings.json is still there, and unreadable, after ${name}`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const { good, kept, broken } = await breakFile(fixture);
      await sendMenu(app, 'open-settings');
      await expect(errors(page)).toContainText('Cannot read settings.json');
      await lookAgain(fixture);
      await tryToSave(page);
      await expectUntouched(fixture, broken);
      await expect(errors(page).first()).toContainText('Cannot read settings.json');

      await writeFile(settingsPath(fixture), good);
      await readAgain(page);
      await expect(errors(page)).toHaveCount(0);
      await expect(page.locator('.settings-agent-card')).toHaveCount(AGENTS.length);
      await interval(page).fill('15');
      await saveButton(page).click();
      await expect(saveButton(page)).toBeDisabled();
      const { autoSync, ...others } = JSON.parse(await readFile(settingsPath(fixture), 'utf8'));
      expect(autoSync).toMatchObject({ intervalMinutes: 15 });
      expect(others).toEqual(kept);
    }),
  );
}

test(
  'what is saved in the background is refused, said, and stays on screen',
  withFixture(async (fixture) => {
    const { app, window: page, second, switchTo } = fixture;
    const unhandled: string[] = [];
    page.on('pageerror', (error) => unhandled.push(error.message));
    let stderr = '';
    app.process().stderr?.on('data', (data) => {
      stderr += data;
      if (/unhandledRejection|uncaughtException/.test(String(data))) unhandled.push(String(data));
    });
    const { good, kept, broken } = await breakFile(fixture);

    const moveDivider = async (by: number): Promise<number> => {
      const divider = page.locator('.top-band-splitter');
      const { x, y, height } = (await divider.boundingBox())!;
      await page.mouse.move(x, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + by, y + height / 2, { steps: 3 });
      await page.mouse.up();
      return (await divider.boundingBox())!.x;
    };
    const first = await moveDivider(60);
    await expect(toast(page)).toContainText('Could not persist layout: settings.json is broken');
    await toast(page).click();
    await expect(toast(page)).toHaveCount(0);
    expect(await moveDivider(60)).toBeGreaterThan(first);
    // Long enough for the message to come again.
    await page.waitForTimeout(500);
    await expect(toast(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Theme', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Mist' }).click();
    await expect(toast(page)).toContainText('Could not save theme: settings.json is broken');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('menu-clear-recents'),
    );
    await expect(toast(page)).toContainText('Clear recents failed: settings.json is broken');
    const shown = await conception(page).textContent();
    await switchTo(second);
    await expect(toast(page)).toContainText('Open failed: settings.json is broken');
    await expect(conception(page)).toHaveText(shown!);

    await sendMenu(app, 'open-settings');
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(errors(page).last()).toContainText('settings.json is broken');
    await page.keyboard.press('Escape');
    await expectUntouched(fixture, broken);
    expect(unhandled).toEqual([]);
    // Electron prints the error of each refused save, with its fields.
    expect(stderr).toMatch(/Error occurred in handler for 'setTheme'.*settings\.json is broken/);
    expect(stderr).not.toContain(API_KEY);

    await writeFile(settingsPath(fixture), good);
    await moveDivider(30);
    await expect
      .poll(async () => JSON.parse(await readFile(settingsPath(fixture), 'utf8')).layout)
      .not.toEqual(kept.layout);
    expect(JSON.parse(await readFile(settingsPath(fixture), 'utf8'))).toEqual({
      ...kept,
      layout: expect.anything(),
    });
  }),
);

test(
  'a save of another editor that is half written loses neither side',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const path = settingsPath(fixture);
    const { good } = await breakFile(fixture);
    // An editor empties the file, then writes it.
    await writeFile(path, '');
    await sendMenu(app, 'open-settings');
    await expect(errors(page)).toContainText('Cannot read settings.json — the file is empty');
    await writeFile(path, good);
    await readAgain(page);
    await expect(errors(page)).toHaveCount(0);

    await interval(page).fill('15');
    await writeFile(path, '');
    await saveButton(page).click();
    await expect(errors(page)).toContainText('settings.json is broken');
    await expectUntouched(fixture, '');
    await expect(interval(page)).toHaveValue('15');
    await writeFile(path, good.replace('"one"', '"changed"'));
    await saveButton(page).click();
    await expect(saveButton(page)).toBeDisabled();
    const saved = JSON.parse(await readFile(path, 'utf8'));
    expect(saved.autoSync.intervalMinutes).toBe(15);
    expect(saved.agents).toHaveLength(AGENTS.length);
    expect(saved.agents[0]).toMatchObject({ id: 'changed' });
  }),
);

test(
  'the app starts with a broken settings.json, which it sets aside',
  withFixture(async (fixture) => {
    const { broken } = await breakFile(fixture);
    const { app, window: page } = await fixture.restart();
    await expect(page.locator('.app')).toBeVisible();
    const aside = (await settingsFiles(fixture)).filter((name) => name.includes('.corrupt-'));
    expect(aside).toHaveLength(1);
    expect(await readFile(join(dirname(settingsPath(fixture)), aside[0]), 'utf8')).toBe(broken);
    await app.close();
  }),
);
