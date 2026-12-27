import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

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
  /** The key that the field writes. None in a list of plain texts. */
  key?: string;
  /** The field to type in next, and its key. */
  next: { row: number; field: number; key?: string };
  /** What Tab reaches from the field, when it is not the next field. */
  tabStop?: string;
  /** The list in a settings file. */
  read: (files: { global: any; conception: any }) => Item[];
  /** A list whose rows do not move. */
  isFixed?: boolean;
}

async function expand(row: Locator): Promise<void> {
  await row.locator('.settings-repo-toggle').first().click();
  await expect(row.locator('.settings-repo-row-detail').first()).toBeVisible();
}

const topRepos = (modal: Locator): Locator =>
  modal.locator('#settings-section-repositories .settings-bucket > .settings-repo-row');

/** A repository that has nothing but its name is saved as that name. */
const reposOf = (repos: any[]): Item[] =>
  repos.map((repo) => {
    if (typeof repo === 'string') return { name: repo };
    return repo.submodules ? { ...repo, submodules: reposOf(repo.submodules) } : repo;
  });

const actionRows =
  (group: string) =>
  async ({ modal }: Settings): Promise<Locator> => {
    const subgroup = modal.locator(`[data-subgroup-id="global.terminal.${group}"]`);
    await subgroup.locator('summary').click();
    return subgroup.locator('.settings-launcher-row');
  };

const LISTS: Record<string, ListCase> = {
  launchers: {
    rows: async ({ modal }) => modal.locator('.settings-agent-card'),
    row: 0,
    field: 0,
    key: 'label',
    next: { row: 0, field: 1, key: 'command' },
    read: ({ global }) => global.agents,
  },
  repositories: {
    rows: async ({ modal }) => {
      await expand(topRepos(modal).nth(1));
      return topRepos(modal);
    },
    row: 1,
    field: 3,
    key: 'label',
    next: { row: 1, field: 4, key: 'run' },
    read: ({ conception }) => reposOf(conception.repositories),
  },
  'sections of the repositories': {
    rows: async ({ modal }) => topRepos(modal),
    row: 0,
    field: 0,
    key: 'section',
    next: { row: 1, field: 0, key: 'name' },
    tabStop: '[title="Move down"]',
    read: ({ conception }) => reposOf(conception.repositories),
  },
  'sub repos': {
    rows: async ({ modal }) => {
      const parent = topRepos(modal).nth(1);
      await expand(parent);
      const rows = parent.locator('.settings-repo-submodules > .settings-repo-row');
      await expand(rows.first());
      return rows;
    },
    row: 0,
    field: 3,
    key: 'label',
    next: { row: 0, field: 4, key: 'run' },
    read: ({ conception }) =>
      reposOf(conception.repositories.find((repo: any) => repo.submodules).submodules),
  },
  'project actions': {
    rows: actionRows('project-actions'),
    row: 0,
    field: 0,
    key: 'label',
    next: { row: 0, field: 1, key: 'template' },
    read: ({ global }) => global.terminal.projectActions,
  },
  'new project actions': {
    rows: actionRows('new-project-actions'),
    row: 0,
    field: 0,
    key: 'label',
    next: { row: 0, field: 1, key: 'template' },
    read: ({ global }) => global.terminal.newProjectActions,
  },
  'protected branches': {
    rows: async ({ window }) =>
      window.locator('.settings-list-row').filter({ has: window.getByLabel(/^Branch pattern/) }),
    row: 0,
    field: 0,
    next: { row: 1, field: 0 },
    tabStop: 'button',
    read: ({ conception }) => conception.long_lived_branches,
    isFixed: true,
  },
};

async function openSettings(): Promise<Settings> {
  const booted = await bootApp({ globalConfig: GLOBAL_CONFIG, extraConfig: CONCEPTION_CONFIG });
  await sendMenu(booted.app, 'open-settings');
  const modal = booted.window.locator('.settings-modal');
  await expect(modal.locator('.settings-search')).toBeFocused();
  return { booted, window: booted.window, modal };
}

/** Save, and compare what a list holds in its settings file. */
async function expectSaved(
  { booted, modal }: Settings,
  read: ListCase['read'],
  expected: Item[],
): Promise<void> {
  await modal.locator('.settings-save').click();
  await expect(modal.locator('.settings-save')).toBeDisabled();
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
function edited(list: ListCase, edit: (items: Item[]) => void): Item[] {
  const items = structuredClone(
    list.read({ global: GLOBAL_CONFIG, conception: CONCEPTION_CONFIG }),
  );
  edit(items);
  return items;
}

function write(items: Item[], row: number, key: string | undefined, value: string): void {
  if (key) (items[row] as Record<string, unknown>)[key] = value;
  else items[row] = value;
}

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
        await expect(rows.nth(row).locator(tabStop).first()).toBeFocused();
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
      if (list.isFixed) {
        await rows.nth(row).getByTitle('Remove').click();
        await expect(rows).toHaveCount(1);
      } else {
        await rows.nth(row).getByTitle('Move down').first().click();
        const moved = rows.nth(row + 1);
        await expect(moved.locator('input[type="text"]').nth(field)).toHaveValue('typed');
        // The row goes on from its new place.
        await moved.locator('input[type="text"]').nth(field).click();
        await window.keyboard.press('End');
        await window.keyboard.type(' more');
        await window.keyboard.press('Tab');
      }
      await expectSaved(
        settings,
        read,
        edited(list, (items) => {
          write(items, row, key, 'typed more');
          const [item] = items.splice(row, 1);
          if (!list.isFixed) items.splice(row + 1, 0, item);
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
    const rows = topRepos(modal);
    const name = (row: number): Locator => rows.nth(row).locator('.settings-repo-name').first();
    await expand(rows.nth(1));
    await rows.nth(1).locator('input[type="text"]').nth(3).click();
    await window.keyboard.type('typed');
    await rows.nth(1).getByTitle('Move down').first().click();
    await expect(name(2)).toHaveValue('site');
    await expect(rows.locator('.settings-repo-row-detail')).toHaveCount(1);
    await expect(rows.nth(2).locator('.settings-repo-row-detail')).toBeVisible();
    await rows.nth(1).getByTitle('Remove').click();
    await expect(name(1)).toHaveValue('site');
    await expect(rows.nth(1).locator('.settings-repo-row-detail')).toBeVisible();
    // Saving reads the file again, and keeps the rows.
    await expectSaved(settings, LISTS.repositories.read, [
      { section: 'Sites' },
      { name: 'site', label: 'typed', submodules: [{ name: 'front' }, { name: 'back' }] },
    ]);
    await expect(rows.nth(1).locator('.settings-repo-row-detail')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('a new action filled from its last field keeps its row', async () => {
  const settings = await openSettings();
  const { booted, window } = settings;
  try {
    const rows = await LISTS['project actions'].rows(settings);
    await settings.modal
      .locator('[data-subgroup-id="global.terminal.project-actions"]')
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

for (const { title, add, rows, field } of [
  {
    title: 'a launcher with a label and no id',
    add: '+ Add agent',
    rows: (modal: Locator) => modal.locator('.settings-agent-card'),
    field: 0,
  },
  { title: 'a repository with a label and no name', add: '+ Add repo', rows: topRepos, field: 3 },
]) {
  test(`${title}: the click that leaves the label acts`, async () => {
    const { booted, window, modal } = await openSettings();
    try {
      const addButton = modal.getByRole('button', { name: add, exact: true });
      const count = await rows(modal).count();
      await addButton.click();
      const added = rows(modal).nth(count);
      await expect(added).toBeVisible();
      if (field > 0) await expand(added);
      const label = added.locator('input[type="text"]').nth(field);
      await label.click();
      await window.keyboard.type('typed');
      await addButton.click();
      await expect(rows(modal)).toHaveCount(count + 2);
      await expect(label).toHaveValue('typed');
      await expect(added).toHaveAttribute('data-invalid', 'true');
      await expect(added).toContainText('required');
    } finally {
      await booted.cleanup();
    }
  });
}
