import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';

/** Switching to another conception asks about the text that is not saved, keeps all of
 *  it when the answer is no, and leaves no window on the conception it left. */

const NOTE = '# Curlew\n\nFirst line.\n';
const HTML_NOTE =
  '<!doctype html>\n<meta charset="utf-8">\n<title>Heron</title>\n<h1>Heron</h1>' +
  '<fieldset class="question" name="q"><legend>q</legend><textarea></textarea></fieldset>';
const MDX_NOTE =
  '---\ntitle: Magpie\nkind: review\n---\n\n' +
  '<QuestionForm id="oq" questions={[{ id: "q1", title: "Why", mode: "freeform" }]} />\n';
const WORKSPACE = '/tmp/first-workspace';

type Fixture = BootedApp & {
  second: string;
  switchTo: (path: string) => Promise<void>;
  /** The files of both conceptions, by path. */
  files: () => Promise<Record<string, string>>;
};

async function writeNotes(root: string): Promise<void> {
  await mkdir(join(root, 'resources'), { recursive: true });
  await writeFile(join(root, 'resources', 'curlew.md'), NOTE);
  await writeFile(join(root, 'resources', 'heron.note.html'), HTML_NOTE);
  await writeFile(join(root, 'resources', 'magpie.mdx'), MDX_NOTE);
}

async function filesUnder(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const folder of ['projects', 'resources', '.condash']) {
    const entries = await readdir(join(root, folder), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isFile() && /(\.md|\.mdx|\.html|\/settings\.json)$/.test(path)) {
        files[path] = await readFile(path, 'utf8');
      }
    }
  }
  return files;
}

/** @param isSecondInVariable Start on the second conception, by CONDASH_CONCEPTION_PATH;
 *  the settings file names the first. */
async function boot(isSecondInVariable = false): Promise<Fixture> {
  const second = await mkdtemp(join(tmpdir(), 'condash-test-second-'));
  const project = join(second, 'projects', '2026-05', '2026-05-01-second');
  await mkdir(project, { recursive: true });
  await writeFile(
    join(project, 'README.md'),
    '---\ndate: 2026-05-01\nkind: project\nstatus: now\n---\n\n# Second project\n\n## Goal\n\nOpen me.\n',
  );
  await mkdir(join(second, '.condash'));
  await writeFile(join(second, '.condash', 'settings.json'), '{}\n');
  await writeNotes(second);
  const booted = await bootApp({
    prepare: writeNotes,
    env: isSecondInVariable ? { CONDASH_CONCEPTION_PATH: second } : {},
    globalConfig: {
      theme: 'light',
      layout: { projects: true, working: 'resources', terminal: false },
      welcome: { dismissed: true },
      terminal: { shell: '/bin/sh', memory: { enabled: false } },
    },
  });
  await booted.window.setViewportSize({ width: 1280, height: 900 });
  return {
    ...booted,
    second,
    switchTo: (path) =>
      booted.app.evaluate(({ BrowserWindow }, target) => {
        BrowserWindow.getAllWindows()[0].webContents.send('menu-open-recent', target);
      }, path),
    files: async () => ({
      ...(await filesUnder(booted.conceptionDir)),
      ...(await filesUnder(second)),
    }),
    cleanup: async () => {
      await booted.cleanup();
      await rm(second, { recursive: true, force: true });
    },
  };
}

const withFixture = (run: (fixture: Fixture) => Promise<void>) => async (): Promise<void> => {
  const fixture = await boot();
  try {
    await run(fixture);
  } finally {
    await fixture.cleanup();
  }
};

/** What the folder picker answers from now on; null when it is cancelled. */
const choose = (app: Fixture['app'], path: string | null): Promise<void> =>
  app.evaluate(({ dialog }, chosen) => {
    const probe = globalThis as { pickers?: number };
    dialog.showOpenDialog = async () => {
      probe.pickers = (probe.pickers ?? 0) + 1;
      return { canceled: chosen === null, filePaths: chosen === null ? [] : [chosen] };
    };
  }, path);

const windows = (page: Page): Locator => page.locator('.modal-backdrop');
const conception = (page: Page): Locator => page.locator('.status-bar-path');

/** The whole app is on the second conception, and works there. */
async function expectSwitched({ window: page, second }: Fixture): Promise<void> {
  await expect(conception(page)).toHaveText(second);
  await expect(windows(page)).toHaveCount(0);
  await page.locator('article.row', { hasText: 'Second project' }).click();
  await expect(page.locator('.project-tab', { hasText: 'Second project' })).toBeVisible();
  await expect(page.getByText('Open me.')).toBeVisible();
}

/** Nothing moved: neither the renderer nor main. */
async function expectNotSwitched({ window: page, conceptionDir }: Fixture): Promise<void> {
  await expect(conception(page)).toHaveText(conceptionDir);
  expect(await page.evaluate(() => window.condash.getConceptionPath())).toBe(conceptionDir);
}

async function openCard(page: Page, name: string): Promise<void> {
  await page.locator('.resources-card', { hasText: name }).locator('.resources-card-body').click();
}

interface Typed {
  /** What holds the focus and the text. */
  field: Locator;
  question: Locator;
  firstFocus: string;
  cancel: string;
  discard: string;
  save?: string;
  /** What a save changes, by path from the root of the conception. */
  saved?: [path: string, content: RegExp];
  isTyped: () => Promise<void>;
}

/** Of a window that has no question of its own, in the words of a Markdown note. */
const discardQuestion = (page: Page) => ({
  question: page.getByRole('alertdialog', { name: 'Close with unsaved changes?' }),
  firstFocus: 'Close',
  cancel: 'Cancel',
  discard: 'Discard changes',
});

/** A question that does not come fails here, and not as a click that finds no button. */
async function answer({ question }: Typed, name: string): Promise<void> {
  await expect(question).toBeVisible();
  await question.getByRole('button', { name, exact: true }).click();
}

async function typeInField(
  field: Locator,
  text: string,
): Promise<Pick<Typed, 'field' | 'isTyped'>> {
  await field.fill(text);
  return { field, isTyped: () => expect(field).toHaveValue(text) };
}

const SURFACES: Record<string, (fixture: Fixture) => Promise<Typed>> = {
  'a Markdown note': async ({ window: page }) => {
    await openCard(page, 'curlew.md');
    await page.getByRole('button', { name: 'Switch to edit mode' }).click();
    const field = page.locator('.note-modal .cm-content');
    await expect(field).toContainText('First line.');
    await field.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('typed text');
    return {
      ...discardQuestion(page),
      field,
      isTyped: () => expect(field).toContainText('typed text'),
    };
  },
  'an HTML note': async ({ window: page }) => {
    await openCard(page, 'heron.note.html');
    return {
      ...(await typeInField(page.locator('.html-note-modal textarea'), 'typed text')),
      question: page.locator('.html-note-modal .modal-confirm'),
      firstFocus: 'Cancel',
      cancel: 'Cancel',
      discard: 'Discard',
      save: 'Save',
      saved: ['resources/heron.note.html', />typed text<\/textarea>/],
    };
  },
  'an MDX note': async ({ window: page }) => {
    await openCard(page, 'magpie.mdx');
    return {
      ...(await typeInField(page.locator('.mdx-modal .plan-answer-text'), 'typed text')),
      question: page.locator('.mdx-modal .modal-confirm'),
      firstFocus: 'Cancel',
      cancel: 'Cancel',
      discard: 'Discard',
      save: 'Save',
      saved: ['resources/magpie.mdx', /answer: "typed text"/],
    };
  },
  Settings: async ({ app, window: page }) => {
    await sendMenu(app, 'open-settings');
    return {
      ...(await typeInField(page.getByLabel('Workspace path'), WORKSPACE)),
      question: page.getByRole('dialog', { name: 'Unsaved edits' }),
      firstFocus: 'Keep editing',
      cancel: 'Keep editing',
      discard: 'Discard and close',
      save: 'Save and close',
      saved: ['.condash/settings.json', /"workspace_path": "\/tmp\/first-workspace"/],
    };
  },
  'New project': async ({ app, window: page }) => {
    await sendMenu(app, 'new-project');
    const field = page.locator('.new-project-modal').getByLabel('Title');
    return { ...discardQuestion(page), ...(await typeInField(field, 'Typed title')) };
  },
  'Waits for': async ({ window: page }) => {
    await openWaitsFor(page);
    const field = waitsFor(page).getByLabel('Reason');
    return { ...discardQuestion(page), ...(await typeInField(field, 'typed reason')) };
  },
  'the question for a name': async ({ window: page }) => {
    await openNamePrompt(page);
    return {
      ...discardQuestion(page),
      ...(await typeInField(page.locator('.prompt-input'), 'typed-name')),
    };
  },
  'pasted answers': async ({ window: page }) => {
    await openCard(page, 'heron.note.html');
    await page.getByRole('button', { name: 'Paste answers' }).click();
    const field = page.locator('.html-note-paste textarea');
    return { ...discardQuestion(page), ...(await typeInField(field, 'pasted text')) };
  },
  'a new step': async ({ window: page }) => {
    await page.locator('article.row', { hasText: 'Sample project' }).click();
    await page.getByRole('button', { name: '+ Add step' }).click();
    const field = page.getByPlaceholder('New step…');
    return { ...discardQuestion(page), ...(await typeInField(field, 'typed step')) };
  },
};

const waitsFor = (page: Page): Locator => page.getByRole('dialog', { name: 'Waits for' });

async function openWaitsFor(page: Page): Promise<void> {
  await page.locator('article.row', { hasText: 'Sample project' }).click({ button: 'right' });
  await page
    .locator('.card-menu')
    .getByRole('group', { name: 'Waits for' })
    .getByRole('menuitemradio', { name: 'You', exact: true })
    .click();
  await expect(waitsFor(page)).toBeVisible();
}

async function openNamePrompt(page: Page): Promise<void> {
  await page
    .locator('.resources-pane .tree-dir-header[data-root="true"]')
    .getByRole('button', { name: 'Create new markdown file' })
    .click();
  await expect(page.locator('.prompt-modal')).toBeVisible();
}

for (const [name, type] of Object.entries(SURFACES)) {
  test(
    `${name}: Cancel and Escape keep the conception, the text and the focus`,
    withFixture(async (fixture) => {
      const { window: page, second, switchTo, files } = fixture;
      const typed = await type(fixture);
      const before = await files();
      for (const leave of ['button', 'Escape'] as const) {
        await switchTo(second);
        await expect(typed.question).toBeVisible();
        const first = typed.question.getByRole('button', { name: typed.firstFocus, exact: true });
        await expect(first).toBeFocused();
        if (leave === 'Escape') await page.keyboard.press('Escape');
        else await answer(typed, typed.cancel);
        await expect(typed.question).toHaveCount(0);
        await expect(typed.field).toBeFocused();
        await typed.isTyped();
        await expectNotSwitched(fixture);
      }
      expect(await files()).toEqual(before);
    }),
  );

  test(
    `${name}: Discard switches and writes nothing`,
    withFixture(async (fixture) => {
      const typed = await type(fixture);
      const before = await fixture.files();
      await fixture.switchTo(fixture.second);
      await answer(typed, typed.discard);
      await expectSwitched(fixture);
      expect(await fixture.files()).toEqual(before);
    }),
  );
}

const SAVED_NAMES: Record<string, string> = {
  'an HTML note': '“Heron”',
  'an MDX note': '“Magpie”',
  Settings: 'the settings',
};

for (const name of Object.keys(SAVED_NAMES)) {
  test(
    `${name}: Save writes in the conception that is left, then switches`,
    withFixture(async (fixture) => {
      const typed = await SURFACES[name](fixture);
      const before = await fixture.files();
      await fixture.switchTo(fixture.second);
      await answer(typed, typed.save!);
      await expectSwitched(fixture);
      const [path, content] = typed.saved!;
      const savedPath = join(fixture.conceptionDir, path);
      const after = await fixture.files();
      expect(after[savedPath]).toMatch(content);
      expect({ ...after, [savedPath]: before[savedPath] }).toEqual(before);
    }),
  );

  test(
    `${name}: a save that fails stops the switch and says why`,
    withFixture(async (fixture) => {
      const { window: page, conceptionDir } = fixture;
      const typed = await SURFACES[name](fixture);
      const path = join(conceptionDir, typed.saved![0]);
      const changed = name === 'Settings' ? '{ oops' : 'changed on disk\n';
      await writeFile(path, changed);
      await fixture.switchTo(fixture.second);
      await answer(typed, typed.save!);
      await expect(page.locator('.modal-error')).toBeVisible();
      await expect(page.locator('.toast')).toHaveText(
        `Conception not changed: could not save ${SAVED_NAMES[name]}.`,
      );
      await expect(typed.question).toHaveCount(0);
      await typed.isTyped();
      await expectNotSwitched(fixture);
      expect(await readFile(path, 'utf8')).toBe(changed);
    }),
  );
}

test(
  'Settings over a note: each is asked in turn, the top one first',
  withFixture(async (fixture) => {
    const { second, switchTo, files } = fixture;
    const note = await SURFACES['a Markdown note'](fixture);
    const settings = await SURFACES.Settings(fixture);
    const before = await files();

    await switchTo(second);
    await expect(settings.question).toBeVisible();
    await expect(note.question).toHaveCount(0);
    await answer(settings, settings.discard);
    await expect(settings.question).toHaveCount(0);
    await expect(note.question).toBeVisible();
    // The question is seen with the window it is about.
    await expect(settings.field).toBeHidden();
    await expect(note.field).toBeVisible();
    await answer(note, note.cancel);
    // The first answer threw nothing away: the switch did not happen.
    await expect(settings.field).toBeFocused();
    await settings.isTyped();
    await note.isTyped();
    await expectNotSwitched(fixture);

    await switchTo(second);
    await answer(settings, settings.discard);
    await answer(note, note.discard);
    await expectSwitched(fixture);
    expect(await files()).toEqual(before);
  }),
);

test(
  'an HTML note under a clean window asks where it can be read',
  withFixture(async (fixture) => {
    const { app, window: page, second, switchTo } = fixture;
    const note = await SURFACES['an HTML note'](fixture);
    await sendMenu(app, 'open-settings');
    const search = page.locator('.settings-modal input').first();
    await expect(page.locator('.settings-modal')).toBeVisible();
    await switchTo(second);
    await expect(note.question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(page.locator('.settings-modal')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-modal')).toBeVisible();
    await expect(search).toBeFocused();
    await expectNotSwitched(fixture);
  }),
);

test(
  'the list in Settings switches the whole app, after the same question',
  withFixture(async (fixture) => {
    const { window: page, second, conceptionDir, switchTo } = fixture;
    await switchTo(second);
    await expect(conception(page)).toHaveText(second);
    await switchTo(conceptionDir);
    await expect(conception(page)).toHaveText(conceptionDir);

    const settings = await SURFACES.Settings(fixture);
    const recent = page.locator('.settings-recents-open', { hasText: second });
    await recent.click();
    await answer(settings, settings.cancel);
    await expect(recent).toBeFocused();
    await settings.isTyped();
    await expectNotSwitched(fixture);

    await recent.click();
    await answer(settings, settings.discard);
    await expectSwitched(fixture);
  }),
);

test(
  'removing or clearing recent conceptions is no switch',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const settings = await SURFACES.Settings(fixture);
    await page.locator('.settings-recents-remove').first().click();
    await expect(page.locator('.settings-recents-row')).toHaveCount(0);
    await expect(settings.question).toHaveCount(0);
    await settings.isTyped();
    await expectNotSwitched(fixture);
  }),
);

test(
  'windows without unsaved text close without a question',
  withFixture(async (fixture) => {
    const { app, window: page, second, conceptionDir, switchTo } = fixture;
    await openCard(page, 'curlew.md');
    await expect(page.locator('.note-modal')).toContainText('First line.');
    await sendMenu(app, 'open-settings');
    await expect(page.locator('.settings-modal')).toBeVisible();
    await switchTo(second);
    await expect(conception(page)).toHaveText(second);
    await expect(windows(page)).toHaveCount(0);

    await switchTo(conceptionDir);
    await expect(conception(page)).toHaveText(conceptionDir);
    await openWaitsFor(page);
    await switchTo(second);
    await expectSwitched(fixture);
  }),
);

test(
  'File → Open asks first, and a folder not chosen keeps everything',
  withFixture(async (fixture) => {
    const { app, window: page, second } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    const pickers = () => app.evaluate(() => (globalThis as { pickers?: number }).pickers ?? 0);

    await choose(app, null);
    await sendMenu(app, 'open-folder');
    await answer(typed, typed.cancel);
    expect(await pickers()).toBe(0);

    await sendMenu(app, 'open-folder');
    await answer(typed, typed.discard);
    await expect.poll(pickers).toBe(1);
    await expect(typed.field).toBeFocused();
    await typed.isTyped();
    await expectNotSwitched(fixture);

    await choose(app, second);
    await sendMenu(app, 'open-folder');
    await answer(typed, typed.discard);
    await expectSwitched(fixture);
  }),
);

test(
  'a conception that cannot be opened keeps the windows, their text and the focus',
  withFixture(async (fixture) => {
    const { window: page, second, switchTo } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    await switchTo(join(second, 'missing'));
    await answer(typed, typed.discard);
    await expect(page.locator('.toast')).toContainText('Open failed');
    await expect(typed.field).toBeFocused();
    await typed.isTyped();
    await expectNotSwitched(fixture);
  }),
);

test(
  'nothing can be typed in a window while the conception changes',
  withFixture(async (fixture) => {
    const { app, window: page, second, switchTo } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    const gate = await holdFirstCalls(app, 'openConception', 1);
    await switchTo(second);
    await answer(typed, typed.discard);
    await expect.poll(gate.count).toBe(1);
    await expect(typed.field).toBeHidden();
    await switchTo(second);
    await gate.releaseWithOriginal(0);
    await expectSwitched(fixture);
    expect(await gate.count()).toBe(1);
  }),
);

test(
  'an open step text is saved where it was typed before the switch',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir, second, switchTo } = fixture;
    await page.locator('article.row', { hasText: 'Sample project' }).click();
    await page.locator('.step-text-editable', { hasText: 'First step' }).click();
    await page.locator('.steps-list .step-edit-input').fill('First step, typed');
    await switchTo(second);
    await expectSwitched(fixture);
    const readme = join(conceptionDir, 'projects', '2026-04', '2026-04-26-sample', 'README.md');
    expect(await readFile(readme, 'utf8')).toContain('- [ ] First step, typed');
  }),
);

for (const file of ['global', 'conception'] as const) {
  test(
    `Settings: a change staged while the ${file} file is written stays staged`,
    withFixture(async ({ app, window: page, userDataDir, conceptionDir }) => {
      const isGlobal = file === 'global';
      const path = isGlobal
        ? join(userDataDir, 'condash', 'settings.json')
        : join(conceptionDir, '.condash', 'settings.json');
      const read = async (): Promise<Record<string, unknown>> =>
        JSON.parse(await readFile(path, 'utf8'));
      await sendMenu(app, 'open-settings');
      const save = page.locator('button.settings-save');
      const dark = page.locator('.theme-card[data-theme-id="dark"]');
      const workspace = page.getByLabel('Workspace path');
      const worktrees = page.getByLabel('Worktrees path');
      const shell = page.getByPlaceholder('/bin/bash');

      if (isGlobal) await dark.click();
      else await workspace.fill('/tmp/first');
      const gate = await holdFirstCalls(app, isGlobal ? 'writeGlobalSettings' : 'writeNote', 1);
      await save.click();
      await expect.poll(gate.count).toBe(1);
      if (isGlobal) {
        await shell.fill('/bin/later');
        await shell.blur();
      } else {
        await worktrees.fill('/tmp/later');
        await worktrees.blur();
      }
      await gate.releaseWithOriginal(0);

      await expect(save).toBeEnabled();
      await expect(isGlobal ? shell : worktrees).toHaveValue(
        isGlobal ? '/bin/later' : '/tmp/later',
      );
      const first = isGlobal ? { theme: 'dark' } : { workspace_path: '/tmp/first' };
      expect(await read()).toMatchObject(first);
      await save.click();
      await expect(save).toBeDisabled();
      expect(await read()).toMatchObject({
        ...first,
        ...(isGlobal ? { terminal: { shell: '/bin/later' } } : { worktrees_path: '/tmp/later' }),
      });
      await expect(page.locator('.settings-modal .modal-error')).toHaveCount(0);
    }),
  );
}

/** Run with a symbolic link to the second conception, which is open through it. */
const withLink = (run: (fixture: Fixture & { link: string }) => Promise<void>) =>
  withFixture(async (fixture) => {
    const link = `${fixture.second}-link`;
    await symlink(fixture.second, link);
    try {
      await choose(fixture.app, link);
      await sendMenu(fixture.app, 'open-folder');
      await expect(conception(fixture.window)).toHaveText(link);
      await run({ ...fixture, link });
    } finally {
      await rm(link, { recursive: true, force: true });
    }
  });

const SPELLINGS: Record<string, (paths: { second: string; link: string }) => string> = {
  'the link it was opened through': ({ link }) => link,
  'its real path': ({ second }) => second,
  'a trailing slash': ({ link }) => `${link}/`,
};

for (const [name, spell] of Object.entries(SPELLINGS)) {
  test(
    `the conception already open, by ${name}: no question, and every window stays`,
    withLink(async (fixture) => {
      const { app, window: page, link, switchTo } = fixture;
      const note = await SURFACES['a Markdown note'](fixture);
      const settings = await SURFACES.Settings(fixture);
      const reads = await holdFirstCalls(app, 'listProjects', 0);
      await switchTo(spell(fixture));
      await expect.poll(reads.count).toBeGreaterThan(0);
      await expect(settings.question).toHaveCount(0);
      await expect(settings.field).toBeFocused();
      await settings.isTyped();
      await note.isTyped();
      await expect(conception(page)).toHaveText(link);
      expect(await page.evaluate(() => window.condash.getConceptionPath())).toBe(link);
    }),
  );
}

test(
  'the conception already open, chosen in the folder picker by its real path, keeps the windows',
  withLink(async (fixture) => {
    const { app, window: page, second, link } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    const reads = await holdFirstCalls(app, 'listProjects', 0);
    await choose(app, second);
    await sendMenu(app, 'open-folder');
    await answer(typed, typed.discard);
    await expect.poll(reads.count).toBeGreaterThan(0);
    await expect(typed.field).toBeFocused();
    await typed.isTyped();
    await expect(conception(page)).toHaveText(link);
  }),
);

for (const way of ['Open Recent', 'the folder picker'] as const) {
  test(
    `a link that now leads to another conception is a switch, by ${way}`,
    withLink(async (fixture) => {
      const { app, window: page, link, conceptionDir, switchTo } = fixture;
      const typed = await SURFACES['a Markdown note'](fixture);
      await rm(link);
      await symlink(conceptionDir, link);
      const open = () => (way === 'Open Recent' ? switchTo(link) : sendMenu(app, 'open-folder'));
      await open();
      await answer(typed, typed.cancel);
      await typed.isTyped();
      await expect(conception(page)).toHaveText(link);
      await open();
      await answer(typed, typed.discard);
      await expect(conception(page)).toHaveText(await realpath(conceptionDir));
      await expect(windows(page)).toHaveCount(0);
      await expect(page.locator('article.row', { hasText: 'Sample project' })).toBeVisible();
    }),
  );
}

/** Name another conception in the settings file, as a hand edit or the CLI does. */
async function writeLastConception({ userDataDir }: Fixture, path: string): Promise<void> {
  const file = join(userDataDir, 'condash', 'settings.json');
  const settings = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...settings, lastConceptionPath: path }));
}

async function lastConception({ userDataDir }: Fixture): Promise<string> {
  const file = join(userDataDir, 'condash', 'settings.json');
  return JSON.parse(await readFile(file, 'utf8')).lastConceptionPath;
}

/** The whole app is on the first conception: what it shows, reads and writes. */
async function expectOnFirst(fixture: Fixture): Promise<void> {
  const { window: page, conceptionDir, second, files } = fixture;
  await expect(page.locator('.app.conception-changing')).toHaveCount(0);
  await expect(conception(page)).toHaveText(conceptionDir);
  await expect(page.locator('article.row', { hasText: 'Sample project' })).toBeVisible();
  await expect(page.locator('article.row', { hasText: 'Second project' })).toHaveCount(0);
  await expect(windows(page)).toHaveCount(0);

  const before = Object.keys(await files());
  const typed = await SURFACES['New project'](fixture);
  await typed.field.press('Enter');
  await expect(typed.field).toHaveCount(0);
  const added = Object.keys(await files()).filter((path) => !before.includes(path));
  expect(added.filter((path) => path.startsWith(conceptionDir))).not.toEqual([]);
  expect(added.filter((path) => path.startsWith(second))).toEqual([]);
  await expectNotSwitched(fixture);
}

const AFTER_EDIT: Record<string, (fixture: Fixture) => Promise<void>> = {
  'as it is': async () => {},
  'after a reload of the page': async ({ window: page }) => {
    await page.reload();
    await expect(page.locator('.app')).toBeAttached();
  },
  'after a folder that does not open': async ({ window: page, second, switchTo }) => {
    await switchTo(join(second, 'missing'));
    await expect(page.locator('.toast')).toContainText('Open failed');
  },
};

for (const [name, act] of Object.entries(AFTER_EDIT)) {
  test(
    `the settings file names another conception: the whole app stays on its own, ${name}`,
    withFixture(async (fixture) => {
      await writeLastConception(fixture, fixture.second);
      await act(fixture);
      await expectOnFirst(fixture);
      expect(await lastConception(fixture)).toBe(fixture.second);
    }),
  );
}

test(
  'the settings file names another conception: a refresh keeps the step being typed',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const typed = await SURFACES['a new step'](fixture);
    await writeLastConception(fixture, fixture.second);
    const reads = await holdFirstCalls(app, 'listProjects', 1);
    await sendMenu(app, 'refresh');
    await expect.poll(reads.count).toBe(1);
    await reads.releaseWithOriginal(0);
    // A round trip to main ends after the list has arrived.
    await page.evaluate(() => window.condash.getConceptionPath());
    await typed.isTyped();
    await expectNotSwitched(fixture);
    await expect(page.locator('article.row', { hasText: 'Sample project' })).toBeVisible();
  }),
);

test(
  'the settings file names another conception: a folder not chosen gives the step back',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const typed = await SURFACES['a new step'](fixture);
    await writeLastConception(fixture, fixture.second);
    const end = await startChange(fixture, 'the folder picker');
    await answer(typed, typed.discard);
    await isChanging(page);
    const reads = await holdFirstCalls(app, 'listProjects', 0);
    await end(false);
    await expect(page.locator('.app.conception-changing')).toHaveCount(0);
    expect(await reads.count()).toBeGreaterThan(0);
    await typed.isTyped();
    await expectNotSwitched(fixture);
  }),
);

for (const name of Object.keys(SAVED_NAMES)) {
  test(
    `the settings file names another conception: ${name} is still saved in its own`,
    withFixture(async (fixture) => {
      const typed = await SURFACES[name](fixture);
      await writeLastConception(fixture, fixture.second);
      const before = await fixture.files();
      await fixture.switchTo(fixture.second);
      await answer(typed, typed.save!);
      await expectSwitched(fixture);
      const [path, content] = typed.saved!;
      const savedPath = join(fixture.conceptionDir, path);
      const after = await fixture.files();
      expect(after[savedPath]).toMatch(content);
      expect({ ...after, [savedPath]: before[savedPath] }).toEqual(before);
    }),
  );
}

for (const way of ['Open Recent', 'the folder picker'] as const) {
  test(
    `the settings file names another conception: the one on screen is still the open one, by ${way}`,
    withFixture(async (fixture) => {
      const { app, conceptionDir, second, switchTo } = fixture;
      const typed = await SURFACES['a Markdown note'](fixture);
      await writeLastConception(fixture, second);
      await choose(app, conceptionDir);
      const reads = await holdFirstCalls(app, 'listProjects', 0);
      if (way === 'Open Recent') await switchTo(conceptionDir);
      else {
        await sendMenu(app, 'open-folder');
        await answer(typed, typed.discard);
      }
      await expect.poll(reads.count).toBeGreaterThan(0);
      await expect(typed.question).toHaveCount(0);
      await expect(typed.field).toBeFocused();
      await typed.isTyped();
      await expectNotSwitched(fixture);
    }),
  );
}

test('a switch moves the whole app off the conception of the variable, until the next start', async () => {
  const fixture = await boot(true);
  try {
    const { window: page, conceptionDir, second, switchTo } = fixture;
    await expect(conception(page)).toHaveText(second);
    await expect(page.locator('article.row', { hasText: 'Second project' })).toBeVisible();
    // Until a switch, the file keeps what it names.
    await page.evaluate(() => window.condash.setTheme('dark'));
    expect(await lastConception(fixture)).toBe(conceptionDir);
    await writeLastConception(fixture, second);
    await switchTo(conceptionDir);
    await expect(conception(page)).toHaveText(conceptionDir);
    await expectOnFirst(fixture);
    expect(await lastConception(fixture)).toBe(conceptionDir);

    const { window: restarted } = await fixture.restart();
    await expect(conception(restarted)).toHaveText(second);
    await expect(restarted.locator('article.row', { hasText: 'Second project' })).toBeVisible();
  } finally {
    await fixture.cleanup();
  }
});

test(
  'another folder under the path on screen: Discard drops the step and closes its project',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir, second, switchTo } = fixture;
    const link = `${second}-link`;
    try {
      await switchTo(second);
      await expect(conception(page)).toHaveText(second);
      await symlink(conceptionDir, link);
      await choose(app, link);
      await sendMenu(app, 'open-folder');
      await expect(conception(page)).toHaveText(link);
      const typed = await SURFACES['a new step'](fixture);
      await rm(link);
      await cp(conceptionDir, link, { recursive: true });
      await switchTo(link);
      await answer(typed, typed.discard);
      await expect(typed.field).toHaveCount(0);
      await expect(page.locator('.project-tab')).toHaveCount(0);
      await expect(conception(page)).toHaveText(link);
      await page.locator('article.row', { hasText: 'Sample project' }).click();
      await expect(page.getByRole('button', { name: '+ Add step' })).toBeVisible();
      await expect(typed.field).toHaveCount(0);
    } finally {
      await rm(link, { recursive: true, force: true });
    }
  }),
);

test(
  'Open Recent says so when main cannot tell what is open',
  withFixture(async (fixture) => {
    const { app, window: page, second, switchTo } = fixture;
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('isConceptionOpen');
      ipcMain.handle('isConceptionOpen', () => {
        throw new Error('no settings');
      });
    });
    await switchTo(second);
    await expect(page.locator('.toast')).toContainText('Open failed');
    await expectNotSwitched(fixture);
  }),
);

/** Start a change that stays under way. Resolves to what ends it: with the second
 *  conception, or for the picker with none. */
async function startChange(
  { app, second, switchTo }: Fixture,
  way: 'Open Recent' | 'the folder picker',
): Promise<(isChosen?: boolean) => Promise<void>> {
  if (way === 'Open Recent') {
    const gate = await holdFirstCalls(app, 'openConception', 1);
    await switchTo(second);
    return async () => {
      await expect.poll(gate.count).toBe(1);
      await gate.releaseWithOriginal(0);
    };
  }
  await app.evaluate(({ dialog }) => {
    const probe = globalThis as { choose?: (paths: string[]) => void };
    dialog.showOpenDialog = () =>
      new Promise((resolve) => {
        probe.choose = (filePaths) => resolve({ canceled: filePaths.length === 0, filePaths });
      });
  });
  await sendMenu(app, 'open-folder');
  return async (isChosen = true) => {
    const isOpen = () =>
      app.evaluate(() => typeof (globalThis as { choose?: unknown }).choose === 'function');
    await expect.poll(isOpen).toBe(true);
    await app.evaluate(
      (_electron, paths) => (globalThis as { choose?: (paths: string[]) => void }).choose!(paths),
      isChosen ? [second] : [],
    );
  };
}

/** Click where a part is drawn, without waiting for it to take clicks. */
async function clickAnyway(page: Page, part: Locator): Promise<void> {
  const { x, y, width, height } = (await part.boundingBox())!;
  await page.mouse.click(x + Math.min(20, width / 2), y + height / 2);
}

const isChanging = (page: Page): Promise<void> =>
  expect(page.locator('.app.conception-changing')).toBeVisible();

for (const way of ['Open Recent', 'the folder picker'] as const) {
  test(
    `nothing can be typed in the open project while the conception changes, by ${way}`,
    withFixture(async (fixture) => {
      const { window: page, files } = fixture;
      await page.locator('article.row', { hasText: 'Sample project' }).click();
      await page.getByRole('button', { name: '+ Add step' }).click();
      const field = page.getByPlaceholder('New step…');
      await expect(field).toBeFocused();
      const before = await files();
      const end = await startChange(fixture, way);
      await isChanging(page);
      const step = page.locator('.step-text-editable', { hasText: 'First step' });
      for (const part of [field, step]) {
        await clickAnyway(page, part);
        await page.keyboard.type('lost');
      }
      await expect(field).toHaveValue('');
      await expect(page.locator('.steps-list .step-edit-input')).toHaveCount(0);
      await end();
      await expectSwitched(fixture);
      expect(await files()).toEqual(before);
    }),
  );
}

test(
  'a folder not chosen gives the step being typed back, with the focus',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const typed = await SURFACES['a new step'](fixture);
    const end = await startChange(fixture, 'the folder picker');
    await answer(typed, typed.discard);
    await isChanging(page);
    await clickAnyway(page, typed.field);
    await page.keyboard.type(' lost');
    await typed.isTyped();
    await end(false);
    await expect(typed.field).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(', more');
    await expect(typed.field).toHaveValue('typed step, more');
    await expectNotSwitched(fixture);
  }),
);

test(
  'a folder not chosen leaves the focus in the project whose step was saved',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    await page.locator('article.row', { hasText: 'Sample project' }).click();
    await page.locator('.step-text-editable', { hasText: 'First step' }).click();
    await page.locator('.steps-list .step-edit-input').fill('First step, typed');
    const end = await startChange(fixture, 'the folder picker');
    await isChanging(page);
    await end(false);
    await expect(page.locator('.project-tab.current .project-tab-open')).toBeFocused();
    await expect(page.locator('.step-text', { hasText: 'First step, typed' })).toBeVisible();
    await expectNotSwitched(fixture);
  }),
);

test(
  'a menu of the workspace closes when the change starts, and gives the focus back',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const card = page.locator('article.row', { hasText: 'Sample project' });
    const menu = page.locator('.card-menu');
    await card.focus();
    await page.keyboard.press('Shift+F10');
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    const end = await startChange(fixture, 'the folder picker');
    await isChanging(page);
    await expect(menu).toHaveCount(0);
    await end(false);
    await expect(page.locator('.app.conception-changing')).toHaveCount(0);
    await expect(card).toBeFocused();
    await expect(windows(page)).toHaveCount(0);
  }),
);

for (const name of ['an HTML note', 'an MDX note']) {
  test(
    `${name} under Settings: a save that fails is told over Settings`,
    withFixture(async (fixture) => {
      const { app, window: page, conceptionDir, second, switchTo } = fixture;
      const note = await SURFACES[name](fixture);
      await sendMenu(app, 'open-settings');
      await expect(page.locator('.settings-modal')).toBeVisible();
      await writeFile(join(conceptionDir, note.saved![0]), 'changed on disk\n');
      await switchTo(second);
      await answer(note, note.save!);
      await expect(note.question).toHaveCount(0);
      await expect(page.locator('.settings-modal')).toBeVisible();
      const toast = page.locator('.toast');
      await expect(toast).toHaveText(
        `Conception not changed: could not save ${SAVED_NAMES[name]}.`,
      );
      const isOnTop = await toast.evaluate((element: HTMLElement) => {
        // It lets the clicks through, and so the search for what is drawn at a point.
        element.style.pointerEvents = 'auto';
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
      expect(isOnTop).toBe(true);
      await note.isTyped();
      await expectNotSwitched(fixture);
    }),
  );
}

test(
  'an MDX note: Save waits for the save under way, then switches',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir, second, switchTo } = fixture;
    const typed = await SURFACES['an MDX note'](fixture);
    const gate = await holdFirstCalls(app, 'writeNote', 1);
    await page.keyboard.press('Control+s');
    await expect.poll(gate.count).toBe(1);
    await typed.field.fill('typed later');
    await switchTo(second);
    await answer(typed, typed.save!);
    await expect(typed.question).toBeVisible();
    await gate.releaseWithOriginal(0);
    await expectSwitched(fixture);
    const saved = await readFile(join(conceptionDir, 'resources', 'magpie.mdx'), 'utf8');
    expect(saved).toContain('answer: "typed later"');
  }),
);

test(
  'the terminal stays usable while the conception changes',
  withFixture(async (fixture) => {
    const { app, window: page, userDataDir } = fixture;
    await sendMenu(app, 'toggle-terminal');
    await page.evaluate(() => window.condash.termSpawn({ side: 'my' }));
    const shell = page.locator('.terminal-pane .xterm-helper-textarea');
    await expect(shell).toBeAttached();
    const end = await startChange(fixture, 'the folder picker');
    await isChanging(page);
    await page.locator('.terminal-pane .xterm-screen').click();
    await expect(shell).toBeFocused();
    await page.keyboard.type(`touch ${userDataDir}/typed`);
    await page.keyboard.press('Enter');
    await expect.poll(() => readdir(userDataDir)).toContain('typed');
    await end();
    await expect(conception(page)).toHaveText(fixture.second);
    await expect(shell).toBeFocused();
  }),
);

/** Park the first call that main makes to a file function with this path. */
async function holdFileCall(
  app: Fixture['app'],
  name: 'stat' | 'rename',
  path: string,
): Promise<{ isHeld: () => Promise<boolean>; release: () => Promise<void> }> {
  await app.evaluate(
    (_electron, { name, path }) => {
      const files = process.getBuiltinModule('fs').promises as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const original = files[name];
      files[name] = async (...args) => {
        if (args.includes(path)) {
          files[name] = original;
          await new Promise<void>((resolve) => {
            (globalThis as { releaseFile?: () => void }).releaseFile = resolve;
          });
        }
        return original.apply(files, args);
      };
    },
    { name, path },
  );
  return {
    isHeld: () => app.evaluate(() => 'releaseFile' in globalThis),
    release: () =>
      app.evaluate(() => (globalThis as unknown as { releaseFile: () => void }).releaseFile()),
  };
}

test(
  'a folder chosen after a reload of the page changes nothing, and keeps what was typed since',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const end = await startChange(fixture, 'the folder picker');
    await isChanging(page);
    await page.reload();
    await expect(page.locator('article.row', { hasText: 'Sample project' })).toBeVisible();
    const typed = await SURFACES['New project'](fixture);
    await end();
    await page.waitForTimeout(500);
    await typed.isTyped();
    await expectNotSwitched(fixture);
    await typed.field.press('Escape');
    await expectOnFirst(fixture);
    expect(await lastConception(fixture)).toBe(fixture.conceptionDir);
  }),
);

test(
  'a page reloaded while main still checks the folder to open stays where it was',
  withFixture(async (fixture) => {
    const { app, window: page, second, switchTo } = fixture;
    const check = await holdFileCall(app, 'stat', join(second, 'projects'));
    await switchTo(second);
    await expect.poll(check.isHeld).toBe(true);
    await page.reload();
    await expect(page.locator('article.row', { hasText: 'Sample project' })).toBeVisible();
    await check.release();
    await page.waitForTimeout(500);
    await expectOnFirst(fixture);
  }),
);

test(
  'a page reloaded while main switches starts on the conception it switches to',
  withFixture(async (fixture) => {
    const { app, window: page, second, switchTo, userDataDir } = fixture;
    const write = await holdFileCall(app, 'rename', join(userDataDir, 'condash', 'settings.json'));
    await switchTo(second);
    await expect.poll(write.isHeld).toBe(true);
    await page.reload();
    await expect(page.locator('.app')).toBeAttached();
    // Longer than the wait for the settings being written.
    await page.waitForTimeout(1500);
    await expect(page.locator('article.row')).toHaveCount(0);
    await write.release();
    await expectSwitched(fixture);
    expect(await page.evaluate(() => window.condash.getConceptionPath())).toBe(second);
  }),
);

test('what is started after a switch gets the new conception in the variable', async () => {
  const fixture = await boot(true);
  try {
    const { window: page, conceptionDir, second, switchTo, userDataDir } = fixture;
    const seenBy = async (name: string): Promise<string> =>
      (await readFile(join(userDataDir, name), 'utf8').catch(() => '')).trim();
    const print = (name: string): string =>
      `printenv CONDASH_CONCEPTION_PATH > ${join(userDataDir, name)}`;
    const openTerminal = (name: string): Promise<unknown> =>
      page.evaluate((command) => window.condash.termSpawn({ side: 'my', command }), print(name));

    await writeFile(
      join(conceptionDir, '.condash', 'settings.json'),
      JSON.stringify({ workspace_path: '/tmp', repositories: [{ name: '.', run: print('run') }] }),
    );
    const settings = join(userDataDir, 'condash', 'settings.json');
    await writeFile(
      settings,
      JSON.stringify({
        ...JSON.parse(await readFile(settings, 'utf8')),
        open_with: { main_ide: { label: 'Print', command: `sh -c "${print('launcher')}"` } },
      }),
    );
    await openTerminal('before');
    await expect.poll(() => seenBy('before')).toBe(second);

    await switchTo(conceptionDir);
    await expect(conception(page)).toHaveText(conceptionDir);
    await expect(page.locator('.app.conception-changing')).toHaveCount(0);
    await openTerminal('after');
    await page.evaluate(() => window.condash.termSpawn({ side: 'code', repo: '.' }));
    await page.evaluate((path) => window.condash.launchOpenWith('main_ide', path), conceptionDir);
    for (const name of ['after', 'run', 'launcher']) {
      await expect.poll(() => seenBy(name), name).toBe(conceptionDir);
    }
  } finally {
    await fixture.cleanup();
  }
});

test(
  'a folder that took the place of a link: search and changes on disk follow it',
  withLink(async (fixture) => {
    const { window: page, second, link, switchTo } = fixture;
    const found = async (title: string): Promise<boolean> =>
      JSON.stringify(await page.evaluate((query) => window.condash.search(query), title)).includes(
        `${title} project`,
      );
    const row = (title: string): Locator =>
      page.locator('article.row', { hasText: `${title} project` });
    await expect.poll(() => found('Second')).toBe(true);
    await rm(link);
    await cp(second, link, { recursive: true });
    const readme = join(link, 'projects', '2026-05', '2026-05-01-second', 'README.md');
    const text = await readFile(readme, 'utf8');
    await writeFile(readme, text.replace('Second project', 'Avocet project'));
    await switchTo(link);
    await expect(row('Avocet')).toBeVisible();
    await expect.poll(() => found('Avocet')).toBe(true);
    expect(await found('Second')).toBe(false);
    await writeFile(readme, text.replace('Second project', 'Bittern project'));
    await expect(row('Bittern')).toBeVisible();
    await expect.poll(() => found('Bittern')).toBe(true);
  }),
);
