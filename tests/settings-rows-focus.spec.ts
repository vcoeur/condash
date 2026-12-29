import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { listItems, openGroup, openItem, settingLine } from './fixtures/settings-window';

/** Leaving a field of a list in Settings saves its value, and loses neither the next key
 *  nor the click that left it. Real keys and clicks only. */

type Item = string | Record<string, unknown>;

const GLOBAL_CONFIG = {
  agents: [
    { id: 'first', label: 'First', command: 'one' },
    { id: 'second', label: 'Second', command: 'two' },
  ],
  terminal: {
    memory: { enabled: false },
    projectActions: [
      { label: 'First', template: 'one' },
      { label: 'Second', template: 'two' },
    ],
    newProjectActions: [
      { label: 'First', template: 'one' },
      { label: 'Second', template: 'two' },
    ],
  },
};
const CONCEPTION_CONFIG = {
  long_lived_branches: ['main', 'release'],
  repositories: [
    { section: 'Sites' },
    { name: 'site', submodules: [{ name: 'front' }, { name: 'back' }] },
    { name: 'tool' },
  ],
};

interface Settings {
  booted: BootedApp;
  window: Page;
  modal: Locator;
}

interface ListCase {
  /** The rows of the list, once they are on screen. */
  rows: (settings: Settings) => Promise<Locator>;
  /** The row to type in, and the place of its field among the text fields of the row. */
  row: number;
  field: number;
  /** The key that the field writes. */
  key: string;
  /** The field to type in next, and its key. */
  next: { row: number; field: number; key: string };
  /** The button that Tab reaches from the field, when it is not the next field. */
  tabStop?: string;
  /** The list in a settings file. */
  read: (files: { global: any; conception: any }) => Item[];
  /** The settings in which the row has a neighbour of its own kind. */
  withNeighbour?: Record<string, unknown>;
}

/** A repository that has nothing but its name is saved as that name. */
const reposOf = (repos: any[]): Item[] =>
  repos.map((repo) => {
    if (typeof repo === 'string') return { name: repo };
    return repo.submodules ? { ...repo, submodules: reposOf(repo.submodules) } : repo;
  });

const actionRows =
  (key: string) =>
  async ({ window }: Settings): Promise<Locator> => {
    await openGroup(window, 'Project menu actions');
    await openItem(listItems(window, key).first());
    return listItems(window, key);
  };

const LISTS: Record<string, ListCase> = {
  launchers: {
    rows: async ({ window }) => {
      await openItem(listItems(window, 'agents').first());
      return listItems(window, 'agents');
    },
    row: 0,
    field: 0,
    key: 'label',
    next: { row: 0, field: 1, key: 'id' },
    read: ({ global }) => global.agents,
  },
  repositories: {
    rows: async ({ window }) => {
      await openItem(listItems(window, 'repositories').nth(1));
      return listItems(window, 'repositories');
    },
    row: 1,
    field: 4,
    key: 'label',
    next: { row: 1, field: 5, key: 'force_stop' },
    read: ({ conception }) => reposOf(conception.repositories),
  },
  'sections of the repositories': {
    rows: async ({ window }) => {
      await openItem(listItems(window, 'repositories').nth(0));
      await openItem(listItems(window, 'repositories').nth(1));
      return listItems(window, 'repositories');
    },
    row: 0,
    field: 0,
    key: 'section',
    next: { row: 1, field: 0, key: 'name' },
    tabStop: 'Move down',
    withNeighbour: { repositories: [{ section: 'Sites' }, { section: 'Tools' }, { name: 'site' }] },
    read: ({ conception }) => reposOf(conception.repositories),
  },
  'sub repos': {
    rows: async ({ window }) => {
      const parent = listItems(window, 'repositories').nth(1);
      await openItem(parent);
      const rows = parent.locator('.settings-sub-repos .settings-item');
      await openItem(rows.first());
      return rows;
    },
    row: 0,
    field: 4,
    key: 'label',
    next: { row: 0, field: 5, key: 'force_stop' },
    read: ({ conception }) =>
      reposOf(conception.repositories.find((repo: any) => repo.submodules).submodules),
  },
  'project actions': {
    rows: actionRows('terminal.projectActions'),
    row: 0,
    field: 0,
    key: 'label',
    next: { row: 0, field: 1, key: 'template' },
    read: ({ global }) => global.terminal.projectActions,
  },
  'new project actions': {
    rows: actionRows('terminal.newProjectActions'),
    row: 0,
    field: 0,
    key: 'label',
    next: { row: 0, field: 1, key: 'template' },
    read: ({ global }) => global.terminal.newProjectActions,
  },
};

async function openSettings(
  conception: Record<string, unknown> = CONCEPTION_CONFIG,
): Promise<Settings> {
  const booted = await bootApp({ globalConfig: GLOBAL_CONFIG, extraConfig: conception });
  await sendMenu(booted.app, 'open-settings');
  const modal = booted.window.locator('.settings-modal');
  await expect(modal.locator('.settings-search')).toBeFocused();
  return { booted, window: booted.window, modal };
}

/** Save, and compare what a list holds in its settings file. */
async function expectSaved(
  settings: Settings,
  read: ListCase['read'],
  expected: Item[],
): Promise<void> {
  const save = settings.modal.locator('.settings-save');
  await save.click();
  await expect(save).toBeDisabled();
  await expectOnDisk(settings, read, expected);
}

async function expectOnDisk(
  { booted }: Settings,
  read: ListCase['read'],
  expected: Item[],
): Promise<void> {
  const parse = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));
  await expect
    .poll(async () =>
      read({
        global: await parse(join(booted.userDataDir, 'condash', 'settings.json')),
        conception: await parse(join(booted.conceptionDir, '.condash', 'settings.json')),
      }),
    )
    .toEqual(expected);
}

/** The items of a list as they are at first, changed by `edit`. */
function edited(
  list: ListCase,
  edit: (items: Item[]) => void,
  conception: Record<string, unknown> = CONCEPTION_CONFIG,
): Item[] {
  const items = structuredClone(list.read({ global: GLOBAL_CONFIG, conception }));
  edit(items);
  return items;
}

function write(items: Item[], row: number, key: string, value: string): void {
  (items[row] as Record<string, unknown>)[key] = value;
}

const button = (row: Locator, name: string): Locator =>
  row.getByRole('button', { name, exact: true }).first();

for (const [title, list] of Object.entries(LISTS)) {
  const { row, field, key, next, tabStop, read } = list;
  const start = async (): Promise<{ settings: Settings; rows: Locator; typed: Locator }> => {
    const settings = await openSettings();
    const rows = await list.rows(settings);
    const typed = rows.nth(row).locator('input[type="text"]').nth(field);
    await typed.click();
    await settings.window.keyboard.press('Control+a');
    await settings.window.keyboard.type('typed');
    return { settings, rows, typed };
  };

  test(`${title}: a typed value then Tab goes on to the next control`, async () => {
    const { settings, rows, typed } = await start();
    const { booted, window } = settings;
    try {
      await window.keyboard.press('Tab');
      if (tabStop) {
        await expect(button(rows.nth(row), tabStop)).toBeFocused();
        await window.keyboard.press('Shift+Tab');
        await expect(typed).toBeFocused();
        await window.keyboard.press('End');
        await window.keyboard.type(' more');
      } else {
        await window.keyboard.press('Control+a');
        await window.keyboard.type('next');
      }
      await expect(typed).toHaveValue(tabStop ? 'typed more' : 'typed');
      await window.keyboard.press('Tab');
      await expectSaved(
        settings,
        read,
        edited(list, (items) => {
          write(items, row, key, tabStop ? 'typed more' : 'typed');
          if (!tabStop) write(items, next.row, next.key, 'next');
        }),
      );
    } finally {
      await booted.cleanup();
    }
  });

  test(`${title}: a typed value then a click on the next field types there`, async () => {
    const { settings, rows } = await start();
    const { booted, window } = settings;
    try {
      await rows.nth(next.row).locator('input[type="text"]').nth(next.field).click();
      await window.keyboard.press('Control+a');
      await window.keyboard.type('next');
      await window.keyboard.press('Tab');
      await expectSaved(
        settings,
        read,
        edited(list, (items) => {
          write(items, row, key, 'typed');
          write(items, next.row, next.key, 'next');
        }),
      );
    } finally {
      await booted.cleanup();
    }
  });

  test(`${title}: a typed value then a click on a button of its row acts`, async () => {
    const { settings, rows } = await start();
    const { booted, window } = settings;
    try {
      await button(rows.nth(row), 'Move down').click();
      const moved = rows.nth(row + 1);
      await expect(moved.locator('input[type="text"]').nth(field)).toHaveValue('typed');
      // The row goes on from its new place.
      await moved.locator('input[type="text"]').nth(field).click();
      await window.keyboard.press('End');
      await window.keyboard.type(' more');
      await window.keyboard.press('Tab');
      await expectSaved(
        settings,
        read,
        edited(list, (items) => {
          write(items, row, key, 'typed more');
          const [item] = items.splice(row, 1);
          items.splice(row + 1, 0, item);
        }),
      );
    } finally {
      await booted.cleanup();
    }
  });
}

test('an open repository stays open where it moves, and as another is removed', async () => {
  const settings = await openSettings();
  const { booted, window, modal } = settings;
  try {
    const rows = listItems(window, 'repositories');
    const name = (row: number): Locator => rows.nth(row).getByLabel('Name', { exact: true });
    const openForms = modal.locator('[data-setting="repositories"] .settings-item-form');
    await openItem(rows.nth(1));
    await rows.nth(1).getByLabel('Label', { exact: true }).click();
    await window.keyboard.type('typed');
    await button(rows.nth(1), 'Move down').click();
    await expect(name(2)).toHaveValue('site');
    await expect(openForms).toHaveCount(1);
    await openItem(rows.nth(1));
    await button(rows.nth(1), 'Remove').click();
    await expect(name(1)).toHaveValue('site');
    await expect(openForms).toHaveCount(1);
    // Saving reads the file again, and keeps the rows.
    await expectSaved(settings, LISTS.repositories.read, [
      { section: 'Sites' },
      { name: 'site', label: 'typed', submodules: [{ name: 'front' }, { name: 'back' }] },
    ]);
    await expect(name(1)).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('a new action filled from its last field keeps its row', async () => {
  const settings = await openSettings();
  const { booted, window } = settings;
  try {
    const rows = await LISTS['project actions'].rows(settings);
    await settingLine(window, 'terminal.projectActions')
      .getByRole('button', { name: '+ Add action' })
      .click();
    await expect(rows).toHaveCount(3);
    const fields = rows.nth(2).locator('input[type="text"]');
    await fields.nth(2).click();
    await window.keyboard.type('first');
    for (const [field, text] of [
      [1, 'three'],
      [0, 'Third'],
    ] as const) {
      await fields.nth(field).click();
      await window.keyboard.type(text);
    }
    await window.keyboard.press('Tab');
    await expectSaved(settings, LISTS['project actions'].read, [
      ...GLOBAL_CONFIG.terminal.projectActions,
      { label: 'Third', template: 'three', agent: 'first' },
    ]);
  } finally {
    await booted.cleanup();
  }
});

for (const { title, add, key } of [
  { title: 'a launcher with a label and no id', add: '+ Add launcher', key: 'agents' },
  { title: 'a repository with a label and no name', add: '+ Add repository', key: 'repositories' },
]) {
  test(`${title}: the click that leaves the label acts`, async () => {
    const { booted, window, modal } = await openSettings();
    try {
      const rows = listItems(window, key);
      const addButton = modal.getByRole('button', { name: add, exact: true });
      // Settings opens before it has read its files.
      await expect(rows).not.toHaveCount(0);
      const count = await rows.count();
      await addButton.click();
      const added = rows.nth(count);
      // It opens to be filled.
      await expect(added.locator('input').first()).toBeFocused();
      const label = added.getByLabel('Label', { exact: true });
      await label.click();
      await window.keyboard.type('typed');
      await addButton.click();
      await expect(rows).toHaveCount(count + 2);
      await expect(label).toHaveValue('typed');
      await expect(added).toHaveAttribute('data-invalid', 'true');
      await expect(added).toContainText('required');
    } finally {
      await booted.cleanup();
    }
  });
}

const TYPINGS: Record<string, (field: Locator) => Promise<void>> = {
  'typed then erased': async (field) => {
    await field.press('End');
    await field.pressSequentially('x');
    await field.press('Backspace');
  },
  'typed then typed again as it was': async (field) => {
    const value = await field.inputValue();
    await field.press('Control+a');
    await field.pressSequentially(value);
  },
};

/** What the first field of a row holds is what names it in its file. */
const firstField = (row: Locator): Locator => row.locator('input[type="text"]').first();

for (const [title, list] of Object.entries(LISTS)) {
  for (const [typing, type] of Object.entries(TYPINGS)) {
    for (const act of ['Move down', 'Remove']) {
      test(`${title}: a value ${typing}, then ${act}, changes no other row`, async () => {
        const settings = await openSettings(list.withNeighbour);
        try {
          const rows = await list.rows(settings);
          const field = firstField(rows.nth(list.row));
          await field.click();
          await type(field);
          await button(rows.nth(list.row), act).click();
          await expectSaved(
            settings,
            list.read,
            edited(
              list,
              (items) => {
                const [item] = items.splice(list.row, 1);
                if (act === 'Move down') items.splice(list.row + 1, 0, item);
              },
              list.withNeighbour,
            ),
          );
        } finally {
          await settings.booted.cleanup();
        }
      });
    }
  }

  test(`${title}: Save reached with the keyboard from the field saves what is typed`, async () => {
    const settings = await openSettings();
    const { booted, window, modal } = settings;
    try {
      const field = (await list.rows(settings))
        .nth(list.row)
        .locator('input[type="text"]')
        .nth(list.field);
      await field.click();
      await window.keyboard.press('Control+a');
      await window.keyboard.type('typed');
      const save = modal.locator('.settings-save');
      const isOnSave = (): Promise<boolean> =>
        save.evaluate((button) => button === document.activeElement);
      for (let presses = 0; presses < 200 && !(await isOnSave()); presses++) {
        await window.keyboard.press('Shift+Tab');
      }
      await expect(save).toBeFocused();
      await window.keyboard.press('Enter');
      await expect(save).toBeDisabled();
      await expectOnDisk(
        settings,
        list.read,
        edited(list, (items) => write(items, list.row, list.key, 'typed')),
      );
    } finally {
      await booted.cleanup();
    }
  });
}

/** Save while a field keeps the focus, then type in it before the file is written. */
async function saveThenType(modal: Locator, field: Locator, text: string): Promise<void> {
  const input = await field.elementHandle();
  await modal.locator('.settings-save').evaluate(
    (save, { input, text }) => {
      (save as HTMLButtonElement).click();
      (input as HTMLInputElement).focus();
      document.execCommand('insertText', false, text);
    },
    { input, text },
  );
}

test('a value typed during a save stays in its field, and is saved next', async () => {
  const settings = await openSettings();
  const { booted, window, modal } = settings;
  try {
    const labels = firstField((await LISTS.launchers.rows(settings)).first());
    await labels.click();
    await window.keyboard.type('A ');
    await saveThenType(modal, labels, 'B ');
    await expect(labels).toHaveValue(/B /);
    await expect(modal.locator('.settings-save')).toBeEnabled();
    const typed = await labels.inputValue();
    await window.keyboard.press('Tab');
    await expectSaved(
      settings,
      LISTS.launchers.read,
      edited(LISTS.launchers, (items) => write(items, 0, 'label', typed)),
    );
  } finally {
    await booted.cleanup();
  }
});

test('a value typed in a row that its file no longer has is dropped with the row', async () => {
  const settings = await openSettings();
  const { booted, window, modal } = settings;
  try {
    const rows = await LISTS.repositories.rows(settings);
    await modal.getByRole('textbox', { name: /^Worktrees folder/ }).click();
    await window.keyboard.type('/tmp/worktrees');
    await window.keyboard.press('Tab');
    const path = join(booted.conceptionDir, '.condash', 'settings.json');
    const onDisk = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...onDisk, repositories: [{ name: 'tool' }] }, null, 2));
    await saveThenType(modal, firstField(rows.nth(1)), 'typed');
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('.settings-item-head b')).toHaveText('tool');
    await expect(modal.locator('.settings-save')).toBeDisabled();
    await expectOnDisk(settings, LISTS.repositories.read, [{ name: 'tool' }]);
  } finally {
    await booted.cleanup();
  }
});

test('Escape in a field asks about unsaved edits only when its text has changed', async () => {
  const settings = await openSettings();
  const { booted, window, modal } = settings;
  try {
    const question = window.locator('.settings-confirm');
    const field = firstField((await LISTS.repositories.rows(settings)).nth(1));
    await field.click();
    await window.keyboard.press('Control+a');
    await window.keyboard.type('typed');
    await window.keyboard.press('Escape');
    await expect(question.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await window.keyboard.press('Tab');
    await window.keyboard.press('Tab');
    await expect(question.getByRole('button', { name: 'Save and close' })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(modal).toHaveCount(0);
    await expectOnDisk(
      settings,
      LISTS.repositories.read,
      edited(LISTS.repositories, (items) => write(items, 1, 'name', 'typed')),
    );

    await sendMenu(booted.app, 'open-settings');
    await expect(modal.locator('.settings-search')).toBeFocused();
    await firstField((await LISTS.repositories.rows(settings)).nth(1)).click();
    await window.keyboard.type('x');
    await expect(modal.locator('.settings-save')).toBeEnabled();
    await window.keyboard.press('Backspace');
    await window.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a text typed then erased outside the lists leaves nothing to save', async () => {
  const { booted, window, modal } = await openSettings();
  try {
    const save = modal.locator('.settings-save');
    for (const field of [
      modal.getByRole('textbox', { name: /^Worktrees folder/ }),
      modal.getByLabel('Main editor command'),
      modal.getByRole('textbox', { name: /^Shell/ }).first(),
    ]) {
      await field.click();
      await window.keyboard.type('x');
      await expect(save).toBeEnabled();
      await window.keyboard.press('Backspace');
      await window.keyboard.press('Tab');
      await expect(save).toBeDisabled();
    }
  } finally {
    await booted.cleanup();
  }
});

const BRANCHES = { long_lived_branches: ['main', 'release'] };
const readBranches: ListCase['read'] = ({ conception }) => conception.long_lived_branches;

for (const way of ['Tab', 'a click on another field', 'the keyboard on Save']) {
  test(`protected branches typed, then ${way}: they are saved, one per line`, async () => {
    const settings = await openSettings(BRANCHES);
    const { booted, window, modal } = settings;
    try {
      const branches = modal.getByLabel('Protected branches', { exact: true });
      const worktrees = modal.getByLabel('Worktrees folder', { exact: true });
      const save = modal.locator('.settings-save');
      await expect(branches).toHaveValue('main\nrelease');
      await branches.click();
      await window.keyboard.press('Control+End');
      await window.keyboard.press('Enter');
      await window.keyboard.type('hotfix/*');
      if (way === 'Tab') {
        await window.keyboard.press('Tab');
        await expect(branches).not.toBeFocused();
      } else if (way === 'a click on another field') {
        await worktrees.click();
        await expect(worktrees).toBeFocused();
      } else {
        const isOnSave = (): Promise<boolean> =>
          save.evaluate((element) => element === document.activeElement);
        for (let presses = 0; presses < 200 && !(await isOnSave()); presses++) {
          await window.keyboard.press('Shift+Tab');
        }
        await window.keyboard.press('Enter');
        await expect(save).toBeDisabled();
      }
      const saved = ['main', 'release', 'hotfix/*'];
      if (await save.isEnabled()) await expectSaved(settings, readBranches, saved);
      else await expectOnDisk(settings, readBranches, saved);
    } finally {
      await booted.cleanup();
    }
  });
}

test('a blank branch is not written, and leaves nothing to save', async () => {
  const settings = await openSettings(BRANCHES);
  const { booted, window, modal } = settings;
  try {
    const branches = modal.getByLabel('Protected branches', { exact: true });
    await branches.click();
    await window.keyboard.press('Control+End');
    await window.keyboard.type('\n  \n');
    await window.keyboard.press('Tab');
    await expect(branches).toHaveValue('main\nrelease');
    await expect(modal.locator('.settings-save')).toBeDisabled();
    await expectOnDisk(settings, readBranches, BRANCHES.long_lived_branches);
    await window.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});
