import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import { listItems, openGroup, openItem, saveEnded, settingLine } from './fixtures/settings-window';

/** What the Settings window does with the catalog: search, filters, defaults, unsaved
 *  changes, and the file of each setting. */

const SITE = { name: 'site', handle: 'site', run: 'make dev', label: 'The shop window' };
const CONCEPTION = {
  workspace_path: '/tmp/workspace',
  repositories: [{ section: 'Sites' }, SITE, { name: 'tool' }],
  retired_apps: [{ handle: 'old-shop', aliases: ['shop1'] }],
};
const GLOBAL = {
  theme: 'light',
  uiFonts: { code: { family: 'georgia' } },
  cardMinWidth: { code: 480 },
  agents: [{ id: 'one', label: 'One', command: 'one --fast' }],
  terminal: {
    shell: '/bin/sh',
    xterm: { font_size: 16 },
    memory: { enabled: false },
  },
};
const CHANGED = [
  'theme',
  'uiFonts.code',
  'cardMinWidth.code',
  'terminal.shell',
  'terminal.xterm.font_size',
  'terminal.memory.enabled',
  'agents',
  'workspace_path',
  'repositories',
];

const search = (page: Page): Locator => page.getByRole('textbox', { name: 'Search settings' });
const save = (page: Page): Locator => page.locator('.settings-save');
const errors = (page: Page): Locator => page.locator('.settings-modal .modal-error');
const shownLines = (page: Page): Locator => page.locator('.settings-line:visible');
const shownKeys = (page: Page): Promise<string[]> =>
  shownLines(page).evaluateAll((lines) =>
    lines.map((line) => (line as HTMLElement).dataset.setting!),
  );
const useDefault = (page: Page, key: string): Locator =>
  settingLine(page, key).getByRole('button', { name: 'Use default' });
const changesButton = (page: Page): Locator => page.locator('.settings-pending');
const changesList = (page: Page): Locator => page.getByRole('dialog', { name: 'Unsaved changes' });

const globalFile = ({ userDataDir }: BootedApp): string =>
  join(userDataDir, 'condash', 'settings.json');
const conceptionFile = ({ conceptionDir }: BootedApp): string =>
  join(conceptionDir, '.condash', 'settings.json');
const readConfig = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'));

async function openSettings({ app, window: page }: BootedApp): Promise<void> {
  await sendMenu(app, 'open-settings');
  await expect(page.locator('.settings-section').first()).toBeVisible();
  await expect(page.locator('.settings-section[inert]')).toHaveCount(0);
}

/** @param prepare Runs before Settings opens. */
const withSettings =
  (
    run: (booted: BootedApp) => Promise<void>,
    prepare?: (booted: BootedApp) => Promise<void>,
  ): (() => Promise<void>) =>
  async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({ extraConfig: CONCEPTION, globalConfig: GLOBAL });
    try {
      await booted.window.setViewportSize({ width: 1280, height: 900 });
      await prepare?.(booted);
      await openSettings(booted);
      await run(booted);
    } finally {
      await booted.cleanup();
    }
  };

async function saveAll(page: Page): Promise<void> {
  await save(page).click();
  await saveEnded(page);
  await expect(errors(page)).toHaveCount(0);
}

test(
  'the search looks in every section, marks what it finds and counts it by section',
  withSettings(async ({ window: page }) => {
    await search(page).fill('font');
    const keys = await shownKeys(page);
    expect(keys).toEqual(expect.arrayContaining(['uiFonts.code', 'terminal.xterm.font_family']));
    const count = page.locator('.settings-count');
    await expect(count).toHaveText(`${keys.length} settings found`);
    const marks = await page
      .locator('.settings-modal mark:visible')
      .evaluateAll((all) => all.map((mark) => mark.textContent!.toLowerCase()));
    expect(marks.length).toBeGreaterThanOrEqual(keys.length);
    expect(new Set(marks)).toEqual(new Set(['font']));

    const counts = await page.locator('.settings-rail-item').evaluateAll((items) =>
      items.map((item) => ({
        isUsable: !(item as HTMLButtonElement).disabled,
        count: Number(item.querySelector('.settings-rail-item-count')?.textContent || 0),
      })),
    );
    expect(counts.reduce((total, item) => total + item.count, 0)).toBe(keys.length);
    expect(counts.filter((item) => item.count > 0).length).toBeGreaterThanOrEqual(2);
    expect(counts.every((item) => item.isUsable === item.count > 0)).toBe(true);

    // By a key, by a value, and by what an item of a list holds.
    for (const [text, key] of [
      ['autoSync.quiet', 'autoSync.quietPeriodSeconds'],
      ['/tmp/workspace', 'workspace_path'],
      ['shop window', 'repositories'],
      ['one --fast', 'agents'],
      ['old-shop', 'retired_apps'],
    ]) {
      await search(page).fill(text);
      await expect.poll(() => shownKeys(page), text).toEqual([key]);
    }

    await search(page).fill('zebra');
    await expect(shownLines(page)).toHaveCount(0);
    await expect(page.locator('.settings-nothing')).toContainText('No setting matches “zebra”.');
    await page.getByRole('button', { name: 'Clear search and filters' }).click();
    await expect(search(page)).toHaveValue('');
    await expect(search(page)).toBeFocused();
    await expect(shownLines(page)).not.toHaveCount(0);
  }),
);

test(
  'the filters show one file, or what is not at its default',
  withSettings(async ({ window: page }) => {
    const filter = (name: RegExp): Locator =>
      page.locator('.settings-search-bar').getByRole('button', { name });
    const shownScopes = (): Promise<string[]> =>
      page
        .locator('.settings-section:visible')
        .evaluateAll((all) => [
          ...new Set(all.map((section) => (section as HTMLElement).dataset.scope!)),
        ]);
    await filter(/This machine/).click();
    expect(await shownScopes()).toEqual(['global']);
    await filter(/This conception/).click();
    expect(await shownScopes()).toEqual(['conception']);
    await filter(/^All$/).click();
    expect(await shownScopes()).toEqual(['global', 'conception']);

    await filter(/Changed from default/).click();
    expect(await shownKeys(page)).toEqual(CHANGED);
    await filter(/This conception/).click();
    expect(await shownKeys(page)).toEqual(['workspace_path', 'repositories']);
    await search(page).fill('tmp');
    expect(await shownKeys(page)).toEqual(['workspace_path']);

    // A line that is edited while it is filtered stays there.
    await page.getByLabel('Repositories folder').fill('');
    await page.getByLabel('Repositories folder').blur();
    await expect(settingLine(page, 'workspace_path')).toBeVisible();
  }),
);

test(
  '"Use default" removes the key from its file, and the app follows at once',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const root = page.locator('html');
    const codeWidth = (): Promise<string> =>
      root.evaluate((element) => getComputedStyle(element).getPropertyValue('--card-min-code'));
    await expect(root).toHaveAttribute('data-theme', 'light');
    await expect(root).toHaveAttribute('data-ui-font-code', 'georgia');
    expect(await codeWidth()).toBe('480px');
    await page.emulateMedia({ colorScheme: 'dark' });

    await openGroup(page, 'Interface fonts');
    await openGroup(page, 'Card sizes');
    await openGroup(page, 'Font');
    for (const key of ['theme', 'uiFonts.code', 'cardMinWidth.code', 'terminal.xterm.font_size']) {
      await useDefault(page, key).click();
      await expect(useDefault(page, key)).toHaveCount(0);
    }
    await expect(page.getByLabel('Font size', { exact: true })).not.toHaveValue('16');
    expect(await readConfig(globalFile(booted))).toMatchObject(GLOBAL);
    await saveAll(page);

    const saved = await readConfig(globalFile(booted));
    for (const key of ['theme', 'uiFonts', 'cardMinWidth']) expect(saved).not.toHaveProperty(key);
    expect(saved.terminal).toEqual({ shell: '/bin/sh', memory: { enabled: false } });
    // `system`, on a dark desktop.
    await expect(root).toHaveAttribute('data-theme-kind', 'dark');
    await expect(root).not.toHaveAttribute('data-ui-font-code');
    expect(await codeWidth()).toBe('650px');
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-modal')).toHaveCount(0);
    await expect(root).toHaveAttribute('data-theme-kind', 'dark');
  }),
);

test(
  'a wrong value is explained beside its field, and nothing is written in either file',
  withSettings(async (booted) => {
    const { window: page } = booted;
    await openGroup(page, 'Font');
    const size = page.getByLabel('Font size', { exact: true });
    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await size.fill('400');
    const line = settingLine(page, 'terminal.xterm.font_size');
    await expect(line.getByRole('alert')).toHaveText('Type a number from 6 to 48.');
    await expect(size).toHaveAttribute('aria-invalid', 'true');
    await save(page).click();
    await expect(errors(page)).toContainText('Font size: Type a number from 6 to 48.');
    expect(await readConfig(globalFile(booted))).toMatchObject(GLOBAL);
    expect(await readConfig(conceptionFile(booted))).toEqual(CONCEPTION);

    await changesButton(page).click();
    await expect(changesList(page)).toContainText('Type a number from 6 to 48.');
    await changesList(page).getByRole('button', { name: 'Font size', exact: true }).click();
    await expect(size).toBeFocused();
    await size.fill('20');
    await saveAll(page);
    expect((await readConfig(globalFile(booted))).terminal.xterm.font_size).toBe(20);
    expect((await readConfig(conceptionFile(booted))).workspace_path).toBe('/tmp/other');
  }),
);

test(
  'the unsaved changes are listed by file, and each can be undone, but not during a write',
  withSettings(async (booted) => {
    const { app, window: page } = booted;
    await expect(changesButton(page)).toHaveCount(0);
    await page.getByLabel('Shell', { exact: true }).fill('/bin/zsh');
    await page.getByRole('switch', { name: 'Refresh on tab switch' }).click();
    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await page.getByLabel('Repositories folder').blur();
    await expect(changesButton(page)).toHaveText('3 unsaved changes in 2 files');

    await changesButton(page).click();
    const list = changesList(page);
    const change = (key: string): Locator => list.locator(`[data-setting="${key}"]`);
    await expect(change('terminal.shell')).toContainText('/bin/sh → /bin/zsh');
    await expect(change('terminal.autoRefreshOnTabSwitch')).toContainText('On (default) → Off');
    await expect(change('workspace_path')).toContainText('/tmp/workspace → /tmp/other');
    await expect(list.getByRole('heading')).toHaveText([
      '● This machine: settings.json',
      '◆ This conception: .condash/settings.json',
    ]);
    await list.getByRole('button', { name: 'Undo Shell' }).click();
    await expect(page.getByLabel('Shell', { exact: true })).toHaveValue('/bin/sh');
    await expect(changesButton(page)).toHaveText('2 unsaved changes in 2 files');
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);

    const gate = await holdFirstCalls(app, 'writeGlobalSettings', 1);
    await save(page).click();
    await expect.poll(gate.count).toBe(1);
    await expect(save(page)).toBeDisabled();
    await changesButton(page).click();
    await expect(list.getByRole('button', { name: 'Undo Refresh on tab switch' })).toBeDisabled();
    await gate.releaseWithOriginal(0);
    await expect(changesButton(page)).toHaveCount(0);
    expect((await readConfig(globalFile(booted))).terminal).toMatchObject({
      shell: '/bin/sh',
      autoRefreshOnTabSwitch: false,
    });
  }),
);

test(
  'the last change undone leaves nothing to save',
  withSettings(async ({ window: page }) => {
    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await changesButton(page).click();
    await changesList(page).getByRole('button', { name: 'Undo Repositories folder' }).click();
    await expect(changesList(page)).toHaveCount(0);
    await expect(page.getByLabel('Repositories folder')).toHaveValue('/tmp/workspace');
    await expect(save(page)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-modal')).toHaveCount(0);
  }),
);

test(
  'a chip gives the file and the key of its setting, and each goes to its own file',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const place = page.getByRole('dialog', { name: 'Where this setting is saved' });
    for (const { key, title, path } of [
      { key: 'terminal.shell', title: 'Saved on this machine', path: globalFile(booted) },
      { key: 'workspace_path', title: 'Saved in this conception', path: conceptionFile(booted) },
    ]) {
      const chip = settingLine(page, key).locator('.settings-scope-chip');
      await chip.click();
      await expect(place).toContainText(title);
      await expect(place.locator('.settings-place-file')).toContainText(path);
      await expect(place.locator('.settings-place-file')).toContainText(key);
      await page.keyboard.press('Escape');
      await expect(place).toHaveCount(0);
      await expect(chip).toBeFocused();
    }

    await page.getByLabel('Shell', { exact: true }).fill('/bin/zsh');
    await page.getByLabel('Worktrees folder').fill('/tmp/worktrees');
    await saveAll(page);
    const [global, conception] = [
      await readConfig(globalFile(booted)),
      await readConfig(conceptionFile(booted)),
    ];
    expect(global.terminal.shell).toBe('/bin/zsh');
    expect(global).not.toHaveProperty('worktrees_path');
    expect(conception).toMatchObject({
      workspace_path: CONCEPTION.workspace_path,
      worktrees_path: '/tmp/worktrees',
      retired_apps: CONCEPTION.retired_apps,
    });
    expect(conception).not.toHaveProperty('terminal');
  }),
);

test(
  'a setting that needs another is greyed, and can turn it on',
  withSettings(async (booted) => {
    const { window: page } = booted;
    await openGroup(page, 'Memory limits');
    const limit = page.getByLabel('Tab: stop above');
    await expect(limit).toBeDisabled();
    const line = settingLine(page, 'terminal.memory.max');
    await expect(line).toContainText('Needs “Limit each tab”.');
    await line.getByRole('button', { name: 'Turn it on' }).click();
    await expect(page.getByRole('switch', { name: 'Limit each tab' })).toBeChecked();
    await expect(limit).toBeEnabled();
    await expect(limit).toBeFocused();

    // "Commit now" uses them without the timer.
    await expect(page.getByLabel('Every', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('Leave recent edits alone for')).toBeEnabled();
    await expect(page.getByLabel('When the remote has new commits')).toBeEnabled();
    await page.getByRole('switch', { name: 'Push after committing' }).click();
    await page.getByLabel('Leave recent edits alone for').fill('30');
    await saveAll(page);
    const saved = await readConfig(globalFile(booted));
    expect(saved.autoSync).toEqual({ quietPeriodSeconds: 30, push: false });
    // On is its default.
    expect(saved.terminal).not.toHaveProperty('memory');
  }),
);

test(
  'what applies at once says so, and leaves nothing to save',
  withSettings(async (booted) => {
    const { window: page, conceptionDir } = booted;
    await openGroup(page, 'Performance recording');
    const recording = page.getByRole('switch', { name: 'Record performance figures' });
    await expect(settingLine(page, 'terminal.perf.enabled')).toContainText('at once');
    await expect(settingLine(page, 'recentConceptionPaths')).toContainText('at once');
    await recording.click();
    await expect(recording).toBeChecked();
    await expect
      .poll(async () => (await readConfig(globalFile(booted))).terminal.perf?.enabled)
      .toBe(true);
    await page.getByRole('button', { name: `Remove ${conceptionDir} from recents` }).click();
    await expect
      .poll(async () => (await readConfig(globalFile(booted))).recentConceptionPaths ?? [])
      .toEqual([]);
    await expect(save(page)).toBeDisabled();
    await expect(changesButton(page)).toHaveCount(0);

    // Recording stopped elsewhere shows here.
    await page.evaluate(() => window.condash.perfSetEnabled(false));
    await expect(recording).not.toBeChecked({ timeout: 10_000 });
  }),
);

test(
  'the retired apps are shown, and nothing changes them here',
  withSettings(async ({ window: page }) => {
    const line = settingLine(page, 'retired_apps');
    await expect(line).toContainText('#old-shop');
    await expect(line).toContainText('shop1');
    await expect(line.locator('.settings-line-control :is(input, button, select)')).toHaveCount(0);
  }),
);

test(
  'the section marked on the left is the one shown',
  withSettings(async ({ window: page }) => {
    const items = page.locator('.settings-rail-item');
    const marked = page.locator('.settings-rail-item[aria-current="true"]');
    for (const name of (await items.locator('.settings-rail-item-label').allTextContents()).concat(
      'Appearance',
    )) {
      await items.filter({ hasText: name }).click();
      await expect(marked).toHaveText(name);
      // The marks that a smooth scroll passes are over once it stands still.
      await page.locator('.settings-scroll').evaluate(async (scroller) => {
        let before = -1;
        while (before !== scroller.scrollTop) {
          before = scroller.scrollTop;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      });
      await expect(marked).toHaveText(name);
      const heading = page.getByRole('heading', { name, exact: true, level: 2 });
      await expect(heading).toBeInViewport();
    }
  }),
);

test(
  'a theme chosen in the top bar during an edit shows at once, and is kept by the save',
  withSettings(async (booted) => {
    const { window: page } = booted;
    await page.getByLabel('Shell', { exact: true }).fill('/bin/zsh');
    await page.getByLabel('Shell', { exact: true }).blur();
    // Settings covers the top bar: its button is pressed from the page.
    await page
      .getByRole('button', { name: 'Theme', exact: true, includeHidden: true })
      .dispatchEvent('click');
    await page.getByRole('menuitemradio', { name: 'Mist' }).dispatchEvent('click');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'mist');
    await expect(page.locator('.theme-card[data-theme-id="mist"]')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(changesButton(page)).toHaveText('1 unsaved change');
    await saveAll(page);
    expect(await readConfig(globalFile(booted))).toMatchObject({
      theme: 'mist',
      terminal: { shell: '/bin/zsh' },
    });
  }),
);

test(
  'the message about a deleted file goes when the file is back, during an edit too',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const path = conceptionFile(booted);
    const content = await readFile(path, 'utf8');
    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await page.getByLabel('Repositories folder').blur();
    await rm(path);
    await save(page).click();
    await expect(errors(page).filter({ hasText: 'was deleted. Put it back' })).toContainText(
      '.condash/settings.json was deleted. Put it back, then save again',
    );
    await writeFile(path, content);
    await expect(errors(page).filter({ hasText: 'the file was deleted' })).toHaveCount(0);
    await expect(page.getByLabel('Repositories folder')).toHaveValue('/tmp/other');
    await saveAll(page);
    expect((await readConfig(path)).workspace_path).toBe('/tmp/other');
  }),
);

test(
  'a refused save names the file of the conception',
  withSettings(
    async (booted) => {
      const { window: page } = booted;
      await page.getByLabel('Repositories folder').fill('/tmp/other');
      await save(page).click();
      await expect(errors(page)).toContainText('.condash/settings.json');
      await expect(errors(page)).toContainText('nonsense');
      await expect(errors(page)).not.toContainText('condash.json');
      expect((await readConfig(conceptionFile(booted))).workspace_path).toBe('/tmp/workspace');
    },
    (booted) =>
      writeFile(conceptionFile(booted), JSON.stringify({ ...CONCEPTION, nonsense: true })),
  ),
);

test(
  'the click that leaves a typed field lands on what it aimed at',
  withSettings(async ({ window: page }) => {
    await openGroup(page, 'Cursor and history');
    const scrollback = page.getByLabel('History kept on screen');
    const ligatures = page.getByRole('switch', { name: 'Ligatures' });
    const wasOn = await ligatures.isChecked();
    await scrollback.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('7000');
    const { x, y, width, height } = (await ligatures.boundingBox())!;
    await page.mouse.click(x + width / 2, y + height / 2);
    await expect(ligatures).toBeChecked({ checked: !wasOn });
    await expect(changesButton(page)).toHaveText('2 unsaved changes');
  }),
);

test(
  'an item is one line until it is opened, and its edit is saved',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const site = listItems(page, 'repositories').nth(1);
    await expect(page.locator('.settings-item-form')).toHaveCount(0);
    await openItem(site);
    await site.getByLabel('Run command').fill('make serve');
    await site.locator('.settings-item-head').first().click();
    await expect(page.locator('.settings-item-form')).toHaveCount(0);
    const launcher = listItems(page, 'agents').first();
    await openItem(launcher);
    await launcher.getByLabel('Command', { exact: true }).fill('one --slow');
    await saveAll(page);
    expect((await readConfig(conceptionFile(booted))).repositories).toEqual([
      { section: 'Sites' },
      { ...SITE, run: 'make serve' },
      'tool',
    ]);
    expect((await readConfig(globalFile(booted))).agents).toEqual([
      { id: 'one', label: 'One', command: 'one --slow' },
    ]);
  }),
);

test(
  'the keyboard alone searches, edits and leaves; Escape clears the search first',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const { keyboard } = page;
    await expect(search(page)).toBeFocused();
    await keyboard.press('Tab');
    await expect(search(page)).not.toBeFocused();
    await keyboard.press('Control+F');
    await expect(search(page)).toBeFocused();
    await keyboard.type('worktrees folder');
    await keyboard.press('ArrowDown');
    await expect(page.getByLabel('Worktrees folder')).toBeFocused();
    await keyboard.type('/tmp/worktrees');

    await keyboard.press('Escape');
    await expect(search(page)).toHaveValue('');
    await expect(search(page)).toBeFocused();
    await expect(page.getByLabel('Worktrees folder')).toHaveValue('/tmp/worktrees');
    await keyboard.press('Escape');
    const question = page.getByRole('dialog', { name: 'Unsaved edits' });
    await expect(question).toBeVisible();
    await keyboard.press('Escape');
    await expect(question).toHaveCount(0);

    // Each stop of Tab, in the first page and in the parts that open, shows its focus.
    const unmarked = new Set<string>();
    for (let stop = 0; stop < 90; stop++) {
      await keyboard.press('Tab');
      const name = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        if (!element.closest('.settings-modal')) return 'outside Settings';
        const read = (): string => {
          const parts = [element, element.parentElement!].map((part) => getComputedStyle(part));
          return JSON.stringify(
            parts.map(({ outline, boxShadow, borderColor, backgroundColor }) => [
              outline,
              boxShadow,
              borderColor,
              backgroundColor,
            ]),
          );
        };
        const focused = read();
        element.blur();
        const plain = read();
        element.focus({ focusVisible: true } as FocusOptions);
        return focused === plain ? `${element.tagName}.${element.className}` : '';
      });
      if (name) unmarked.add(name);
    }
    expect([...unmarked]).toEqual([]);

    await keyboard.press('Control+F');
    await keyboard.press('Shift+Tab');
    await expect(save(page)).toBeFocused();
    await keyboard.press('Enter');
    // Save is also disabled while it writes.
    await expect
      .poll(async () => (await readConfig(conceptionFile(booted))).worktrees_path)
      .toBe('/tmp/worktrees');
    await expect(save(page)).toBeDisabled();
    await keyboard.press('Escape');
    await expect(page.locator('.settings-modal')).toHaveCount(0);
  }),
);

test(
  'a wrong text stays editable once its setting is turned off, until it is right and left',
  withSettings(async (booted) => {
    const { window: page } = booted;
    await openGroup(page, 'Memory limits');
    const isLimited = page.getByRole('switch', { name: 'Limit each tab' });
    const limit = page.getByLabel('Tab: stop above');
    await isLimited.click();
    await limit.fill('8');
    await isLimited.click();
    await expect(isLimited).not.toBeChecked();
    await expect(limit).toHaveAttribute('aria-invalid', 'true');
    await expect(limit).toBeEnabled();

    await limit.click();
    await page.keyboard.press('End');
    await page.keyboard.type('G 512M');
    await expect(limit).toHaveValue('8G 512M');
    await expect(limit).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(limit).toBeDisabled();
    await saveAll(page);
    expect((await readConfig(globalFile(booted))).terminal.memory).toEqual({
      enabled: false,
      max: '8G 512M',
    });
  }),
);

test(
  'Enter in a corrected text of a greyed setting leaves the focus there, until it is left',
  withSettings(async ({ window: page }) => {
    await openGroup(page, 'Memory limits');
    const isLimited = page.getByRole('switch', { name: 'Limit each tab' });
    const limit = page.getByLabel('Tab: stop above');
    await isLimited.click();
    await limit.fill('8');
    await isLimited.click();
    await limit.fill('8G');
    await page.keyboard.press('Enter');
    // Long enough for the focus to be moved from a field that is disabled.
    await page.waitForTimeout(300);
    await expect(limit).toBeFocused();
    await expect(limit).toBeEnabled();
    await page.keyboard.press('Tab');
    await expect(limit).toBeDisabled();
    await expect(limit).toHaveValue('8G');
    await expect(search(page)).not.toBeFocused();
  }),
);

test(
  '"Use default" is offered for a value whose default is nothing, but not for a list of items',
  withSettings(async (booted) => {
    const { window: page } = booted;
    await expect(useDefault(page, 'open_with.main_ide')).toHaveCount(0);
    await page.getByLabel('Main editor command').fill('idea {path}');
    await page.getByLabel('Main editor command').blur();
    await page.getByLabel('Main editor name in the menu').fill('Idea');
    await page.getByLabel('Screenshot folder').fill('/tmp/shots');
    await saveAll(page);
    const keys = ['workspace_path', 'terminal.screenshot_dir', 'open_with.main_ide'];
    for (const key of keys) {
      await useDefault(page, key).click();
      await expect(useDefault(page, key)).toHaveCount(0);
    }
    await expect(page.getByLabel('Main editor command')).toHaveValue('');
    await expect(page.getByLabel('Main editor name in the menu')).toHaveValue('');
    await saveAll(page);
    expect(await readConfig(conceptionFile(booted))).not.toHaveProperty('workspace_path');
    const saved = await readConfig(globalFile(booted));
    expect(saved).not.toHaveProperty('open_with');
    expect(saved.terminal).not.toHaveProperty('screenshot_dir');

    for (const key of ['repositories', 'agents']) {
      await expect(settingLine(page, key)).toBeVisible();
      await expect(useDefault(page, key)).toHaveCount(0);
    }
  }),
);

test(
  'the colours of the terminal say where their default is',
  withSettings(async ({ window: page }) => {
    await openGroup(page, 'Colours');
    const line = settingLine(page, 'terminal.xterm.colors');
    await expect(line).toContainText('Default: The colour of the active theme');
    await expect(line).not.toContainText('Default: the default');
  }),
);

test(
  'a number field that holds no number is not listed with its old value',
  withSettings(async ({ window: page }) => {
    await openGroup(page, 'Font');
    const size = page.getByLabel('Font size', { exact: true });
    await size.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('-');
    await changesButton(page).click();
    await expect(changesList(page)).toContainText('16 → not a number');
    await expect(changesList(page)).toContainText('Type a number.');
  }),
);

test(
  'Undo gives the focus to the next change, else to the one before',
  withSettings(async ({ window: page }) => {
    await page.getByRole('switch', { name: 'Refresh on tab switch' }).click();
    await page.getByLabel('Shell', { exact: true }).fill('/bin/zsh');
    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await changesButton(page).click();
    const undo = (name: string): Locator =>
      changesList(page).getByRole('button', { name: `Undo ${name}` });
    await undo('Shell').focus();
    await page.keyboard.press('Enter');
    await expect(undo('Shell')).toHaveCount(0);
    await expect(undo('Repositories folder')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(undo('Refresh on tab switch')).toBeFocused();
    // What opened the list goes away with the last change.
    await page.keyboard.press('Enter');
    await expect(changesList(page)).toHaveCount(0);
    await expect(changesButton(page)).toHaveCount(0);
    await expect(search(page)).toBeFocused();
  }),
);

test(
  'the focus stays in a list after Remove, and after a move to one of its ends',
  withSettings(async ({ window: page }) => {
    const rows = listItems(page, 'repositories');
    const head = (row: number): Locator => rows.nth(row).locator('.settings-item-head').first();
    const press = (row: number, name: string): Promise<void> =>
      rows.nth(row).getByRole('button', { name, exact: true }).first().press('Enter');
    const button = (row: number, name: string): Locator =>
      rows.nth(row).getByRole('button', { name, exact: true }).first();
    await openItem(rows.nth(1));
    await press(1, 'Move up');
    await expect(rows.nth(0).locator('b').first()).toHaveText('site');
    await expect(button(0, 'Move down')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(button(1, 'Move down')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(button(2, 'Move up')).toBeFocused();

    // Sites, tool, site.
    await openItem(rows.nth(1));
    await press(1, 'Remove');
    await expect(rows).toHaveCount(2);
    await expect(head(1)).toBeFocused();
    await expect(head(1)).toContainText('site');
    await press(1, 'Remove');
    await expect(head(0)).toBeFocused();
    await openItem(rows.nth(0));
    // With the mouse too.
    await button(0, 'Remove').click();
    await expect(rows).toHaveCount(0);
    await expect(page.getByRole('button', { name: '+ Add repository' })).toBeFocused();
  }),
);

test(
  'an item that cannot be saved is marked, and Save names it',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const refused = async (message: string): Promise<void> => {
      await save(page).click();
      await expect(errors(page)).toHaveText(`Nothing saved yet. ${message}`);
      expect(await readConfig(globalFile(booted))).toMatchObject(GLOBAL);
      expect(await readConfig(conceptionFile(booted))).toEqual(CONCEPTION);
    };
    const [heading, site] = [0, 1].map((row) => listItems(page, 'repositories').nth(row));
    const launcher = listItems(page, 'agents').first();

    await openItem(launcher);
    await launcher.getByLabel('Id', { exact: true }).fill('');
    await refused('Launchers: “One” — an id is required.');
    await expect(launcher).toHaveAttribute('data-invalid', 'true');
    await launcher.locator('[aria-invalid="true"]').fill('one');

    await openItem(heading);
    await heading.locator('input').fill('');
    await refused('Repositories: item 1 — a heading needs a text.');
    await expect(heading).toHaveAttribute('data-invalid', 'true');
    await heading.locator('[aria-invalid="true"]').fill('Shops');

    await openItem(site);
    for (const label of ['Label', 'Run command', 'Name']) {
      await site.getByLabel(label, { exact: true }).fill('');
    }
    await refused('Repositories: “#site” — a name or path is required.');
    await expect(site).toHaveAttribute('data-invalid', 'true');
    await site.locator('[aria-invalid="true"]').fill('site');
    await saveAll(page);
    expect((await readConfig(conceptionFile(booted))).repositories).toEqual([
      { section: 'Shops' },
      { name: 'site', handle: 'site' },
      'tool',
    ]);
  }),
);

test(
  'a text dragged from a field of an open item does not drag the item',
  withSettings(async ({ window: page }) => {
    const [heading, site, tool] = [0, 1, 2].map((row) => listItems(page, 'repositories').nth(row));
    const dragged = page.locator('.settings-item--dragging');
    const centerOf = async (target: Locator): Promise<[number, number]> => {
      const { x, y, width, height } = (await target.boundingBox())!;
      return [x + width / 2, y + height / 2];
    };
    await openItem(site);
    const [name, label] = ['Name', 'Label'].map((field) => site.getByLabel(field, { exact: true }));
    await label.fill('');
    await name.dblclick({ position: { x: 14, y: 12 } });
    const { x, y } = (await name.boundingBox())!;
    await page.mouse.move(x + 14, y + 12);
    await page.mouse.down();
    await page.mouse.move(...(await centerOf(label)), { steps: 8 });
    await expect(dragged).toHaveCount(0);
    await page.mouse.up();
    // The text lands in the other field.
    await expect(label).toHaveValue('site');
    await expect(site.locator('.settings-item-head').first()).toBeVisible();

    await tool.locator('.settings-item-head').hover();
    await page.mouse.down();
    await page.mouse.move(...(await centerOf(heading)), { steps: 8 });
    await expect(dragged).toHaveCount(1);
    await page.mouse.up();
    await expect(heading.locator('b').first()).toHaveText('tool');
  }),
);

test(
  'the list of changes leads to the repository that changed, and marks its section',
  withSettings(async ({ window: page }) => {
    const marked = page.locator(
      '.settings-rail-item[aria-current="true"] .settings-rail-item-label',
    );
    const tool = listItems(page, 'repositories').nth(2);
    await openItem(tool);
    await tool.getByLabel('Run command').fill('make');
    await tool.locator('.settings-item-head').first().click();
    await page.locator('.settings-scroll').evaluate((scroller) => (scroller.scrollTop = 0));
    await expect(marked).toHaveText('Appearance');
    await changesButton(page).click();
    await changesList(page).getByRole('button', { name: 'Repositories', exact: true }).click();
    const head = tool.locator('.settings-item-head').first();
    await expect(head).toBeFocused();
    await expect(head).toBeInViewport();
    await expect(marked).toHaveText('Repositories');
    // Once the page stands still too.
    await page.waitForTimeout(300);
    await expect(marked).toHaveText('Repositories');
  }),
);

type Scope = 'global' | 'conception';
const settingsFile: Record<Scope, (booted: BootedApp) => string> = {
  global: globalFile,
  conception: conceptionFile,
};
const FILE_NAME: Record<Scope, string> = {
  global: 'settings.json',
  conception: '.condash/settings.json',
};

/** Change keys of a file as another program does. Gives its new text. */
async function rewrite(path: string, change: object): Promise<string> {
  const text = JSON.stringify({ ...(await readConfig(path)), ...change }, null, 2) + '\n';
  await writeFile(path, text);
  return text;
}
const back = (page: Page): Promise<void> =>
  page.getByRole('button', { name: 'Back', exact: true }).click();
const modal = (page: Page): Locator => page.locator('.settings-modal');

/** Open Settings on a file that another program wrote. */
const withFile =
  (
    scope: Scope,
    change: object,
    run: (booted: BootedApp, path: string, text: string) => Promise<void>,
  ): (() => Promise<void>) =>
  async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({ extraConfig: CONCEPTION, globalConfig: GLOBAL });
    try {
      const path = settingsFile[scope](booted);
      const text = await rewrite(path, change);
      await sendMenu(booted.app, 'open-settings');
      await run(booted, path, text);
    } finally {
      await booted.cleanup();
    }
  };

for (const [scope, nulls] of [
  ['global', { terminal: null }],
  ['global', { agents: null }],
  ['conception', { repositories: null }],
  ['conception', { long_lived_branches: null }],
] as [Scope, object][]) {
  test(
    `Settings opens on ${JSON.stringify(nulls)}, writes nothing by itself, and saves an edit`,
    withFile(scope, nulls, async (booted, path, text) => {
      const { window: page } = booted;
      await expect(page.locator('.settings-section[inert]')).toHaveCount(0);
      await expect(errors(page)).toHaveCount(0);
      await expect(changesButton(page)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(modal(page)).toHaveCount(0);
      expect(await readFile(path, 'utf8')).toBe(text);

      await openSettings(booted);
      const [label, value] =
        scope === 'global'
          ? ['Leave recent edits alone for', '35']
          : ['Repositories folder', '/tmp/other'];
      await page.getByLabel(label).fill(value);
      await saveAll(page);
      await back(page);
      await expect(modal(page)).toHaveCount(0);
      const saved = await readConfig(path);
      expect(JSON.stringify(saved)).toContain(value);
      for (const key of Object.keys(nulls)) expect(saved).not.toHaveProperty(key);
    }),
  );
}

for (const [scope, wrong, message] of [
  ['conception', { repositories: {} }, '“repositories” must be a list'],
  [
    'conception',
    { repositories: [{ submodules: {} }] },
    '“repositories[0].submodules” must be a list',
  ],
  ['global', { terminal: 'x' }, '“terminal” must be an object'],
] as [Scope, object, string][]) {
  test(
    `Settings names what is wrong in ${JSON.stringify(wrong)}, leaves the file alone, and closes`,
    withFile(scope, wrong, async ({ window: page }, path, text) => {
      await expect(errors(page)).toContainText(`Cannot read ${FILE_NAME[scope]} — ${message}.`);
      const usable = page.locator(
        `.settings-section[data-scope="${scope}"]:not([inert], #settings-section-recents)`,
      );
      await expect(usable).toHaveCount(0);
      await back(page);
      await expect(modal(page)).toHaveCount(0);
      expect(await readFile(path, 'utf8')).toBe(text);
    }),
  );
}

test(
  'a colour taken from the picker is staged, and once undone the window follows its file again',
  withSettings(async (booted) => {
    const { app, window: page } = booted;
    await openGroup(page, 'Colours');
    await page.getByRole('button', { name: 'Edit colours' }).click();
    await page.locator('.settings-color-picker').first().fill('#123456');
    await expect(page.getByLabel('Foreground', { exact: true })).toHaveValue('#123456');
    await changesButton(page).click();
    await expect(changesList(page)).toContainText('#123456');
    await changesList(page).getByRole('button', { name: /^Undo/ }).click();
    await expect(changesButton(page)).toHaveCount(0);

    await rewrite(globalFile(booted), { terminal: { shell: '/bin/dash' } });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('window-focused'),
    );
    await expect(page.getByLabel('Shell', { exact: true })).toHaveValue('/bin/dash');
  }),
);

test(
  'a launcher without an id key is shown, with its problem',
  withSettings(
    async (booted) => {
      const { window: page } = booted;
      const launcher = listItems(page, 'agents').first();
      await expect(launcher).toContainText('an id is required');
      await expect(launcher).toContainText('one --fast');
      await expect(launcher).toHaveAttribute('data-invalid', 'true');
      await openItem(launcher);
      await launcher.locator('[aria-invalid="true"]').fill('one');
      await saveAll(page);
      expect((await readConfig(globalFile(booted))).agents).toEqual([
        { id: 'one', label: '', command: 'one --fast' },
      ]);
    },
    async (booted) => {
      await rewrite(globalFile(booted), { agents: [{ command: 'one --fast' }] });
    },
  ),
);

test(
  'a list that another program turns into null during an edit is gone, and the edit is saved',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const path = conceptionFile(booted);
    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await page.getByLabel('Repositories folder').blur();
    await rewrite(path, { repositories: null, long_lived_branches: null });
    await saveAll(page);
    expect(await readConfig(path)).toEqual({
      workspace_path: '/tmp/other',
      retired_apps: CONCEPTION.retired_apps,
    });
    // Without an edit, the window follows the file.
    await rewrite(path, { workspace_path: '/tmp/third', repositories: null });
    await expect(page.getByLabel('Repositories folder')).toHaveValue('/tmp/third');
    await back(page);
    await expect(modal(page)).toHaveCount(0);
  }),
);

test(
  'a list that another program turns into an object holds back the save, and Settings still closes',
  withSettings(async (booted) => {
    const { window: page } = booted;
    const path = conceptionFile(booted);
    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await page.getByLabel('Repositories folder').blur();
    const text = await rewrite(path, { repositories: {} });
    await save(page).click();
    await expect(errors(page).filter({ hasText: 'File on disk has drifted' })).toHaveCount(1);
    expect(await readFile(path, 'utf8')).toBe(text);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(errors(page)).toContainText(
      'Cannot read .condash/settings.json again — “repositories” must be a list.',
    );
    await expect(listItems(page, 'repositories')).toHaveCount(3);

    await page.getByLabel('Repositories folder').fill('/tmp/other');
    await back(page);
    await page.getByRole('button', { name: 'Discard and close' }).click();
    await expect(modal(page)).toHaveCount(0);
    expect(await readFile(path, 'utf8')).toBe(text);
  }),
);

for (const theme of ['light', 'dark']) {
  test(`nothing is cut or overflows at 1400, 900 and 600 px in the ${theme} theme`, async () => {
    test.setTimeout(90_000);
    const booted = await bootApp({
      extraConfig: CONCEPTION,
      globalConfig: { ...GLOBAL, theme },
    });
    try {
      const { window: page } = booted;
      await page.setViewportSize({ width: 1400, height: 900 });
      await openSettings(booted);
      const closed = page.locator('.settings-group-head[aria-expanded="false"]');
      while (await closed.count()) await closed.first().click();
      await page.getByRole('button', { name: 'Edit colours' }).click();
      await openItem(listItems(page, 'repositories').nth(1));
      await openItem(listItems(page, 'agents').first());
      await page.getByLabel('Font size', { exact: true }).fill('400');
      await page.getByLabel('Repositories folder').fill(`/tmp/${'long-name/'.repeat(12)}`);
      await page.getByLabel('Repositories folder').blur();
      const overflowing = (): Promise<string[]> =>
        page.evaluate(() => {
          const boxes = [
            document.documentElement,
            ...document.querySelectorAll<HTMLElement>(
              '.settings-modal :is(header, section, nav, li, label, .settings-search-bar, ' +
                '.settings-scroll, .settings-line, .settings-line-control, .settings-items, ' +
                '.settings-item-form, .settings-unsaved)',
            ),
          ];
          const modal = document.querySelector('.settings-modal')!.getBoundingClientRect();
          const wide = boxes.filter(
            (box) =>
              box.checkVisibility() &&
              box.clientWidth > 0 &&
              (box.scrollWidth > box.clientWidth + 1 ||
                box.getBoundingClientRect().right > Math.ceil(modal.right)),
          );
          return wide.map(
            (box) =>
              `${box.tagName}.${box.className} ${box.dataset.setting ?? ''}: ` +
              `${box.scrollWidth} in ${box.clientWidth}`,
          );
        });
      for (const width of [1400, 900, 600]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await overflowing(), `${width} px`).toEqual([]);
        await changesButton(page).click();
        expect(await overflowing(), `${width} px, unsaved changes`).toEqual([]);
        await page.keyboard.press('Escape');
        await search(page).fill('e');
        expect(await overflowing(), `${width} px, search`).toEqual([]);
        await search(page).fill('');
        const isHintCut = await search(page).evaluate((input: HTMLInputElement) => {
          const { font, paddingLeft, paddingRight } = getComputedStyle(input);
          const context = document.createElement('canvas').getContext('2d')!;
          context.font = font;
          const room = input.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
          return context.measureText(input.placeholder).width > room;
        });
        expect(isHintCut, `${width} px, hint of the search`).toBe(false);
      }
    } finally {
      await booted.cleanup();
    }
  });
}
