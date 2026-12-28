import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

async function boot(): Promise<Fixture> {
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
    globalConfig: {
      theme: 'light',
      layout: { projects: true, working: 'resources', terminal: false },
      welcome: { dismissed: true },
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
        else await typed.question.getByRole('button', { name: typed.cancel, exact: true }).click();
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
      await typed.question.getByRole('button', { name: typed.discard, exact: true }).click();
      await expectSwitched(fixture);
      expect(await fixture.files()).toEqual(before);
    }),
  );
}

for (const name of ['an HTML note', 'an MDX note', 'Settings']) {
  test(
    `${name}: Save writes in the conception that is left, then switches`,
    withFixture(async (fixture) => {
      const typed = await SURFACES[name](fixture);
      const before = await fixture.files();
      await fixture.switchTo(fixture.second);
      await typed.question.getByRole('button', { name: typed.save!, exact: true }).click();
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
      await typed.question.getByRole('button', { name: typed.save!, exact: true }).click();
      await expect(page.locator('.modal-error')).toBeVisible();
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
    const answer = (typed: Typed, name: string) =>
      typed.question.getByRole('button', { name, exact: true }).click();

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
    await settings.question.getByRole('button', { name: settings.cancel }).click();
    await expect(recent).toBeFocused();
    await settings.isTyped();
    await expectNotSwitched(fixture);

    await recent.click();
    await settings.question.getByRole('button', { name: settings.discard }).click();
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
    const choose = (path: string | null) =>
      app.evaluate(({ dialog }, chosen) => {
        const probe = globalThis as { pickers?: number };
        dialog.showOpenDialog = async () => {
          probe.pickers = (probe.pickers ?? 0) + 1;
          return { canceled: chosen === null, filePaths: chosen === null ? [] : [chosen] };
        };
      }, path);
    const pickers = () => app.evaluate(() => (globalThis as { pickers?: number }).pickers ?? 0);
    const answer = (name: string) =>
      typed.question.getByRole('button', { name, exact: true }).click();

    await choose(null);
    await sendMenu(app, 'open-folder');
    await answer(typed.cancel);
    expect(await pickers()).toBe(0);

    await sendMenu(app, 'open-folder');
    await answer(typed.discard);
    await expect.poll(pickers).toBe(1);
    await expect(typed.field).toBeFocused();
    await typed.isTyped();
    await expectNotSwitched(fixture);

    await choose(second);
    await sendMenu(app, 'open-folder');
    await answer(typed.discard);
    await expectSwitched(fixture);
  }),
);

test(
  'a conception that cannot be opened keeps the windows, their text and the focus',
  withFixture(async (fixture) => {
    const { window: page, second, switchTo } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    await switchTo(join(second, 'missing'));
    await typed.question.getByRole('button', { name: typed.discard }).click();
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
    await typed.question.getByRole('button', { name: typed.discard }).click();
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
