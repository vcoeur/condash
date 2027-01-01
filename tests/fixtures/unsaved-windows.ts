import { expect, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './electron-app';
import { holdFirstCalls } from './ipc-hold';
import { chooseInBar, failedBar, modeButton } from './note-bar';

/** Every kind of window that can hold unsaved text, with a second conception to switch to.
 *  A note saves itself, so it asks only when it cannot: here, no note can be saved. */

const NOTE = '# Curlew\n\nFirst line.\n';
const HTML_NOTE =
  '<!doctype html>\n<meta charset="utf-8">\n<title>Heron</title>\n<h1>Heron</h1>' +
  '<fieldset class="question" name="q"><legend>q</legend><textarea></textarea></fieldset>' +
  '<p><a href="curlew.md">to Curlew</a> <a href="magpie.mdx">to Magpie</a> <a href="snipe.mdx">to Snipe</a></p>';
const MDX_NOTE =
  '---\ntitle: Magpie\nkind: review\n---\n\n' +
  '<QuestionForm id="oq" questions={[{ id: "q1", title: "Why", mode: "freeform" }]} />\n\n[to Snipe](snipe.mdx) [to Curlew](curlew.md)\n';
/** Notes to open in place of the others. */
const OTHER_NOTES = {
  'dunlin.md': '# Dunlin\n\nDunlin text.\n',
  'godwit.note.html':
    '<!doctype html>\n<meta charset="utf-8">\n<title>Godwit</title>\n<h1>Godwit</h1>',
  'snipe.mdx': '---\ntitle: Snipe\nkind: note\n---\n\nSnipe text.\n',
};
const WORKSPACE = '/tmp/first-workspace';

export type Fixture = BootedApp & {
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
  for (const [name, content] of Object.entries(OTHER_NOTES)) {
    await writeFile(join(root, 'resources', name), content);
  }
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
export async function boot(isSecondInVariable = false): Promise<Fixture> {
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

export const withFixture =
  (run: (fixture: Fixture) => Promise<void>) => async (): Promise<void> => {
    const fixture = await boot();
    try {
      await run(fixture);
    } finally {
      await fixture.cleanup();
    }
  };

/** What the folder picker answers from now on; null when it is cancelled. */
export const choose = (app: Fixture['app'], path: string | null): Promise<void> =>
  app.evaluate(({ dialog }, chosen) => {
    const probe = globalThis as { pickers?: number };
    dialog.showOpenDialog = async () => {
      probe.pickers = (probe.pickers ?? 0) + 1;
      return { canceled: chosen === null, filePaths: chosen === null ? [] : [chosen] };
    };
  }, path);

export const windows = (page: Page): Locator => page.locator('.modal-backdrop');
export const conception = (page: Page): Locator => page.locator('.status-bar-path');

export async function openCard(page: Page, name: string): Promise<void> {
  await page.locator('.resources-card', { hasText: name }).locator('.resources-card-body').click();
}

export interface Typed {
  /** What holds the focus and the text. */
  field: Locator;
  question: Locator;
  /** Null when the focus stays in the text. */
  firstFocus: string | null;
  /** Null for a note: its question stays beside the text, and the user goes on typing. */
  cancel: string | null;
  discard: string;
  /** Saves while the question is up. */
  save?: Locator;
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

/** Of a note: the red bar, once it offers to leave without the text. */
const discardBar = (modal: Locator) => ({
  question: failedBar(modal).filter({ has: modal.page().getByRole('button', { name: 'Discard' }) }),
  firstFocus: null,
  cancel: null,
  discard: 'Discard',
});

/** No note can be saved from now on, as in a folder that is read-only. */
export const refuseNoteSaves = (app: Fixture['app']): Promise<void> =>
  app.evaluate(({ ipcMain }) => {
    const probe = globalThis as { savesNote?: unknown };
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })
      ._invokeHandlers;
    probe.savesNote ??= handlers.get('saveNote');
    handlers.set('saveNote', async () => {
      throw new Error('EACCES: permission denied, open');
    });
  });

/** Notes can be saved again. */
export const allowNoteSaves = (app: Fixture['app']): Promise<void> =>
  app.evaluate(({ ipcMain }) => {
    const probe = globalThis as { savesNote?: unknown };
    (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers.set(
      'saveNote',
      probe.savesNote,
    );
  });

/** The user said no: a question is gone, and the red bar of a note stays. */
export async function expectStayed(typed: Typed): Promise<void> {
  await expect(typed.question).toHaveCount(typed.cancel === null ? 1 : 0);
  await typed.isTyped();
}

/** A question that does not come fails here, and not as a click that finds no button. */
export async function answer({ question, cancel }: Typed, name: string | null): Promise<void> {
  await expect(question).toBeVisible();
  // The bar of a note may still be there for an earlier request, which this one replaces.
  if (cancel === null) await question.page().waitForTimeout(300);
  if (name === null) return;
  const button = question.getByRole('button', { name, exact: true });
  await button.click().catch((error: unknown) => {
    // The answer can close the window before Playwright hears that it clicked.
    if (!question.page().isClosed()) throw error;
  });
}

/** Save under the question, which leaves. */
export async function saveAndLeave(typed: Typed): Promise<void> {
  await expect(typed.question).toBeVisible();
  await typed.save!.click();
}

/** A save that fails under the question. */
export async function saveInVain(typed: Typed, toast: string): Promise<void> {
  const page = typed.question.page();
  await expect(typed.question).toBeVisible();
  await typed.save!.click();
  await expect(page.locator('.modal-error')).toBeVisible();
  await expect(page.locator('.toast')).toHaveText(toast);
  await expect(typed.question).toHaveCount(0);
  await typed.isTyped();
}

async function typeInField(
  field: Locator,
  text: string,
): Promise<Pick<Typed, 'field' | 'isTyped'>> {
  await field.fill(text);
  return { field, isTyped: () => expect(field).toHaveValue(text) };
}

export const SURFACES: Record<string, (fixture: Fixture) => Promise<Typed>> = {
  'a Markdown note': async ({ app, window: page }) => {
    await refuseNoteSaves(app);
    await openCard(page, 'curlew.md');
    await modeButton(page.locator('.note-modal'), 'Edit').click();
    const field = page.locator('.note-modal .cm-content');
    await expect(field).toContainText('First line.');
    await field.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('typed text');
    return {
      ...discardBar(page.locator('.note-modal')),
      field,
      saved: ['resources/curlew.md', /typed text/],
      isTyped: () => expect(field).toContainText('typed text'),
    };
  },
  'an HTML note': async ({ app, window: page }) => {
    await refuseNoteSaves(app);
    await openCard(page, 'heron.note.html');
    return {
      ...(await typeInField(page.locator('.html-note-modal textarea'), 'typed text')),
      ...discardBar(page.locator('.html-note-modal')),
      saved: ['resources/heron.note.html', />typed text<\/textarea>/],
    };
  },
  'an MDX note': async ({ app, window: page }) => {
    await refuseNoteSaves(app);
    await openCard(page, 'magpie.mdx');
    return {
      ...(await typeInField(page.locator('.mdx-modal .plan-answer-text'), 'typed text')),
      ...discardBar(page.locator('.mdx-modal')),
      saved: ['resources/magpie.mdx', /answer: "typed text"/],
    };
  },
  Settings: async ({ app, window: page }) => {
    await sendMenu(app, 'open-settings');
    // `fill` also types in a section that is still inert, and the text is lost once it is read.
    await expect(page.getByLabel('Repositories folder')).toBeAttached();
    await expect(page.locator('.settings-section[inert]')).toHaveCount(0);
    const question = page.getByRole('dialog', { name: 'Unsaved edits' });
    return {
      ...(await typeInField(page.getByLabel('Repositories folder'), WORKSPACE)),
      question,
      firstFocus: 'Keep editing',
      cancel: 'Keep editing',
      discard: 'Discard and close',
      save: question.getByRole('button', { name: 'Save and close', exact: true }),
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
    await chooseInBar(page.locator('.html-note-modal'), 'Paste answers…');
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

export const waitsFor = (page: Page): Locator => page.getByRole('dialog', { name: 'Waits for' });

export async function openWaitsFor(page: Page): Promise<void> {
  await page.locator('article.row', { hasText: 'Sample project' }).click({ button: 'right' });
  await page
    .locator('.card-menu')
    .getByRole('group', { name: 'Waits for' })
    .getByRole('menuitemradio', { name: 'You', exact: true })
    .click();
  await expect(waitsFor(page)).toBeVisible();
}

export async function openNamePrompt(page: Page): Promise<void> {
  await page
    .locator('.resources-pane .tree-dir-header[data-root="true"]')
    .getByRole('button', { name: 'Create new markdown file' })
    .click();
  await expect(page.locator('.prompt-modal')).toBeVisible();
}

/** Start a change that stays under way. Resolves to what ends it: with the second
 *  conception, or for the picker with none. */
export async function startChange(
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
export async function clickAnyway(page: Page, part: Locator): Promise<void> {
  const { x, y, width, height } = (await part.boundingBox())!;
  await page.mouse.click(x + Math.min(20, width / 2), y + height / 2);
}

export const isChanging = (page: Page): Promise<void> =>
  expect(page.locator('.app.conception-changing')).toBeVisible();
