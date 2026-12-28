import { expect, test, type Locator, type Page } from '@playwright/test';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MenuCommand } from '../src/shared/api';
import { sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import {
  answer,
  conception,
  isChanging,
  openCard,
  openWaitsFor,
  startChange,
  SURFACES,
  waitsFor,
  windows,
  withFixture,
  type Fixture,
  type Typed,
} from './fixtures/unsaved-windows';

/** No window takes the place of another that holds unsaved text without a question,
 *  and none is lost to the question before quitting. */

const OVERLAYS: Record<string, { command: MenuCommand; shown: (page: Page) => Locator }> = {
  Search: { command: 'search', shown: (page) => page.locator('.search-modal') },
  About: { command: 'about', shown: (page) => page.locator('.about-modal') },
  Shortcuts: { command: 'help-shortcuts', shown: (page) => page.locator('.help-modal') },
  Settings: { command: 'open-settings', shown: (page) => page.locator('.settings-modal') },
  'New project': { command: 'new-project', shown: (page) => page.locator('.new-project-modal') },
};

for (const name of ['Settings', 'New project']) {
  for (const [other, { command, shown }] of Object.entries(OVERLAYS)) {
    if (other === name) continue;
    test(
      `${name} asks before ${other} takes its place`,
      withFixture(async (fixture) => {
        const { app, window: page, files } = fixture;
        const typed = await SURFACES[name](fixture);
        const before = await files();
        await sendMenu(app, command);
        await answer(typed, typed.cancel);
        await expect(typed.field).toBeFocused();
        await typed.isTyped();
        await expect(shown(page)).toHaveCount(0);

        await sendMenu(app, command);
        await answer(typed, typed.discard);
        await expect(shown(page)).toBeVisible();
        await expect(typed.field).toHaveCount(0);
        await expect(windows(page)).toHaveCount(1);
        expect(await files()).toEqual(before);
      }),
    );
  }
}

test(
  'Settings asks before the list of shortcuts opened by its key',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const typed = await SURFACES.Settings(fixture);
    await page.locator('.settings-back').focus();
    await page.keyboard.press('?');
    await answer(typed, typed.cancel);
    await typed.isTyped();
    await expect(page.locator('.shortcuts-overlay')).toHaveCount(0);
  }),
);

test(
  'Settings: Save writes, then the other window opens; a save that fails keeps Settings',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir } = fixture;
    const typed = await SURFACES.Settings(fixture);
    const path = join(conceptionDir, typed.saved![0]);
    const original = await readFile(path, 'utf8');
    await writeFile(path, '{ oops');
    await sendMenu(app, 'search');
    await answer(typed, typed.save!);
    await expect(page.locator('.toast')).toHaveText('Not closed: could not save the settings.');
    await typed.isTyped();
    await expect(page.locator('.search-modal')).toHaveCount(0);

    await writeFile(path, original);
    await sendMenu(app, 'search');
    await answer(typed, typed.save!);
    await expect(page.locator('.search-modal')).toBeVisible();
    expect(await readFile(path, 'utf8')).toMatch(typed.saved![1]);
  }),
);

/** Choose a result of Search. */
async function choose({ app, window: page }: BootedApp, query: string): Promise<void> {
  await sendMenu(app, 'search');
  await page.locator('.search-modal-input').fill(query);
  await page.locator('.search-row', { hasText: query }).first().click();
}

const title = (page: Page, kind: string): Locator => page.locator(`.${kind} .modal-title`);

test(
  'an edited Markdown note asks before a file chosen in Search takes its place',
  withFixture(async (fixture) => {
    const { window: page, files } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    const before = await files();
    await choose(fixture, 'Dunlin');
    await answer(typed, typed.cancel);
    await typed.isTyped();
    // Search is back as it was, for another choice.
    await expect(page.locator('.search-modal-input')).toHaveValue('Dunlin');
    await expect(page.locator('.search-modal-input')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(typed.field).toBeFocused();

    await choose(fixture, 'Dunlin');
    await answer(typed, typed.discard);
    await expect(page.locator('.note-modal .modal-body')).toContainText('Dunlin text.');
    await expect(page.locator('.search-modal')).toHaveCount(0);
    await expect(windows(page)).toHaveCount(1);
    expect(await files()).toEqual(before);
  }),
);

test(
  'an edited Markdown note asks before the note of a project, which opens nothing on Cancel',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const notes = join(conceptionDir, 'projects', '2026-04', '2026-04-26-sample', 'notes');
    await mkdir(notes);
    await writeFile(join(notes, '01-plover.md'), '# Plover\n\nPlover text.\n');
    const isFound = (): Promise<boolean> =>
      page.evaluate(async () => (await window.condash.search('Plover')).hits.length > 0);
    await expect.poll(isFound).toBe(true);
    const typed = await SURFACES['a Markdown note'](fixture);
    const chooseNote = async (): Promise<void> => {
      await sendMenu(fixture.app, 'search');
      await page.locator('.search-modal-input').fill('Plover');
      await page.locator('.search-row', { hasText: 'plover' }).last().click();
    };
    await chooseNote();
    await answer(typed, typed.cancel);
    await typed.isTyped();
    await expect(page.locator('.project-tab')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await chooseNote();
    await answer(typed, typed.discard);
    await expect(page.locator('.note-modal .modal-body')).toContainText('Plover text.');
    await expect(page.locator('.project-tab')).toHaveCount(1);
  }),
);

test(
  'a link to the note being edited shows it with its text',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    await choose(fixture, 'Heron');
    await page.locator('.html-note-modal').getByRole('link', { name: 'to Curlew' }).click();
    await expect(page.locator('.html-note-modal')).toHaveCount(0);
    await expect(typed.question).toHaveCount(0);
    await typed.isTyped();
  }),
);

/** The document on top is this one, and takes what is typed. */
async function isOnTop(page: Page, kind: string): Promise<void> {
  await expect(page.locator('[aria-modal="true"]').last()).toHaveClass(
    new RegExp(`(^| )${kind}( |$)`),
  );
  await expect(page.locator(`.${kind} :focus, .${kind}:focus`)).not.toHaveCount(0);
}

test(
  'an edited Markdown note under another one comes to the top when it is chosen in Search',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    await choose(fixture, 'Heron');
    await isOnTop(page, 'html-note-modal');
    await choose(fixture, 'Curlew');
    await isOnTop(page, 'note-modal');
    await expect(page.locator('.search-modal')).toHaveCount(0);
    await expect(typed.question).toHaveCount(0);
    await expect(windows(page)).toHaveCount(2);
    await typed.isTyped();
    // Its text is where it was typed, and can be typed further.
    await typed.field.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' and more');
    await expect(typed.field).toContainText('typed text and more');
  }),
);

test(
  'an HTML note with an answer comes to the top when it is chosen in Search',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const typed = await SURFACES['an HTML note'](fixture);
    await choose(fixture, 'Curlew');
    await isOnTop(page, 'note-modal');
    await choose(fixture, 'Heron');
    await isOnTop(page, 'html-note-modal');
    await expect(windows(page)).toHaveCount(2);
    await typed.isTyped();
  }),
);

test(
  'a link of an MDX note to the note being edited under it brings that one to the top',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const typed = await SURFACES['a Markdown note'](fixture);
    await choose(fixture, 'Heron');
    await page.locator('.html-note-modal').getByRole('link', { name: 'to Magpie' }).click();
    await isOnTop(page, 'mdx-modal');
    await page.locator('.mdx-modal').getByRole('link', { name: 'to Curlew' }).click();
    await isOnTop(page, 'note-modal');
    await expect(windows(page)).toHaveCount(2);
    await typed.isTyped();
  }),
);

for (const choice of ['cancel', 'discard', 'save'] as const) {
  test(
    `an MDX note with an answer asks before a link to another one: ${choice}`,
    withFixture(async (fixture) => {
      const { window: page, conceptionDir, files } = fixture;
      const typed = await SURFACES['an MDX note'](fixture);
      const before = await files();
      await page.locator('.mdx-modal').getByRole('link', { name: 'to Snipe' }).click();
      await answer(typed, typed[choice]!);
      await expect(typed.question).toHaveCount(0);
      await expect(title(page, 'mdx-modal')).toHaveText(choice === 'cancel' ? 'Magpie' : 'Snipe');
      if (choice === 'cancel') await typed.isTyped();
      const [path, content] = typed.saved!;
      const savedPath = join(conceptionDir, path);
      const after = await files();
      if (choice === 'save') expect(after[savedPath]).toMatch(content);
      expect({ ...after, [savedPath]: before[savedPath] }).toEqual(
        choice === 'save' ? before : { ...before, [savedPath]: after[savedPath] },
      );
      if (choice !== 'save') expect(after).toEqual(before);
    }),
  );
}

test(
  'an HTML note over an MDX note, both with answers: a link to another MDX note asks both',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const mdx = await SURFACES['an MDX note'](fixture);
    await choose(fixture, 'Heron');
    const field = page.locator('.html-note-modal textarea');
    await field.fill('typed text');
    const html = page.locator('.html-note-modal .modal-confirm');
    const link = page.locator('.html-note-modal').getByRole('link', { name: 'to Snipe' });
    await link.click();
    await html.getByRole('button', { name: 'Discard' }).click();
    await answer(mdx, mdx.cancel);
    await expect(field).toHaveValue('typed text');
    await expect(title(page, 'mdx-modal')).toHaveText('Magpie');

    await link.click();
    await html.getByRole('button', { name: 'Discard' }).click();
    await answer(mdx, mdx.discard);
    await expect(title(page, 'mdx-modal')).toHaveText('Snipe');
    await expect(windows(page)).toHaveCount(1);
  }),
);

test(
  'pasted answers ask before another HTML note takes the place of theirs',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const typed = await SURFACES['pasted answers'](fixture);
    // Search opens under this dialog, where no user can click today.
    const godwit = page.locator('.search-row', { hasText: 'Godwit' }).first();
    await sendMenu(app, 'search');
    await page.locator('.search-modal-input').fill('Godwit');
    await godwit.dispatchEvent('click');
    await answer(typed, typed.cancel);
    await typed.isTyped();
    await expect(title(page, 'html-note-modal')).toHaveText('Heron');
    await godwit.dispatchEvent('click');
    await answer(typed, typed.discard);
    await expect(title(page, 'html-note-modal')).toHaveText('Godwit');
    await expect(typed.field).toHaveCount(0);
  }),
);

test(
  '"Waits for" with a typed reason asks before a change that came back late opens it again',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const gate = await holdFirstCalls(app, 'setNext', 1);
    await page.locator('article.row', { hasText: 'Sample project' }).click({ button: 'right' });
    await page
      .locator('.card-menu')
      .getByRole('group', { name: 'Waits for' })
      .getByRole('menuitemradio', { name: 'An agent', exact: true })
      .click();
    await expect.poll(gate.count).toBe(1);
    const typed = await SURFACES['Waits for'](fixture);
    const current = { next: 'user', nextReason: 'other reason', nextBlockedBy: [] };
    await gate.releaseWithValue(0, { outcome: 'changed', current });
    await answer(typed, typed.cancel);
    await typed.isTyped();
    await expect(waitsFor(page)).toHaveCount(1);
  }),
);

test(
  'a project created after its window was left does not close the next window',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const gate = await holdFirstCalls(app, 'createProject', 1);
    const project = await SURFACES['New project'](fixture);
    await project.field.press('Enter');
    await expect.poll(gate.count).toBe(1);
    await sendMenu(app, 'open-settings');
    await answer(project, project.discard);
    const field = page.getByLabel('Workspace path');
    await field.fill('/tmp/first-workspace');
    await gate.releaseWithOriginal(0);
    await expect(page.locator('.toast')).toContainText('Created');
    await expect(field).toHaveValue('/tmp/first-workspace');
  }),
);

/** Count what main is asked instead of quitting. */
async function countQuits({ app }: BootedApp): Promise<() => Promise<number>> {
  await app.evaluate(({ ipcMain }) => {
    const probe = globalThis as { quits?: number };
    probe.quits = 0;
    ipcMain.removeHandler('quitApp');
    ipcMain.handle('quitApp', () => void (probe.quits! += 1));
  });
  return () => app.evaluate(() => (globalThis as { quits?: number }).quits!);
}

const quitQuestion = (page: Page): Locator =>
  page.getByRole('alertdialog', { name: 'Quit Condash?' });

async function confirmQuit({ app, window: page }: BootedApp): Promise<void> {
  await sendMenu(app, 'request-quit');
  await quitQuestion(page).getByRole('button', { name: 'Quit', exact: true }).click();
}

for (const [name, type] of Object.entries(SURFACES)) {
  test(
    `quitting with ${name}: cancelled it costs nothing, confirmed it asks`,
    withFixture(async (fixture) => {
      const { app, window: page, files } = fixture;
      const quits = await countQuits(fixture);
      const typed = await type(fixture);
      const before = await files();
      await sendMenu(app, 'request-quit');
      const quit = quitQuestion(page).getByRole('button', { name: 'Quit', exact: true });
      await expect(quit).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(quitQuestion(page)).toHaveCount(0);
      await expect(typed.field).toBeFocused();
      await typed.isTyped();

      await confirmQuit(fixture);
      await answer(typed, typed.cancel);
      await expect(typed.field).toBeFocused();
      await typed.isTyped();
      expect(await quits()).toBe(0);

      await confirmQuit(fixture);
      await answer(typed, typed.discard);
      await expect.poll(quits).toBe(1);
      expect(await files()).toEqual(before);
    }),
  );
}

test(
  'quitting saves the answers of a note when asked to, and stops when they cannot be',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const quits = await countQuits(fixture);
    const typed = await SURFACES['an MDX note'](fixture);
    const path = join(conceptionDir, typed.saved![0]);
    const original = await readFile(path, 'utf8');
    await writeFile(path, 'changed on disk\n');
    await confirmQuit(fixture);
    await answer(typed, typed.save!);
    await expect(page.locator('.toast')).toHaveText('Not quitting: could not save “Magpie”.');
    await typed.isTyped();
    expect(await quits()).toBe(0);

    await writeFile(path, original);
    await confirmQuit(fixture);
    await answer(typed, typed.save!);
    await expect.poll(quits).toBe(1);
    expect(await readFile(path, 'utf8')).toMatch(typed.saved![1]);
  }),
);

const CREATIONS: Record<
  string,
  { channel: string; ask: (page: Page) => Promise<void>; path: string }
> = {
  'a note of a project': {
    channel: 'createProjectNote',
    ask: async (page) => {
      await page.locator('article.row', { hasText: 'Sample project' }).click();
      await page
        .locator('.pane-project')
        .getByRole('button', { name: '+ Add note' })
        .first()
        .click();
    },
    path: 'projects/2026-04/2026-04-26-sample/notes/01-typed-name.md',
  },
  'a note of a pane': {
    channel: 'treeCreateMd',
    ask: (page) =>
      page
        .locator('.resources-pane .tree-dir-header[data-root="true"]')
        .getByRole('button', { name: 'Create new markdown file' })
        .click(),
    path: 'resources/typed-name.md',
  },
};

for (const [name, { channel, ask, path }] of Object.entries(CREATIONS)) {
  test(
    `${name} still being created when a switch starts stays in its conception`,
    withFixture(async (fixture) => {
      const { app, window: page, conceptionDir, second, switchTo, files } = fixture;
      const gate = await holdFirstCalls(app, channel, 1);
      await ask(page);
      await page.locator('.prompt-input').fill('typed-name');
      await page.keyboard.press('Enter');
      await expect.poll(gate.count).toBe(1);
      await switchTo(second);
      // Long enough for a switch that does not wait.
      await page.waitForTimeout(500);
      await gate.releaseWithOriginal(0);
      await expect(conception(page)).toHaveText(second);
      await expect(page.locator('article.row', { hasText: 'Second project' })).toBeVisible();
      await page.waitForTimeout(300);
      await expect(windows(page)).toHaveCount(0);
      const after = Object.keys(await files());
      expect(after).toContain(join(conceptionDir, path));
      expect(after).not.toContain(join(second, path));
    }),
  );
}

const quitAnyway = (page: Page): Locator =>
  page.getByRole('alertdialog', { name: 'Quit without waiting?' });

/** Start a note whose creation does not end. */
async function startCreation({ app, window: page }: BootedApp) {
  const { channel, ask } = CREATIONS['a note of a pane'];
  const gate = await holdFirstCalls(app, channel, 1);
  await ask(page);
  await page.locator('.prompt-input').fill('typed-name');
  await page.keyboard.press('Enter');
  await expect.poll(gate.count).toBe(1);
  return gate;
}

test(
  'quitting while a note is being created asks whether to wait, and can quit anyway',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const quits = await countQuits(fixture);
    await startCreation(fixture);
    await confirmQuit(fixture);
    await expect(quitAnyway(page)).toContainText('a note or a folder is still being created');
    expect(await quits()).toBe(0);
    await quitAnyway(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(quitAnyway(page)).toHaveCount(0);

    // Text typed meanwhile is still asked about.
    const typed = await SURFACES.Settings(fixture);
    await confirmQuit(fixture);
    await quitAnyway(page).getByRole('button', { name: 'Quit anyway' }).click();
    await answer(typed, typed.cancel);
    await expect(typed.field).toBeFocused();
    await typed.isTyped();
    expect(await quits()).toBe(0);

    await confirmQuit(fixture);
    await quitAnyway(page).getByRole('button', { name: 'Quit anyway' }).click();
    await answer(typed, typed.discard);
    await expect.poll(quits).toBe(1);
  }),
);

for (const isCancelled of [false, true]) {
  test(
    `a creation that ends after Quit ${isCancelled ? 'was cancelled does not quit' : 'was asked quits'}`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const quits = await countQuits(fixture);
      const gate = await startCreation(fixture);
      await confirmQuit(fixture);
      await expect(quitAnyway(page)).toBeVisible();
      if (isCancelled) await page.keyboard.press('Escape');
      await gate.releaseWithOriginal(0);
      await expect(quitAnyway(page)).toHaveCount(0);
      await expect(title(page, 'note-modal')).toBeVisible();
      await page.waitForTimeout(300);
      expect(await quits()).toBe(isCancelled ? 0 : 1);
    }),
  );
}

test(
  'a switch that waits for a note being created says so for as long as it waits',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir, second, switchTo } = fixture;
    const gate = await startCreation(fixture);
    await switchTo(second);
    const toast = page.locator('.toast');
    const message = 'Conception not changed yet: a note or a folder is still being created.';
    await expect(toast).toHaveText(message);
    // Longer than a message that goes by itself.
    await page.waitForTimeout(4500);
    await expect(toast).toHaveText(message);
    await expect(conception(page)).toHaveText(conceptionDir);
    await gate.releaseWithOriginal(0);
    await expect(conception(page)).toHaveText(second);
    await expect(toast).toHaveCount(0);
  }),
);

test(
  'File → Open Recent: the tick stays on the conception that is open',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir, second, switchTo } = fixture;
    await switchTo(second);
    await expect(conception(page)).toHaveText(second);
    await switchTo(conceptionDir);
    await expect(conception(page)).toHaveText(conceptionDir);
    await expect(page.locator('.app.conception-changing')).toHaveCount(0);

    const ticks = (): Promise<boolean[]> =>
      app.evaluate(({ Menu }) => {
        const file = Menu.getApplicationMenu()!.items.find((item) => item.label === 'File')!;
        const recent = file.submenu!.items.find((item) => item.label === 'Open Recent')!;
        return recent
          .submenu!.items.filter((item) => item.type === 'checkbox')
          .map((item) => item.checked);
      });
    const choosePlace = (place: number): Promise<void> =>
      app.evaluate(({ Menu, BrowserWindow }, index) => {
        const file = Menu.getApplicationMenu()!.items.find((item) => item.label === 'File')!;
        const recent = file.submenu!.items.find((item) => item.label === 'Open Recent')!;
        recent.submenu!.items[index].click(undefined, BrowserWindow.getAllWindows()[0]);
      }, place);

    await expect.poll(ticks).toEqual([true, false]);
    await choosePlace(0);
    expect(await ticks()).toEqual([true, false]);

    const typed = await SURFACES['a Markdown note'](fixture);
    await choosePlace(1);
    await expect(typed.question).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await ticks()).toEqual([true, false]);

    await choosePlace(1);
    await answer(typed, typed.discard);
    await expect(conception(page)).toHaveText(second);
    // The most recent one comes first.
    await expect.poll(ticks).toEqual([true, false]);
  }),
);

test(
  'a step that cannot be saved stops the switch, and has the focus again after Cancel',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir, second, switchTo } = fixture;
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('editStepText');
      ipcMain.handle('editStepText', () => {
        throw new Error('disk full');
      });
    });
    await page.locator('article.row', { hasText: 'Sample project' }).click();
    await page.locator('.step-text-editable', { hasText: 'First step' }).click();
    const field = page.locator('.steps-list .step-edit-input');
    await field.fill('First step, typed');
    const question = page.getByRole('alertdialog', { name: 'Close with unsaved changes?' });
    for (const leave of ['Escape', 'Enter']) {
      await switchTo(second);
      await expect(page.locator('.toast')).toContainText('Edit step failed');
      await expect(question).toBeVisible();
      if (leave === 'Enter')
        await question.getByRole('button', { name: 'Cancel', exact: true }).focus();
      await page.keyboard.press(leave);
      await expect(question).toHaveCount(0);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('First step, typed');
    }
    await expect(conception(page)).toHaveText(conceptionDir);
  }),
);

for (const name of ['a Markdown note', 'Settings', 'New project', 'a new step']) {
  test(
    `Tab pressed while the folder picker is open: ${name} has the focus again after Cancel`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const typed = await SURFACES[name](fixture);
      for (const tabs of [1, 2, 5]) {
        const end = await startChange(fixture, 'the folder picker');
        await answer(typed, typed.discard);
        await isChanging(page);
        for (let i = 0; i < tabs; i++) {
          await page.keyboard.press('Tab');
          await expect(page.locator('.status-bar :focus')).toHaveCount(0);
        }
        await end(false);
        await expect(page.locator('.app.conception-changing')).toHaveCount(0);
        await expect(typed.field).toBeFocused();
        await typed.isTyped();
      }
    }),
  );
}

test(
  'the status bar and its list of commits cannot be used while the folder picker is open',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const commits = page.getByRole('dialog', { name: 'Recent commits' });
    await page.locator('.status-bar button.status-pill').click();
    await expect(commits).toBeVisible();
    const end = await startChange(fixture, 'the folder picker');
    await isChanging(page);
    await expect(commits).toHaveCount(0);
    const syncs = await holdFirstCalls(app, 'autoSyncNow', 1);
    const { x, y, width, height } = (await page
      .locator('.status-bar')
      .getByRole('button', { name: 'Sync now', includeHidden: true })
      .boundingBox())!;
    await page.mouse.click(x + width / 2, y + height / 2);
    await page.waitForTimeout(200);
    expect(await syncs.count()).toBe(0);
    await end(false);
    await expect(page.locator('.app.conception-changing')).toHaveCount(0);
    await page.locator('.status-bar').getByRole('button', { name: 'Sync now' }).click();
    await expect.poll(syncs.count).toBe(1);
    await syncs.releaseWithOriginal(0);
  }),
);

/** Bring a message up over the window. */
async function showToast({ window: page, second, switchTo }: Fixture, typed: Typed): Promise<void> {
  await switchTo(join(second, 'missing'));
  await answer(typed, typed.discard);
  await expect(page.locator('.toast')).toContainText('Open failed');
  await expect(page.locator('.app.conception-changing')).toHaveCount(0);
  await expect(typed.field).toBeFocused();
}

for (const name of ['New project', 'Waits for', 'the question for a name', 'pasted answers']) {
  test(
    `a click on a message over ${name} closes the message only`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const typed = await SURFACES[name](fixture);
      const toast = page.locator('.toast');
      for (const click of ['click', 'dblclick'] as const) {
        await showToast(fixture, typed);
        const { x, y, width, height } = (await toast.boundingBox())!;
        await page.mouse[click](x + width / 2, y + height / 2);
        await expect(toast).toHaveCount(0);
        await expect(typed.field).toBeFocused();
        await typed.isTyped();
      }
    }),
  );
}

for (const file of ['conception', 'global'] as const) {
  test(
    `Settings that cannot read the ${file} file: they say so, close, and a switch asks`,
    withFixture(async (fixture) => {
      const { app, window: page, conceptionDir, userDataDir, second, switchTo } = fixture;
      const isGlobal = file === 'global';
      const path = isGlobal
        ? join(userDataDir, 'condash', 'settings.json')
        : join(conceptionDir, '.condash', 'settings.json');
      const original = await readFile(path, 'utf8');
      const settings = page.locator('.settings-modal');
      const question = page.getByRole('dialog', { name: 'Unsaved edits' });
      const field = isGlobal
        ? page.getByPlaceholder('/bin/bash')
        : page.getByLabel('Workspace path');
      const typeText = async (): Promise<void> => {
        await sendMenu(app, 'open-settings');
        await expect(settings.locator('.modal-error')).toContainText(
          isGlobal ? 'Cannot read settings.json' : 'Cannot read .condash/settings.json',
        );
        await field.fill('/bin/typed');
        await field.blur();
      };
      if (isGlobal) {
        // The app itself could not switch without it: only Settings gets the refusal.
        await app.evaluate(({ ipcMain }) => {
          ipcMain.removeHandler('getGlobalSettingsRaw');
          ipcMain.handle('getGlobalSettingsRaw', () => {
            throw new Error('EACCES: permission denied');
          });
        });
      } else {
        await chmod(path, 0o000);
      }
      try {
        await typeText();
        await page.keyboard.press('Escape');
        await question.getByRole('button', { name: 'Keep editing' }).click();
        await expect(field).toHaveValue('/bin/typed');
        await page.keyboard.press('Escape');
        if (!isGlobal) {
          // Refused, and said: the file is not written over.
          await question.getByRole('button', { name: 'Save and close' }).click();
          await expect(settings.locator('.modal-error').last()).toHaveText(
            'Changes to .condash/settings.json are not saved. Read again first.',
          );
          await page.keyboard.press('Escape');
        }
        await question.getByRole('button', { name: 'Discard and close' }).click();
        await expect(settings).toHaveCount(0);

        await typeText();
        await settings.getByRole('button', { name: 'Discard', exact: true }).click();
        await expect(field).toHaveValue('');
        await settings.getByRole('button', { name: 'Back', exact: true }).click();
        await expect(settings).toHaveCount(0);

        await typeText();
        await switchTo(second);
        await question.getByRole('button', { name: 'Discard and close' }).click();
        await expect(conception(page)).toHaveText(second);
        await expect(windows(page)).toHaveCount(0);
      } finally {
        await chmod(path, 0o600);
      }
      if (!isGlobal) expect(await readFile(path, 'utf8')).toBe(original);
    }),
  );
}

test(
  'a page whose first load ends after a switch stays on the conception of the switch',
  withFixture(async (fixture) => {
    const { app, window: page, second, switchTo } = fixture;
    const gate = await holdFirstCalls(app, 'bootstrap', 1);
    await page.reload();
    await expect.poll(gate.count).toBe(1);
    await expect(page.getByText('Pick a conception directory')).toBeVisible();
    await switchTo(second);
    await expect(conception(page)).toHaveText(second);
    await gate.releaseWithOriginal(0);
    // Long enough for the late answer to be applied.
    await page.waitForTimeout(500);
    await expect(conception(page)).toHaveText(second);
    await expect(page.locator('article.row', { hasText: 'Second project' })).toBeVisible();
  }),
);

test(
  'windows without unsaved text give way without a question',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    await openCard(page, 'magpie.mdx');
    await page.locator('.mdx-modal').getByRole('link', { name: 'to Snipe' }).click();
    await expect(title(page, 'mdx-modal')).toHaveText('Snipe');
    await sendMenu(app, 'open-settings');
    await sendMenu(app, 'new-project');
    await expect(page.locator('.new-project-modal')).toBeVisible();
    await expect(page.locator('.settings-modal')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(windows(page)).toHaveCount(0);
    await openWaitsFor(page);
  }),
);
