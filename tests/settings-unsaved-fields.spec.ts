import { expect, test, type Locator, type Page } from '@playwright/test';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sendMenu } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import { conception, withFixture, type Fixture } from './fixtures/unsaved-windows';

/** Settings: what is typed in a field and not left yet is unsaved text like any other, a
 *  text that is no valid value is never written, and a file that could not be read is never
 *  written from what was typed without it. */

const settings = (page: Page): Locator => page.locator('.settings-modal');
const question = (page: Page): Locator => page.getByRole('dialog', { name: 'Unsaved edits' });
const answerWith = (page: Page, name: string): Promise<void> =>
  question(page).getByRole('button', { name }).click();
const saveButton = (page: Page): Locator => page.locator('.settings-save');
const errors = (page: Page): Locator => settings(page).locator('.modal-error');

const globalPath = ({ userDataDir }: Fixture): string =>
  join(userDataDir, 'condash', 'settings.json');
const conceptionPath = ({ conceptionDir }: Fixture): string =>
  join(conceptionDir, '.condash', 'settings.json');

async function addTo(path: string, keys: Record<string, unknown>): Promise<string> {
  const text =
    JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), ...keys }, null, 2) + '\n';
  await writeFile(path, text);
  return text;
}

async function expandGroup(page: Page, group: string): Promise<void> {
  await page.locator(`[data-subgroup-id="global.terminal.${group}"] summary`).click();
}

interface FieldCase {
  label: RegExp;
  /** The part of the Terminal section to unfold first. */
  group?: string;
  typed: string;
  /** Where the value is in the global file, and what it is there. */
  read: (config: any) => unknown;
  value: unknown;
}

const FIELDS: Record<string, FieldCase> = {
  'a text (vocabulary)': {
    label: /^Context bias/,
    typed: 'a typed phrase',
    read: (config) => config.voice.contextBias,
    value: ['a typed phrase'],
  },
  'a shortcut': {
    label: /^Push-to-talk shortcut/,
    typed: 'Ctrl+Shift+D',
    read: (config) => config.voice.pptShortcut,
    value: 'Ctrl+Shift+D',
  },
  'a key': {
    label: /^OpenRouter API key/,
    typed: 'fake-key',
    read: (config) => config.voice.openrouterApiKey,
    value: 'fake-key',
  },
  'a number': {
    label: /^Font size/,
    group: 'font',
    typed: '14',
    read: (config) => config.terminal.xterm?.font_size,
    value: 14,
  },
  'a number of Auto-commit': {
    label: /^Commit interval/,
    typed: '15',
    read: (config) => config.autoSync?.intervalMinutes,
    value: 15,
  },
  'the width of a card': {
    label: /^Log cards/,
    typed: '305',
    read: (config) => config.cardMinWidth?.logs,
    value: 305,
  },
  'a memory size': {
    label: /^Per-tab hard cap/,
    group: 'memory',
    typed: '10G',
    read: (config) => config.terminal.memory.max,
    value: '10G',
  },
};

/** Type in a field as a user does, and stay in it. */
async function typeIn(fixture: Fixture, { label, group, typed }: FieldCase): Promise<Locator> {
  const { app, window: page } = fixture;
  await addTo(globalPath(fixture), { voice: { enabled: true } });
  await sendMenu(app, 'open-settings');
  if (group) await expandGroup(page, group);
  const field = page.getByLabel(label);
  await field.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(typed);
  await expect(field).toBeFocused();
  return field;
}

for (const [name, fieldCase] of Object.entries(FIELDS)) {
  test(
    `${name} still being typed in is asked about before Search, and saved`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const field = await typeIn(fixture, fieldCase);
      const before = await readFile(globalPath(fixture), 'utf8');
      await sendMenu(app, 'search');
      await answerWith(page, 'Keep editing');
      await expect(field).toHaveValue(fieldCase.typed);
      await expect(page.locator('.search-modal')).toHaveCount(0);
      expect(await readFile(globalPath(fixture), 'utf8')).toBe(before);

      await sendMenu(app, 'search');
      await answerWith(page, 'Save and close');
      await expect(page.locator('.search-modal')).toBeVisible();
      const saved = JSON.parse(await readFile(globalPath(fixture), 'utf8'));
      expect(fieldCase.read(saved)).toEqual(fieldCase.value);
    }),
  );
}

for (const name of ['a text (vocabulary)', 'a number', 'a memory size']) {
  test(
    `${name} still being typed in is asked about before a switch, and on Escape`,
    withFixture(async (fixture) => {
      const { window: page, second, switchTo } = fixture;
      const field = await typeIn(fixture, FIELDS[name]);
      await page.keyboard.press('Escape');
      await answerWith(page, 'Keep editing');
      await expect(field).toHaveValue(FIELDS[name].typed);

      await field.click();
      await page.keyboard.press('End');
      await page.keyboard.press('Backspace');
      const shorter = await field.inputValue();
      await switchTo(second);
      await answerWith(page, 'Keep editing');
      await expect(field).toHaveValue(shorter);
      await switchTo(second);
      await answerWith(page, 'Discard and close');
      await expect(conception(page)).toHaveText(second);
    }),
  );
}

const WRONG: Record<string, { of: string; typed: string; problem: string; good: string }> = {
  'a number half typed': {
    of: 'a number',
    typed: '1',
    problem: 'Font size (px): Type a number from 6 to 48.',
    good: '14',
  },
  'a number that is none': {
    of: 'a number',
    typed: '1e',
    problem: 'Font size (px): Type a number.',
    good: '14',
  },
  'a number that is not whole': {
    of: 'the width of a card',
    typed: '300.5',
    problem: 'Log cards (Logs pane): Type a whole number.',
    good: '305',
  },
  'a memory size without its unit': {
    of: 'a memory size',
    typed: '10',
    problem: 'Per-tab hard cap (MemoryMax): Type a size with its unit',
    good: '10G',
  },
};

for (const [name, { of, typed, problem, good }] of Object.entries(WRONG)) {
  test(
    `${name} is unsaved, is not written, and Save says what is wrong`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const field = await typeIn(fixture, { ...FIELDS[of], typed });
      const saved = (): Promise<string> => readFile(globalPath(fixture), 'utf8');
      const before = await saved();
      const isTyped = async (): Promise<void> => {
        if (typed === '1e')
          expect(await field.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(
            true,
          );
        else await expect(field).toHaveValue(typed);
      };
      await sendMenu(app, 'search');
      await answerWith(page, 'Save and close');
      await expect(page.locator('.toast')).toHaveText('Not closed: could not save the settings.');
      await expect(errors(page)).toContainText(problem);
      await isTyped();
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(await saved()).toBe(before);

      // Left by the user, it is still there, and still unsaved.
      await page.locator('.settings-search').click();
      await isTyped();
      await page.keyboard.press('Escape');
      await answerWith(page, 'Keep editing');

      await settings(page).getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(field).toHaveAttribute('aria-invalid', 'false');
      await expect(field).not.toHaveValue(typed);
      expect(await field.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(
        false,
      );
      await expect(errors(page)).toHaveCount(0);
      await expect(saveButton(page)).toBeDisabled();

      await field.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.type(typed);
      await page.keyboard.press('Control+A');
      await page.keyboard.type(good);
      await saveButton(page).click();
      await expect(saveButton(page)).toBeDisabled();
      expect(String(FIELDS[of].read(JSON.parse(await saved())))).toBe(good);
    }),
  );
}

const REPOSITORIES = ['alpha', 'beta', 'gamma'];
const AGENTS = ['one', 'two'].map((id) => ({ id, label: id, command: id }));
const ACTIONS = [{ label: 'First', template: 'one' }];
const OPEN_WITH = { main_ide: { label: 'Editor', command: 'editor' } };

interface UnreadFile {
  /** Make Settings unable to read the file, and able again. */
  block: (fixture: Fixture) => Promise<() => Promise<void>>;
  path: (fixture: Fixture) => string;
  lists: Record<string, unknown>;
  /** Add a row to each list, and name it. */
  add: (page: Page) => Promise<void>;
  /** The lists once the new rows are saved. */
  added: Record<string, unknown>;
}

async function addRepository(page: Page): Promise<void> {
  await page.getByRole('button', { name: '+ Add repo' }).click();
  await page.getByLabel('Repository name (required)').last().fill('delta');
}
const CONCEPTION_FILE = {
  path: conceptionPath,
  lists: { repositories: REPOSITORIES },
  add: addRepository,
  added: { repositories: [...REPOSITORIES, 'delta'] },
};

const UNREAD: Record<string, UnreadFile> = {
  'the conception file, which is refused,': {
    ...CONCEPTION_FILE,
    block: async (fixture) => {
      await chmod(conceptionPath(fixture), 0o000);
      return () => chmod(conceptionPath(fixture), 0o600);
    },
  },
  'the conception file, which is broken,': {
    ...CONCEPTION_FILE,
    block: async (fixture) => {
      const text = await readFile(conceptionPath(fixture), 'utf8');
      await writeFile(conceptionPath(fixture), '{ oops');
      return () => writeFile(conceptionPath(fixture), text);
    },
  },
  'the global file': {
    path: globalPath,
    lists: {
      agents: AGENTS,
      open_with: OPEN_WITH,
      terminal: { memory: { enabled: false }, projectActions: ACTIONS },
    },
    // The app itself needs this file: only Settings gets the refusal.
    block: async ({ app }) => {
      await app.evaluate(({ ipcMain }) => {
        const probe = globalThis as { isRefused?: boolean };
        type Handler = (...args: unknown[]) => Promise<unknown>;
        const read = (
          ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
        )._invokeHandlers.get('getGlobalSettingsRaw')!;
        probe.isRefused = true;
        ipcMain.removeHandler('getGlobalSettingsRaw');
        ipcMain.handle('getGlobalSettingsRaw', (...args) => {
          if (probe.isRefused) throw new Error('EACCES: permission denied');
          return read(...args);
        });
      });
      return () =>
        app.evaluate(() => void ((globalThis as { isRefused?: boolean }).isRefused = false));
    },
    add: async (page) => {
      await page.getByRole('button', { name: '+ Add agent' }).click();
      const agent = page.locator('.settings-agent-card').last();
      for (const [place, text] of ['three', 'three', 'three'].entries()) {
        await agent.locator('input[type="text"]').nth(place).fill(text);
      }
      const actions = page.locator('[data-subgroup-id="global.terminal.project-actions"]');
      if (!(await actions.evaluate((details: HTMLDetailsElement) => details.open)))
        await actions.locator('summary').click();
      await actions.getByRole('button', { name: /^\+ Add/ }).click();
      const action = actions.locator('.settings-launcher-row').last();
      await action.locator('input[type="text"]').nth(0).fill('Second');
      await action.locator('input[type="text"]').nth(1).fill('two');
    },
    added: {
      agents: [...AGENTS, { id: 'three', label: 'three', command: 'three' }],
      open_with: OPEN_WITH,
      terminal: {
        memory: { enabled: false },
        projectActions: [...ACTIONS, { label: 'Second', template: 'two' }],
      },
    },
  },
};

for (const [name, { block, path, lists, add, added }] of Object.entries(UNREAD)) {
  test(
    `${name} read again while Settings is open keeps its lists`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await addTo(path(fixture), lists);
      const unblock = await block(fixture);
      try {
        await sendMenu(app, 'open-settings');
        await expect(errors(page)).toHaveCount(1);
        await add(page);
      } finally {
        await unblock();
      }

      await saveButton(page).click();
      // Long enough for a file to be written.
      await page.waitForTimeout(500);
      expect(await readFile(path(fixture), 'utf8')).toBe(original);
      await expect(errors(page).last()).toContainText('are not saved. Read again first.');
      // Nothing typed is lost without a word: it is still staged, and the button says it goes.
      await page.keyboard.press('Escape');
      await answerWith(page, 'Keep editing');
      await errors(page).getByRole('button', { name: 'Drop the changes and read again' }).click();
      await expect(errors(page)).toHaveCount(0);
      await expect(saveButton(page)).toBeDisabled();
      expect(await readFile(path(fixture), 'utf8')).toBe(original);

      await add(page);
      await saveButton(page).click();
      await expect(saveButton(page)).toBeDisabled();
      await expect(errors(page)).toHaveCount(0);
      expect(JSON.parse(await readFile(path(fixture), 'utf8'))).toMatchObject(added);
    }),
  );
}

test(
  'reading again says when it fails, and does not drop a text typed meanwhile',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const path = conceptionPath(fixture);
    await addTo(path, { repositories: REPOSITORIES });
    await chmod(path, 0o000);
    try {
      await sendMenu(app, 'open-settings');
      await expect(errors(page)).toContainText('Cannot read');
      await errors(page).getByRole('button', { name: 'Read again', exact: true }).click();
      await expect(errors(page).last()).toContainText('Still cannot read');
    } finally {
      await chmod(path, 0o600);
    }
    const gate = await holdFirstCalls(app, 'readNote', 1);
    await errors(page).getByRole('button', { name: 'Read again', exact: true }).click();
    await expect.poll(gate.count).toBe(1);
    const field = page.getByLabel('Workspace path');
    await field.fill('/tmp/typed');
    await gate.releaseWithOriginal(0);
    // Long enough for the answer to be applied.
    await page.waitForTimeout(300);
    await expect(field).toHaveValue('/tmp/typed');
    await errors(page).getByRole('button', { name: 'Drop the changes and read again' }).click();
    await expect(errors(page)).toHaveCount(0);
    await expect(field).toHaveValue('');
  }),
);
