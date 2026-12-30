import { expect, test, type Locator, type Page } from '@playwright/test';
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sendMenu } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import { listItems, openGroup, settingLine } from './fixtures/settings-window';
import { conception, withFixture, type Fixture } from './fixtures/unsaved-windows';

/** Settings: what is typed in a field and not left yet is unsaved text like any other, a
 *  text that is no valid value is never written, and a file is neither edited nor written
 *  before it is read. */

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

interface FieldCase {
  label: RegExp;
  /** The group to open first. */
  group?: string;
  typed: string;
  /** Where the value is in the global file, and what it is there. */
  read: (config: any) => unknown;
  value: unknown;
}

const FIELDS: Record<string, FieldCase> = {
  'a text': {
    label: /^Font family/,
    group: 'Font',
    typed: 'a typed font',
    read: (config) => config.terminal.xterm?.font_family,
    value: 'a typed font',
  },
  'a path': {
    label: /^Screenshot folder/,
    typed: '/tmp/typed-shots',
    read: (config) => config.terminal.screenshot_dir,
    value: '/tmp/typed-shots',
  },
  'a font weight': {
    label: /^Bold weight/,
    group: 'Font',
    typed: '650',
    read: (config) => config.terminal.xterm?.font_weight_bold,
    value: '650',
  },
  'a number': {
    label: /^Font size/,
    group: 'Font',
    typed: '14',
    read: (config) => config.terminal.xterm?.font_size,
    value: 14,
  },
  'a number of Auto-commit': {
    label: /^Leave recent edits alone for/,
    typed: '15',
    read: (config) => config.autoSync?.quietPeriodSeconds,
    value: 15,
  },
  'the width of a card': {
    label: /^Skills card width/,
    group: 'Card sizes',
    typed: '305',
    read: (config) => config.cardMinWidth?.skills,
    value: 305,
  },
  'the scrollback of the terminal': {
    label: /^History kept on screen/,
    group: 'Cursor and history',
    typed: '200',
    read: (config) => config.terminal.xterm?.scrollback,
    value: 200,
  },
  'a memory size': {
    // The limits of a tab are greyed here: their switch is off.
    label: /^condash: stop above/,
    group: 'Memory limits',
    typed: '10G',
    read: (config) => config.terminal.memory.appScope?.max,
    value: '10G',
  },
};

/** Type in a field as a user does, and stay in it. */
async function typeIn(fixture: Fixture, { label, group, typed }: FieldCase): Promise<Locator> {
  const { app, window: page } = fixture;
  await sendMenu(app, 'open-settings');
  if (group) await openGroup(page, group);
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

for (const name of ['a text', 'a number', 'a memory size']) {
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
    problem: 'Font size: Type a number from 6 to 48.',
    good: '14',
  },
  'a number that is none': {
    of: 'a number',
    typed: '1e',
    problem: 'Font size: Type a number.',
    good: '14',
  },
  'a number that is not whole': {
    of: 'the width of a card',
    typed: '300.5',
    problem: 'Skills card width: Type a whole number.',
    good: '305',
  },
  'a memory size of zero': {
    of: 'a memory size',
    typed: '0G',
    problem: 'condash: stop above: Type a size above zero.',
    good: '10G',
  },
  'a memory size without its unit': {
    of: 'a memory size',
    typed: '10',
    problem: 'condash: stop above: Type a size with its unit',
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
      // Save is also disabled while it writes.
      await expect.poll(async () => String(FIELDS[of].read(JSON.parse(await saved())))).toBe(good);
      await expect(saveButton(page)).toBeDisabled();
    }),
  );
}

const OLD_VALUES: Record<
  string,
  { of: string; old: string | number; keys: Record<string, unknown> }
> = {
  'a memory size': {
    of: 'a memory size',
    old: '8g',
    keys: { terminal: { memory: { enabled: false, appScope: { max: '8g' } } } },
  },
  'a font size': {
    of: 'a number',
    old: 4,
    keys: { terminal: { memory: { enabled: false }, xterm: { font_size: 4 } } },
  },
  'the width of a card': {
    of: 'the width of a card',
    old: 50,
    keys: { cardMinWidth: { skills: 50 } },
  },
};

for (const [name, { of, old, keys }] of Object.entries(OLD_VALUES)) {
  test(
    `${name} saved out of the limits can be typed over and put back`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      await addTo(globalPath(fixture), keys);
      const field = await typeIn(fixture, FIELDS[of]);
      const retype = async (text: string): Promise<void> => {
        await field.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.type(text);
      };
      await retype(String(old));
      await expect(field).toHaveAttribute('aria-invalid', 'false');
      await expect(saveButton(page)).toBeDisabled();

      // Also once the other value was staged.
      await retype(FIELDS[of].typed);
      await page.locator('.settings-search').click();
      await retype(String(old));
      await expect(field).toHaveAttribute('aria-invalid', 'false');

      await page.getByLabel(FIELDS['a number of Auto-commit'].label).fill('15');
      await saveButton(page).click();
      const saved = async () => JSON.parse(await readFile(globalPath(fixture), 'utf8'));
      await expect.poll(async () => (await saved()).autoSync?.quietPeriodSeconds).toBe(15);
      expect(FIELDS[of].read(await saved())).toBe(old);
      await expect(saveButton(page)).toBeDisabled();
      await expect(errors(page)).toHaveCount(0);
    }),
  );
}

test(
  'the message of a Save that was held back goes when the text is put back',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    await typeIn(fixture, { ...FIELDS['a number'], typed: '1' });
    await saveButton(page).click();
    await expect(errors(page)).toContainText('Nothing saved yet. Font size');
    const field = page.getByLabel(FIELDS['a number'].label);
    await field.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await expect(field).toHaveValue('');
    await expect(errors(page)).toHaveCount(0);

    // A wrong text typed later is not answered before the next Save.
    await page.keyboard.type('1');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(errors(page)).toHaveCount(0);
  }),
);

test(
  'a wrong text in a group that the search hides is kept and holds back Save',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const field = await typeIn(fixture, { ...FIELDS['a number'], typed: '1' });
    const before = await readFile(globalPath(fixture), 'utf8');
    const search = page.locator('.settings-search');
    await search.fill('zzz');
    await expect(page.locator('.settings-line:visible')).toHaveCount(0);
    await expect(page.getByRole('spinbutton', { name: 'Font size' })).toHaveCount(0);
    await saveButton(page).click();
    await expect(errors(page)).toContainText('Font size: Type a number from 6 to 48.');
    expect(await readFile(globalPath(fixture), 'utf8')).toBe(before);
    await search.fill('');
    await expect(field).toBeVisible();
    await expect(field).toHaveValue('1');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
  }),
);

test(
  'the search finds a field by the name it shows',
  withFixture(async ({ app, window: page }) => {
    await sendMenu(app, 'open-settings');
    for (const [name, key] of [
      ['Font size', 'terminal.xterm.font_size'],
      ['tab: STOP above', 'terminal.memory.max'],
      ['History kept', 'terminal.xterm.scrollback'],
      ['Screenshot folder', 'terminal.screenshot_dir'],
      ['Bright magenta', 'terminal.xterm.colors'],
    ]) {
      await page.locator('.settings-search').fill(name);
      const found = page.locator('.settings-line:visible');
      await expect(found.first(), name).toHaveAttribute('data-setting', key);
      await expect(settingLine(page, 'agents'), name).toBeHidden();
    }
  }),
);

for (const folder of ['with', 'without'] as const) {
  test(
    `the first save creates the settings file of a conception ${folder} a .condash folder`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const path = conceptionPath(fixture);
      await rm(folder === 'with' ? path : dirname(path), { recursive: true });
      await sendMenu(app, 'open-settings');
      await expectSavedWithRows(
        page,
        { ...CONCEPTION_FILE, added: { repositories: ['delta'] } },
        path,
      );
    }),
  );
}

test(
  'the first save moves the old condash.json, and loses nothing that it holds',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir } = fixture;
    const legacyPath = join(conceptionDir, 'condash.json');
    await rm(dirname(conceptionPath(fixture)), { recursive: true });
    // `open_with` is personal now: a file of an old version can still hold it.
    const old = { workspace_path: '/tmp/old', repositories: REPOSITORIES, open_with: OPEN_WITH };
    await writeFile(legacyPath, JSON.stringify(old));
    await sendMenu(app, 'open-settings');
    await expectSavedWithRows(page, CONCEPTION_FILE, conceptionPath(fixture));
    expect(JSON.parse(await readFile(conceptionPath(fixture), 'utf8'))).toMatchObject({
      workspace_path: '/tmp/old',
    });
    expect(JSON.parse(await readFile(globalPath(fixture), 'utf8'))).toMatchObject({
      open_with: OPEN_WITH,
    });
    expect(JSON.parse(await readFile(legacyPath, 'utf8'))).toMatchObject({
      _moved_to: '.condash/settings.json',
    });
  }),
);

test(
  'an old condash.json that is shown updates by itself, and gives way to the new file',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir } = fixture;
    const legacyPath = join(conceptionDir, 'condash.json');
    const write = (path: string, folder: string): Promise<void> =>
      writeFile(path, JSON.stringify({ workspace_path: folder }));
    // The page hears of both before Settings opens: only the next changes update it.
    await page.evaluate(
      (paths) => {
        const missing = new Set(paths);
        window.condash.onTreeEvents((events) => {
          for (const event of events) if ('path' in event) missing.delete(event.path);
          if (missing.size === 0) document.documentElement.dataset.heard = 'yes';
        });
      },
      [conceptionPath(fixture), legacyPath],
    );
    await rm(dirname(conceptionPath(fixture)), { recursive: true });
    await write(legacyPath, '/tmp/old');
    await expect(page.locator('html[data-heard]')).toBeAttached();
    await sendMenu(app, 'open-settings');
    const field = page.getByLabel('Repositories folder');
    await expect(field).toHaveValue('/tmp/old');
    await write(legacyPath, '/tmp/other');
    await expect(field).toHaveValue('/tmp/other');
    await write(`${legacyPath}.tmp`, '/tmp/third');
    await rename(`${legacyPath}.tmp`, legacyPath);
    await expect(field).toHaveValue('/tmp/third');
    await mkdir(dirname(conceptionPath(fixture)));
    await write(conceptionPath(fixture), '/tmp/new');
    await expect(field).toHaveValue('/tmp/new');
  }),
);

const REPOSITORIES = ['alpha', 'beta', 'gamma'];
const AGENTS = ['one', 'two'].map((id) => ({ id, label: id, command: id }));
const ACTIONS = [{ label: 'First', template: 'one' }];
const OPEN_WITH = { main_ide: { label: 'Editor', command: 'editor' } };

interface ListFile {
  path: (fixture: Fixture) => string;
  lists: Record<string, unknown>;
  /** The button that adds a row to one of the lists. */
  addButton: string;
  /** Add a row to each list, and name it. */
  add: (page: Page) => Promise<void>;
  /** The lists once the new rows are saved. */
  added: Record<string, unknown>;
}

interface UnreadFile extends ListFile {
  /** Make Settings unable to read the file, and able again. */
  block: (fixture: Fixture) => Promise<() => Promise<void>>;
  /** Have the file read again, when that is not a click on the button. */
  readAgain?: (button: Locator) => Promise<void>;
}

/** Click where the button is, as a user would, although it does not answer. */
async function expectNoEdit(page: Page, { addButton }: ListFile): Promise<void> {
  const button = page.locator('.settings-section button', { hasText: addButton });
  await button.scrollIntoViewIfNeeded();
  await button.click({ force: true });
  // Long enough for a row to be added.
  await page.waitForTimeout(300);
  await expect(saveButton(page)).toBeDisabled();
}

async function expectSavedWithRows(page: Page, file: ListFile, path: string): Promise<void> {
  await file.add(page);
  await saveButton(page).click();
  // No file is there before the first save.
  await expect
    .poll(async () => JSON.parse(await readFile(path, 'utf8').catch(() => '{}')))
    .toMatchObject(file.added);
  await expect(saveButton(page)).toBeDisabled();
  await expect(errors(page)).toHaveCount(0);
}

async function addRepository(page: Page): Promise<void> {
  await settings(page).getByRole('button', { name: '+ Add repository' }).click();
  const added = listItems(page, 'repositories').last();
  await added.getByLabel('Name', { exact: true }).fill('delta');
}
const CONCEPTION_FILE: ListFile = {
  path: conceptionPath,
  addButton: '+ Add repository',
  lists: { repositories: REPOSITORIES },
  add: addRepository,
  added: { repositories: [...REPOSITORIES, 'delta'] },
};

const GLOBAL_FILE: ListFile = {
  path: globalPath,
  addButton: '+ Add launcher',
  lists: {
    agents: AGENTS,
    open_with: OPEN_WITH,
    terminal: { memory: { enabled: false }, projectActions: ACTIONS },
  },
  add: async (page) => {
    await page.getByRole('button', { name: '+ Add launcher' }).click();
    const agent = listItems(page, 'agents').last();
    for (const [place, text] of ['three', 'three', 'three'].entries()) {
      await agent.locator('input[type="text"]').nth(place).fill(text);
    }
    await openGroup(page, 'Project menu actions');
    await settingLine(page, 'terminal.projectActions')
      .getByRole('button', { name: '+ Add action' })
      .click();
    const action = listItems(page, 'terminal.projectActions').last();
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
};

const UNREAD: Record<string, UnreadFile> = {
  'the conception file, which is refused,': {
    ...CONCEPTION_FILE,
    block: async (fixture) => {
      await chmod(conceptionPath(fixture), 0o000);
      return () => chmod(conceptionPath(fixture), 0o600);
    },
    // The watcher may tell of the new mode first, and the button is gone.
    readAgain: (button) =>
      button.evaluateAll((buttons) => buttons.forEach((found) => (found as HTMLElement).click())),
  },
  'the conception file, which is broken,': {
    ...CONCEPTION_FILE,
    block: async (fixture) => {
      const text = await readFile(conceptionPath(fixture), 'utf8');
      await writeFile(conceptionPath(fixture), '{ oops');
      return () => writeFile(conceptionPath(fixture), text);
    },
    // Settings follows the file.
    readAgain: async () => undefined,
  },
  'the global file': {
    ...GLOBAL_FILE,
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
  },
};

for (const [name, file] of Object.entries(UNREAD)) {
  test(
    `${name} cannot be edited until it is read again, and keeps its lists`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const path = file.path(fixture);
      const original = await addTo(path, file.lists);
      const unblock = await file.block(fixture);
      const button = errors(page).getByRole('button', { name: 'Read again', exact: true });
      try {
        await sendMenu(app, 'open-settings');
        await expect(errors(page)).toHaveCount(1);
        await expectNoEdit(page, file);
        await button.focus();
      } finally {
        await unblock();
      }
      expect(await readFile(path, 'utf8')).toBe(original);
      await (file.readAgain ? file.readAgain(button) : button.click());
      await expect(errors(page)).toHaveCount(0);
      await expect(saveButton(page)).toBeDisabled();
      // The button is gone, and the keyboard is still in the window.
      await expect(settings(page).locator(':focus')).toHaveCount(1);
      await expectSavedWithRows(page, file, path);
    }),
  );
}

test(
  'reading again says when it fails, and a late answer does not replace an edit',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const path = conceptionPath(fixture);
    await addTo(path, { repositories: REPOSITORIES });
    const readAgain = errors(page).getByRole('button', { name: 'Read again', exact: true });
    const text = await readFile(path, 'utf8');
    await writeFile(path, '{ oops');
    await sendMenu(app, 'open-settings');
    await expect(errors(page)).toContainText('Cannot read');
    await readAgain.click();
    await expect(errors(page).last()).toContainText('Still cannot read');
    const gate = await holdFirstCalls(app, 'readNote', 1);
    await writeFile(path, text);
    // Settings follows the file: this answer is the late one.
    await expect.poll(gate.count).toBe(1);
    await readAgain.click();
    await expect(errors(page)).toHaveCount(0);
    const field = page.getByLabel('Repositories folder');
    await field.fill('/tmp/typed');
    await gate.releaseWithOriginal(0);
    // Long enough for the answer to be applied.
    await page.waitForTimeout(300);
    await expect(field).toHaveValue('/tmp/typed');
    await saveButton(page).click();
    await expect
      .poll(async () => JSON.parse(await readFile(path, 'utf8')))
      .toMatchObject({ workspace_path: '/tmp/typed', repositories: REPOSITORIES });
    await expect(saveButton(page)).toBeDisabled();
  }),
);

interface SlowFile extends ListFile {
  /** The first request that Settings makes for the file. */
  channel: string;
  /** Where the lists are read from, when it is not where they are saved. */
  legacyPath?: (fixture: Fixture) => string;
}

const SLOW: Record<string, SlowFile> = {
  'the global file': { ...GLOBAL_FILE, channel: 'getGlobalSettingsRaw' },
  'the conception file': { ...CONCEPTION_FILE, channel: 'readNote' },
  'a legacy conception file': {
    ...CONCEPTION_FILE,
    channel: 'getConceptionConfigPath',
    legacyPath: ({ conceptionDir }) => join(conceptionDir, 'condash.json'),
  },
};

for (const [name, file] of Object.entries(SLOW)) {
  test(
    `${name} cannot be edited nor saved while it is read, and keeps its lists`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const path = file.path(fixture);
      const legacyPath = file.legacyPath?.(fixture);
      if (legacyPath) await copyFile(path, legacyPath);
      await addTo(legacyPath ?? path, file.lists);
      const original = await readFile(path, 'utf8');
      // Settings reads the conception file again once main follows it.
      const gate = await holdFirstCalls(app, file.channel, legacyPath ? 2 : 1);
      await sendMenu(app, 'open-settings');
      await expect.poll(gate.count).toBe(1);
      await expectNoEdit(page, file);
      await expect(errors(page)).toHaveCount(0);

      const railButton = page.getByRole('button', { name: 'Open conception file' });
      await railButton.focus();
      if (legacyPath) {
        await gate.releaseWithValue(0, legacyPath);
        await expect.poll(gate.count).toBe(2);
        await gate.releaseWithValue(0, legacyPath);
      } else {
        await gate.releaseWithOriginal(0);
      }
      await expect(page.locator('.settings-section[inert]')).toHaveCount(0);
      await expect(railButton).toBeFocused();
      expect(await readFile(path, 'utf8')).toBe(original);
      await expectSavedWithRows(page, file, path);
    }),
  );
}
