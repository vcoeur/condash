import { expect, test, type Locator, type Page } from '@playwright/test';
import { chmod, lstat, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sendMenu } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import {
  barEntries,
  chooseInBar,
  copyLine,
  keptLine,
  failedBar,
  modeButton,
  saveButton,
  saveState,
} from './fixtures/note-bar';
import {
  allowNoteSaves,
  conception,
  openCard,
  refuseNoteSaves,
  windows,
  withFixture,
  type Fixture,
} from './fixtures/unsaved-windows';

/** Notes save what the user types by themselves, ask nothing at closing, and lose nobody's
 *  text. The logic alone is in `src/renderer/note-saver.test.ts`. */

interface Kind {
  file: string;
  dialog: string;
  /** Opens the note and puts the caret where the text goes. */
  open: (page: Page) => Promise<Locator>;
  /** Only what the file holds once `text` is in it. */
  withText: (original: string, text: string) => string;
  expectText: (field: Locator, text: string) => Promise<void>;
}

const openField =
  (file: string, selector: string) =>
  async (page: Page): Promise<Locator> => {
    await openCard(page, file);
    const field = page.locator(selector);
    await field.click();
    return field;
  };

const KINDS: Record<string, Kind> = {
  'a Markdown note': {
    file: 'curlew.md',
    dialog: '.note-modal',
    open: async (page) => {
      await openCard(page, 'curlew.md');
      await modeButton(page.locator('.note-modal'), 'Edit').click();
      const editor = page.locator('.note-modal .cm-content');
      await expect(editor).toContainText('First line.');
      await editor.click();
      await page.keyboard.press('Control+End');
      return editor;
    },
    withText: (original, text) => original + text,
    expectText: (field, text) => expect(field).toContainText(text),
  },
  'an HTML note': {
    file: 'heron.note.html',
    dialog: '.html-note-modal',
    open: openField('heron.note.html', '.html-note-modal textarea'),
    withText: (original, text) => original.replace('<textarea>', `<textarea>${text}`),
    expectText: (field, text) => expect(field).toHaveValue(text),
  },
  'an MDX note': {
    file: 'magpie.mdx',
    dialog: '.mdx-modal',
    open: openField('magpie.mdx', '.mdx-modal .plan-answer-text'),
    withText: (original, text) =>
      original.replace('mode: "freeform"', `mode: "freeform", answer: "${text}"`),
    expectText: (field, text) => expect(field).toHaveValue(text),
  },
};
const MARKDOWN = KINDS['a Markdown note'];
const HTML = KINDS['an HTML note'];

const pathOf = ({ conceptionDir }: Fixture, { file }: Kind): string =>
  join(conceptionDir, 'resources', file);
const textOf = (fixture: Fixture, kind: Kind): Promise<string> =>
  readFile(pathOf(fixture, kind), 'utf8');

/** The copies beside the notes, by name. */
async function copiesIn({ conceptionDir }: Fixture): Promise<Record<string, string>> {
  const folder = join(conceptionDir, 'resources');
  const names = (await readdir(folder)).filter((name) => name.includes('-conflict-'));
  const texts = await Promise.all(names.map((name) => readFile(join(folder, name), 'utf8')));
  return Object.fromEntries(names.map((name, index) => [name, texts[index]]));
}

/** What condash kept of the texts that a program replaced, the oldest first. */
const keptFolder = ({ userDataDir }: Fixture): string =>
  join(userDataDir, 'condash', 'replaced-notes');
async function keptIn(fixture: Fixture): Promise<string[]> {
  const names = await readdir(keptFolder(fixture)).catch(() => []);
  for (const name of names) expect(name).toMatch(/^curlew-\d{4}-\d{2}-\d{2}-\d{6}(-\d+)?\.md$/);
  return Promise.all(names.sort().map((name) => readFile(join(keptFolder(fixture), name), 'utf8')));
}
const KEPT = 'A program replaced text that you typed in curlew.md. Your version is kept.';
const keptMessage = (modal: Locator): Locator => keptLine(modal).getByRole('alert');

const clickOutside = (page: Page): Promise<void> => page.mouse.click(5, 120);
const close = (modal: Locator): Promise<void> =>
  modal.getByRole('button', { name: 'Close', exact: true }).click();
/** What asks, in any window. */
const questions = (page: Page): Locator => page.locator('[role="alertdialog"]');

async function chooseInSearch({ app, window: page }: Fixture, query: string): Promise<void> {
  await sendMenu(app, 'search');
  await page.locator('.search-modal-input').fill(query);
  const title = page.locator('.search-title', { hasText: query });
  await page.locator('.search-row', { has: title }).first().click();
}

/** Count what main is asked instead of quitting. */
async function countQuits({ app }: Fixture): Promise<() => Promise<number>> {
  await app.evaluate(({ ipcMain }) => {
    const probe = globalThis as { quits?: number };
    probe.quits = 0;
    ipcMain.removeHandler('quitApp');
    ipcMain.handle('quitApp', () => void (probe.quits! += 1));
  });
  return () => app.evaluate(() => (globalThis as { quits?: number }).quits!);
}

for (const [name, kind] of Object.entries(KINDS)) {
  const { dialog, open, withText, expectText } = kind;

  test(
    `${name} saves itself a second after the last key, and the user types on`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await textOf(fixture, kind);
      const modal = page.locator(dialog);
      const field = await open(page);
      await expect(saveState(modal)).toHaveCount(0);
      const gate = await holdFirstCalls(app, 'saveNote', 1, { whenReleased: true });
      await page.keyboard.type('typed txt');
      await expect(saveState(modal)).toHaveText('Saving…');
      await expect(saveButton(modal)).toHaveCount(0);
      expect(await textOf(fixture, kind)).toBe(original);

      // Inside the text: a save that drew the field again would send the caret to an end.
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await expect.poll(gate.count).toBe(1);
      await gate.releaseWithOriginal(0);
      await expect(saveState(modal)).toHaveText('Saved');
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed txt'));
      // Long enough for the watcher to tell of the save.
      await page.waitForTimeout(800);
      await expect(field).toBeFocused();
      await page.keyboard.type('e');
      await expectText(field, 'typed text');
      await expect(saveState(modal)).toHaveText('Saving…');
      await expect(saveState(modal)).toHaveText('Saved');
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed text'));
      await expect(modal.getByText('Changed on disk')).toHaveCount(0);

      // The undo history of the field went through both saves.
      await page.keyboard.press('Control+z');
      await expectText(field, 'typed txt');
      expect(await copiesIn(fixture)).toEqual({});
    }),
  );

  const WAYS: Record<string, (fixture: Fixture, modal: Locator) => Promise<void>> = {
    Close: (_, modal) => close(modal),
    'Escape twice': async ({ window: page }, modal) => {
      await page.keyboard.press('Escape');
      await expect(modal).toBeVisible();
      await page.keyboard.press('Escape');
    },
    'a click outside': ({ window: page }) => clickOutside(page),
    'another note': async (fixture, modal) => {
      const next = { '.note-modal': 'Dunlin', '.html-note-modal': 'Godwit' }[dialog];
      // Search does not know the old MDX notes.
      if (next) await chooseInSearch(fixture, next);
      else await modal.getByRole('link', { name: 'to Snipe' }).click();
      await expect(modal).toContainText(next ?? 'Snipe text.');
      await expect(windows(fixture.window)).toHaveCount(1);
      await close(modal);
    },
    'another conception': async ({ window: page, second, switchTo }) => {
      await switchTo(second);
      await expect(conception(page)).toHaveText(second);
    },
    'the reload of the window': async ({ app }) => {
      await app.evaluate(({ BrowserWindow, Menu }) => {
        const [window] = BrowserWindow.getAllWindows();
        const view = Menu.getApplicationMenu()!.items.find((item) => item.label === 'View')!;
        const reload = view.submenu!.items.find((item) => item.label === 'Reload window')!;
        setTimeout(() => reload.click(undefined, window, window.webContents));
      });
    },
  };
  for (const [way, leave] of Object.entries(WAYS)) {
    test(
      `${name}: ${way} saves first, and asks nothing`,
      withFixture(async (fixture) => {
        const { window: page } = fixture;
        const original = await textOf(fixture, kind);
        await open(page);
        await page.keyboard.type('typed text');
        await leave(fixture, page.locator(dialog));
        await expect(windows(page)).toHaveCount(0);
        // Read once: the window is gone, so nothing would save later.
        expect(await textOf(fixture, kind)).toBe(withText(original, 'typed text'));
        await expect(questions(page)).toHaveCount(0);
      }),
    );
  }

  test(
    `${name}: quitting saves first`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await textOf(fixture, kind);
      const quits = await countQuits(fixture);
      await open(page);
      await page.keyboard.type('typed');
      await sendMenu(app, 'request-quit');
      const quit = page.getByRole('alertdialog', { name: 'Quit Condash?' });
      await quit.getByRole('button', { name: 'Quit', exact: true }).click();
      await expect.poll(quits).toBe(1);
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed'));
    }),
  );

  test(
    `${name}: closing the app saves first`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await textOf(fixture, kind);
      let hasExited = false;
      app.process().once('exit', () => (hasExited = true));
      await open(page);
      await page.keyboard.type('typed');
      await app.evaluate(({ BrowserWindow }) => {
        const [window] = BrowserWindow.getAllWindows();
        setTimeout(() => window.close());
      });
      await expect.poll(() => hasExited).toBe(true);
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed'));
    }),
  );

  test(
    `${name} that cannot be saved says why, stays, and saves by itself once it can`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await textOf(fixture, kind);
      const modal = page.locator(dialog);
      await refuseNoteSaves(app);
      const field = await open(page);
      await page.keyboard.type('typed text');
      const bar = failedBar(modal);
      await expect(bar).toContainText(
        'Your last changes are not saved: condash may not write in this folder.',
      );
      await expect(saveState(modal)).toHaveText('Not saved');
      await expect(bar.getByRole('button')).toHaveText(['Try again', 'Copy my text']);
      await expect(field).toBeFocused();

      await bar.getByRole('button', { name: 'Copy my text' }).click();
      await expect(
        modal.getByText('Text copied').or(modal.getByText('Answers copied')),
      ).toBeVisible();
      expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('typed text');

      await close(modal);
      await expect(bar.getByRole('button')).toHaveText(['Try again', 'Copy my text', 'Discard']);
      await expectText(field, 'typed text');
      await expect(questions(page)).toHaveCount(0);

      await allowNoteSaves(app);
      await expect(bar).toHaveCount(0, { timeout: 8000 });
      await expect(saveState(modal)).toHaveText('Saved');
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed text'));
      await expect(modal).toBeVisible();
      await close(modal);
      await expect(modal).toHaveCount(0);
    }),
  );

  test(
    `${name}: Try again saves, and Discard leaves without the text`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await textOf(fixture, kind);
      const modal = page.locator(dialog);
      await refuseNoteSaves(app);
      await open(page);
      await page.keyboard.type('typed');
      await page.keyboard.press('Control+s');
      await expect(failedBar(modal)).toBeVisible();
      await allowNoteSaves(app);
      await failedBar(modal).getByRole('button', { name: 'Try again' }).click();
      await expect(saveState(modal)).toHaveText('Saved');
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed'));

      await refuseNoteSaves(app);
      await page.keyboard.type(' more');
      await clickOutside(page);
      await failedBar(modal).getByRole('button', { name: 'Discard' }).click();
      await expect(modal).toHaveCount(0);
      await allowNoteSaves(app);
      // Longer than the next try would take.
      await page.waitForTimeout(6000);
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed'));
    }),
  );

  test(
    `${name}: a write that never ends keeps nobody in the note`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await textOf(fixture, kind);
      const modal = page.locator(dialog);
      await holdFirstCalls(app, 'saveNote', 1, { whenReleased: true });
      await open(page);
      await page.keyboard.type('typed text');
      await close(modal);
      await expect(saveState(modal)).toHaveText('Saving…');
      await expect(modal).toBeVisible();
      const bar = failedBar(modal);
      await expect(bar).toContainText('the disk has not answered after five seconds', {
        timeout: 7000,
      });
      await bar.getByRole('button', { name: 'Discard' }).click();
      await expect(modal).toHaveCount(0);
      expect(await textOf(fixture, kind)).toBe(original);
    }),
  );

  test(
    `${name} changed on both sides goes on in a copy, where the user types`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const original = await textOf(fixture, kind);
      const modal = page.locator(dialog);
      const path = pathOf(fixture, kind);
      const field = await open(page);
      await page.keyboard.type('mine txt');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      const theirs = withText(original, 'their text');
      await writeFile(path, theirs);
      await expect(copyLine(modal)).toContainText(
        'The note also changed on disk. You are now writing in a copy.',
      );
      await expect(modal.locator('.modal-title')).toHaveText(/ \(your copy\)$/);
      await expect(field).toBeFocused();
      await page.keyboard.type('e');
      await expectText(field, 'mine text');
      await expect(saveState(modal)).toHaveText('Saving…');
      await expect(saveState(modal)).toHaveText('Saved');

      expect(await textOf(fixture, kind)).toBe(theirs);
      const copies = await copiesIn(fixture);
      const [copyName] = Object.keys(copies);
      const extension = kind.file.slice(kind.file.indexOf('.'));
      expect(copyName).toMatch(
        new RegExp(
          `^${kind.file.slice(0, -extension.length)}-conflict-\\d{4}-\\d\\d-\\d\\d-\\d{4}${extension.replace(/\./g, '\\.')}$`,
        ),
      );
      expect(copies).toEqual({ [copyName]: withText(original, 'mine text') });
      await expect(modal.locator('.modal-title')).toHaveAttribute(
        'title',
        join(path, '..', copyName),
      );

      await page.keyboard.type('!');
      await copyLine(modal).getByRole('button', { name: 'Open the other version' }).click();
      await expect(copyLine(modal)).toHaveCount(0);
      await expect(modal.locator('.modal-title')).toHaveAttribute('title', path);
      await expect(modal.locator('.modal-title')).not.toContainText('your copy');
      expect((await copiesIn(fixture))[copyName]).toBe(withText(original, 'mine te!xt'));
      expect(await textOf(fixture, kind)).toBe(theirs);
    }),
  );

  for (const isDuringSave of [false, true])
    test(
      `${name}: an older version written ${isDuringSave ? 'as the save ends' : 'after the save'} takes nothing away`,
      withFixture(async (fixture) => {
        const { app, window: page } = fixture;
        const original = await textOf(fixture, kind);
        const older = `${original}\n\nTheir line.\n`;
        const modal = page.locator(dialog);
        const field = await open(page);
        if (isDuringSave) {
          // It is written once condash has written, before condash reads the file again.
          const gate = await holdFirstCalls(app, 'saveNote', 1);
          await page.keyboard.type('mine txt');
          await expect.poll(() => textOf(fixture, kind)).toBe(withText(original, 'mine txt'));
          await writeFile(pathOf(fixture, kind), older);
          await gate.releaseWithOriginal(0);
        } else {
          await page.keyboard.type('mine txt');
          await expect(saveState(modal)).toHaveText('Saved');
          await writeFile(pathOf(fixture, kind), older);
        }
        if (kind === MARKDOWN) {
          await expect(keptMessage(modal)).toHaveText(KEPT);
          await expect(field).toContainText('Their line.');
          await expect(field).not.toContainText('mine txt');
          await expect(field).toBeFocused();
          expect(await keptIn(fixture)).toEqual([withText(original, 'mine txt')]);
          expect(await copiesIn(fixture)).toEqual({});
          expect(await textOf(fixture, kind)).toBe(older);
          return;
        } else {
          await expect.poll(() => textOf(fixture, kind)).toBe(withText(older, 'mine txt'));
          await expect(saveState(modal)).toHaveText('Saved');
          await expect(modal).toContainText('Their line.');
          expect(await copiesIn(fixture)).toEqual({});
        }
        await expectText(field, 'mine txt');
        await expect(field).toBeFocused();
        expect(await keptIn(fixture)).toEqual([]);
        await chooseInBar(modal, 'Undo all changes');
        await questions(page).getByRole('button', { name: 'Undo all changes' }).click();
        await expect(field).not.toContainText('mine txt');
        await expectText(field, '');
      }),
    );

  test(
    `${name} deleted under unsaved text goes on in a copy`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const original = await textOf(fixture, kind);
      const modal = page.locator(dialog);
      const field = await open(page);
      await page.keyboard.type('mine');
      await rm(pathOf(fixture, kind));
      await expect(copyLine(modal)).toHaveText(
        'The note was deleted on disk. You are now writing in a copy.',
      );
      await expect(field).toBeFocused();
      expect(Object.values(await copiesIn(fixture))).toEqual([withText(original, 'mine')]);
      await expect(stat(pathOf(fixture, kind))).rejects.toThrow('ENOENT');
    }),
  );

  test(
    `${name} deleted after its save is not called saved any more`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const modal = page.locator(dialog);
      const field = await open(page);
      await page.keyboard.type('mine');
      await expect(saveState(modal)).toHaveText('Saved');
      await rm(pathOf(fixture, kind));
      await expect(modal.getByText('Deleted on disk')).toBeVisible();
      await expect(saveState(modal)).toHaveCount(0);
      await expectText(field, 'mine');
    }),
  );

  test(
    `${name} changed by somebody else while it closes: both texts are kept, and it is said`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const original = await textOf(fixture, kind);
      const gate = await holdFirstCalls(app, 'saveNote', 1, { whenReleased: true });
      await open(page);
      await page.keyboard.type('mine');
      await close(page.locator(dialog));
      await expect.poll(gate.count).toBe(1);
      const theirs = withText(original, 'theirs');
      await writeFile(pathOf(fixture, kind), theirs);
      await gate.releaseWithOriginal(0);
      await expect(windows(page)).toHaveCount(0);
      const copies = await copiesIn(fixture);
      const [copyName] = Object.keys(copies);
      await expect(page.locator('.toast')).toHaveText(
        `The note changed on disk while you were writing. Your text is in ${copyName}.`,
      );
      expect(copies).toEqual({ [copyName]: withText(original, 'mine') });
      expect(await textOf(fixture, kind)).toBe(theirs);
    }),
  );

  test(
    `${name}: an export while the user types saves first, and is made`,
    withFixture(async (fixture) => {
      const { app, window: page, userDataDir } = fixture;
      const original = await textOf(fixture, kind);
      const modal = page.locator(dialog);
      const output = join(userDataDir, 'export.pdf');
      await app.evaluate(({ dialog: dialogs }, filePath) => {
        dialogs.showSaveDialog = (async () => ({ canceled: false, filePath })) as never;
      }, output);
      await open(page);
      await page.keyboard.type('typed text');
      // Only the text on show is exported, and Read saves first.
      if (kind === MARKDOWN) await modeButton(modal, 'Read').click();
      await chooseInBar(modal, 'Export as PDF…');
      await expect(modal.getByText('PDF exported')).toBeVisible({ timeout: 20_000 });
      expect((await readFile(output)).subarray(0, 5).toString()).toBe('%PDF-');
      expect(await textOf(fixture, kind)).toBe(withText(original, 'typed text'));

      if (kind === MARKDOWN) return;
      await refuseNoteSaves(app);
      await modal.locator('textarea').focus();
      await page.keyboard.press('Control+End');
      await page.keyboard.type(' more');
      await rm(output);
      await chooseInBar(modal, 'Export as PDF…');
      await expect(modal.locator('.modal-error')).toContainText(
        'Could not export the PDF: the last changes are not saved',
      );
      await expect(stat(output)).rejects.toThrow('ENOENT');
    }),
  );
}

test(
  'a folder that cannot be written keeps the note open until it can',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const folder = join(conceptionDir, 'resources');
    const original = await textOf(fixture, HTML);
    const modal = page.locator(HTML.dialog);
    await HTML.open(page);
    await page.keyboard.type('typed text');
    await chmod(folder, 0o555);
    try {
      await clickOutside(page);
      await expect(failedBar(modal)).toContainText('condash may not write in this folder');
      await expect(modal).toBeVisible();
      expect(await textOf(fixture, HTML)).toBe(original);
    } finally {
      await chmod(folder, 0o755);
    }
    await failedBar(modal).getByRole('button', { name: 'Try again' }).click();
    await expect(saveState(modal)).toHaveText('Saved');
    expect(await textOf(fixture, HTML)).toBe(HTML.withText(original, 'typed text'));
  }),
);

test(
  'leaving the field and going to Read save at once',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const modal = page.locator(MARKDOWN.dialog);
    const original = await textOf(fixture, MARKDOWN);
    await MARKDOWN.open(page);
    await page.keyboard.type('typed text');
    await modeButton(modal, 'Read').click();
    await expect(modal.locator('.md-rendered')).toContainText('typed text');
    expect(await textOf(fixture, MARKDOWN)).toBe(MARKDOWN.withText(original, 'typed text'));
    await close(modal);

    const html = page.locator(HTML.dialog);
    await HTML.open(page);
    // The save a second after the last key never comes: only leaving the field is left.
    await page.evaluate(() => {
      const { setTimeout } = window;
      window.setTimeout = ((run: () => void, delay?: number) =>
        delay === 1000 ? 0 : setTimeout(run, delay)) as typeof window.setTimeout;
    });
    await page.keyboard.type('typed text');
    await page.keyboard.press('Escape');
    await expect(saveState(html)).toHaveText('Saved');
  }),
);

test(
  'a Markdown note: a line reworked after a write by a program is kept when an older version comes',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const path = pathOf(fixture, MARKDOWN);
    const original = await textOf(fixture, MARKDOWN);
    const modal = page.locator(MARKDOWN.dialog);
    const field = await MARKDOWN.open(page);
    await page.keyboard.type('- [ ] call the shpo');
    await expect(saveState(modal)).toHaveText('Saved');
    const typed = await textOf(fixture, MARKDOWN);
    await writeFile(path, typed.replace('First line.', 'First line.\n\nlog: started'));
    await expect(field).toContainText('log: started');
    await page.waitForTimeout(500);
    await expect(keptLine(modal)).toHaveCount(0);
    expect(await keptIn(fixture)).toEqual([]);

    await page.keyboard.press('Control+End');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.type('- [ ] ring Bob');
    await expect.poll(() => textOf(fixture, MARKDOWN)).toContain('- [ ] ring Bob');
    await expect(saveState(modal)).toHaveText('Saved');
    const mine = await textOf(fixture, MARKDOWN);
    await writeFile(path, original);
    await expect(keptMessage(modal)).toHaveText(KEPT);
    await expect(field).not.toContainText('ring Bob');
    expect(await keptIn(fixture)).toEqual([mine]);

    const view = modal.getByRole('region', { name: 'My version' });
    await keptLine(modal).getByRole('button', { name: 'Show my version' }).click();
    await expect(view).toHaveText(mine);
    await expect(field).toBeFocused();
    await keptLine(modal).getByRole('button', { name: 'Copy my text' }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(mine);

    // The editor goes on under it, and the text on show can be selected.
    await page.keyboard.press('Control+End');
    await page.keyboard.type('more');
    await expect.poll(() => textOf(fixture, MARKDOWN)).toBe(`${original}more`);
    await expect(view).toHaveText(mine);
    await view.click({ position: { x: 20, y: 18 }, clickCount: 3 });
    expect(await page.evaluate(() => String(getSelection()))).toContain('# Curlew');

    await page.keyboard.press('Escape');
    await expect(view).toHaveCount(0);
    await expect(keptMessage(modal)).toHaveText(KEPT);
    await keptLine(modal).getByRole('button', { name: 'Dismiss' }).focus();
    await page.keyboard.press('Enter');
    await expect(keptLine(modal)).toHaveCount(0);
    await expect(modal.locator('.modal-body')).toBeFocused();
    expect(await textOf(fixture, MARKDOWN)).toBe(`${original}more`);
    expect(await keptIn(fixture)).toEqual([mine]);
    expect(await copiesIn(fixture)).toEqual({});
  }),
);

test(
  'a Markdown note: an agent that tidies the text leaves the window on the note, and Read keeps watch too',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const path = pathOf(fixture, MARKDOWN);
    const original = await textOf(fixture, MARKDOWN);
    const modal = page.locator(MARKDOWN.dialog);
    const field = await MARKDOWN.open(page);
    await page.keyboard.type('ferry leavs at noon');
    await expect(saveState(modal)).toHaveText('Saved');
    const first = await textOf(fixture, MARKDOWN);
    const tidied = `${original}The ferry leaves at noon.`;
    await writeFile(path, tidied);
    await expect(field).toContainText('The ferry leaves at noon.');
    await expect(keptMessage(modal)).toHaveText(KEPT);
    await expect(modal.locator('.modal-title')).not.toContainText('your copy');

    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Bring a coat.');
    for (const mode of ['Read', 'Edit', 'Read'] as const) await modeButton(modal, mode).click();
    const second = await textOf(fixture, MARKDOWN);
    expect(second).toBe(`${tidied} Bring a coat.`);
    await writeFile(path, tidied);
    await expect(keptMessage(modal)).toHaveText(`${KEPT} This is the oldest of 2 versions.`);
    await expect(modal.locator('.md-rendered')).not.toContainText('Bring a coat.');
    expect((await keptIn(fixture)).sort()).toEqual([first, second].sort());

    const view = modal.getByRole('region', { name: 'My version' });
    for (const text of [first, second]) {
      await keptLine(modal).getByRole('button', { name: 'Show my version' }).click();
      await expect(view).toHaveText(text);
      await keptLine(modal).getByRole('button', { name: 'Dismiss' }).click();
      await expect(view).toHaveCount(0);
    }
    await expect(keptLine(modal)).toHaveCount(0);
    expect(await copiesIn(fixture)).toEqual({});
    expect(await textOf(fixture, MARKDOWN)).toBe(tidied);
  }),
);

test(
  'a Markdown note: a version that cannot be written stays in the window, which says so',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    await writeFile(keptFolder(fixture), 'a file in the place of the folder');
    const original = await textOf(fixture, MARKDOWN);
    const modal = page.locator(MARKDOWN.dialog);
    const field = await MARKDOWN.open(page);
    await page.keyboard.type('mine');
    await expect(saveState(modal)).toHaveText('Saved');
    await writeFile(pathOf(fixture, MARKDOWN), `${original}theirs`);
    await expect(field).toContainText('theirs');
    await expect(keptMessage(modal)).toHaveText(
      'A program replaced text that you typed in curlew.md. ' +
        'Your version could not be written to the disk: only this window has it.',
    );
    await keptLine(modal).getByRole('button', { name: 'Show my version' }).click();
    await expect(modal.getByRole('region', { name: 'My version' })).toHaveText(`${original}mine`);
    expect(await copiesIn(fixture)).toEqual({});
  }),
);

for (const isWritable of [true, false])
  test(
    `a Markdown note replaced while it closes: the text is ${isWritable ? 'kept aside' : 'in a copy when it cannot be kept aside'}, and it is said`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      if (!isWritable) await writeFile(keptFolder(fixture), 'a file in the place of the folder');
      const original = await textOf(fixture, MARKDOWN);
      const gate = await holdFirstCalls(app, 'saveNote', 1);
      await MARKDOWN.open(page);
      await page.keyboard.type('mine');
      await close(page.locator(MARKDOWN.dialog));
      await expect.poll(() => textOf(fixture, MARKDOWN)).toBe(`${original}mine`);
      await writeFile(pathOf(fixture, MARKDOWN), `${original}theirs`);
      await gate.releaseWithOriginal(0);
      await expect(windows(page)).toHaveCount(0);
      const copies = await copiesIn(fixture);
      if (isWritable) {
        const [name] = await readdir(keptFolder(fixture));
        await expect(page.locator('.toast')).toHaveText(
          `A program replaced text that you typed in curlew.md. Your version is in ${join(keptFolder(fixture), name)}.`,
        );
        expect(await keptIn(fixture)).toEqual([`${original}mine`]);
        expect(copies).toEqual({});
      } else {
        await expect(page.locator('.toast')).toContainText('The note changed on disk');
        expect(Object.values(copies)).toEqual([`${original}mine`]);
      }
      expect(await textOf(fixture, MARKDOWN)).toBe(`${original}theirs`);
    }),
  );

for (const [what, isEmptied] of [
  ['changed another line and back', false],
  ['emptied the file for a moment', true],
] as const)
  test(
    `a Markdown note: an older version is seen after a program ${what}`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const path = pathOf(fixture, MARKDOWN);
      const original = await textOf(fixture, MARKDOWN);
      const modal = page.locator(MARKDOWN.dialog);
      const field = await MARKDOWN.open(page);
      await page.keyboard.type('The ferry leaves at noon.');
      await expect(saveState(modal)).toHaveText('Saved');
      const mine = await textOf(fixture, MARKDOWN);
      if (isEmptied) {
        await writeFile(path, '');
        await page.waitForTimeout(1000);
        await expect(field).toContainText('The ferry leaves at noon.');
      } else {
        await writeFile(path, mine.replace('First line.', 'Another first line.'));
        await expect(field).toContainText('Another first line.');
        await writeFile(path, mine);
        await expect(field).not.toContainText('Another first line.');
      }
      await expect(keptLine(modal)).toHaveCount(0);
      expect(await keptIn(fixture)).toEqual([]);

      const older = `${original}\nChecked.\n`;
      await writeFile(path, older);
      await expect(keptMessage(modal)).toHaveText(KEPT);
      expect(await keptIn(fixture)).toEqual([mine]);
      expect(await copiesIn(fixture)).toEqual({});
      expect(await textOf(fixture, MARKDOWN)).toBe(older);
    }),
  );

test(
  'a copy that is deleted gives way to another one, and the line still tells about the note',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const modal = page.locator(MARKDOWN.dialog);
    await MARKDOWN.open(page);
    await page.keyboard.type('mine');
    await writeFile(pathOf(fixture, MARKDOWN), 'theirs\n');
    await expect(copyLine(modal)).toBeVisible();
    const [first] = Object.keys(await copiesIn(fixture));
    await rm(join(conceptionDir, 'resources', first));
    await page.keyboard.type(' too');
    await expect.poll(async () => Object.keys(await copiesIn(fixture)).length).toBe(1);
    await expect(saveState(modal)).toHaveText('Saved');
    const copies = await copiesIn(fixture);
    expect(copies[first]).toBeUndefined();
    expect(Object.values(copies)[0]).toContain('mine too');
    await expect(copyLine(modal)).toContainText('The note also changed on disk.');
  }),
);

for (const kind of [MARKDOWN, KINDS['an MDX note']])
  test(
    `${kind.file} is not saved when it is not valid UTF-8`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const path = pathOf(fixture, kind);
      const content = Buffer.concat([await readFile(path), Buffer.from([0x63, 0xe9, 0x0a])]);
      await writeFile(path, content);
      const modal = page.locator(kind.dialog);
      await kind.open(page);
      await page.keyboard.type('mine');
      await expect(failedBar(modal)).toContainText(
        'the file is not valid UTF-8, and saving it would lose characters',
      );
      expect((await readFile(path)).equals(content)).toBe(true);
    }),
  );

test(
  'a Markdown note with Windows line ends keeps them, and a link stays a link',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const path = pathOf(fixture, MARKDOWN);
    const target = join(conceptionDir, 'resources', 'real-curlew.txt');
    const windows = (await textOf(fixture, MARKDOWN)).replace(/\n/g, '\r\n');
    await writeFile(target, windows);
    await rm(path);
    await symlink('real-curlew.txt', path);
    await MARKDOWN.open(page);
    await page.keyboard.type('mine');
    await page.keyboard.press('Enter');
    await page.keyboard.type('too');
    await expect.poll(() => readFile(target, 'utf8')).toBe(`${windows}mine\r\ntoo`);
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
  }),
);

test(
  'Back from a linked note saves it first, and a link to another note too',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const folder = join(conceptionDir, 'resources');
    await writeFile(join(folder, 'plover.md'), '# Plover\n\n[to Dunlin](dunlin.md)\n');
    const modal = page.locator(MARKDOWN.dialog);
    const editor = modal.locator('.cm-content');
    const typeAtEnd = async (text: string): Promise<void> => {
      await modeButton(modal, 'Edit').click();
      await editor.press('Control+End');
      await page.keyboard.type(text);
    };
    await openCard(page, 'plover.md');
    await modal.getByRole('link', { name: 'to Dunlin' }).click();
    await expect(modal).toContainText('Dunlin text.');
    await typeAtEnd('typed in dunlin');
    await modal.getByRole('button', { name: /^Back to/ }).click();
    await expect(modal.locator('.modal-title')).toHaveText('Plover');
    expect(await readFile(join(folder, 'dunlin.md'), 'utf8')).toBe(
      '# Dunlin\n\nDunlin text.\ntyped in dunlin',
    );
    await close(modal);

    const html = page.locator(HTML.dialog);
    const original = await textOf(fixture, HTML);
    await openCard(page, 'magpie.mdx');
    const mdx = page.locator('.mdx-modal');
    await mdx.locator('.plan-answer-text').fill('typed in magpie');
    await mdx.getByRole('link', { name: 'to Snipe' }).click();
    await expect(mdx).toContainText('Snipe text.');
    expect(await readFile(join(folder, 'magpie.mdx'), 'utf8')).toContain('typed in magpie');
    await expect(html).toHaveCount(0);
    expect(await textOf(fixture, HTML)).toBe(original);
  }),
);

/** Two questions. */
const SURVEY =
  '<!doctype html>\n<meta charset="utf-8">\n<title>Survey</title>\n<h1>Survey</h1>\n' +
  ['a', 'b']
    .map(
      (name) =>
        `<fieldset class="question" name="${name}"><legend>${name}?</legend><textarea></textarea></fieldset>\n`,
    )
    .join('');
const FORM =
  '---\ntitle: Form\nkind: review\n---\n\n<QuestionForm id="f" questions={[' +
  ['a', 'b'].map((id) => `{ id: "${id}", title: "${id}?", mode: "freeform" }`).join(', ') +
  ']} />\n';

for (const [file, dialog, content, answered] of [
  [
    'survey.note.html',
    '.html-note-modal',
    SURVEY,
    (text: string, name: string, answer: string) =>
      text.replace(`${name}?</legend><textarea>`, `${name}?</legend><textarea>${answer}`),
  ],
  [
    'form.mdx',
    '.mdx-modal',
    FORM,
    (text: string, name: string, answer: string) =>
      text.replace(
        `title: "${name}?", mode: "freeform"`,
        `title: "${name}?", mode: "freeform", answer: "${answer}"`,
      ),
  ],
] as const) {
  test(
    `${file}: an answer finds its place in a file where somebody else answered another question`,
    withFixture(async (fixture) => {
      const { window: page, conceptionDir } = fixture;
      const path = join(conceptionDir, 'resources', file);
      await writeFile(path, content);
      await openCard(page, file);
      const modal = page.locator(dialog);
      const [mine, other] = [modal.locator('textarea').first(), modal.locator('textarea').last()];
      await mine.click();
      await page.keyboard.type('my txt');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await writeFile(path, answered(content, 'b', 'their answer'));
      await expect(other).toHaveValue('their answer');
      await expect(mine).toBeFocused();
      await page.keyboard.type('e');
      await expect(mine).toHaveValue('my text');
      await expect(saveState(modal)).toHaveText('Saved');
      expect(await readFile(path, 'utf8')).toBe(
        answered(answered(content, 'a', 'my text'), 'b', 'their answer'),
      );
      await expect(copyLine(modal)).toHaveCount(0);
      expect(await copiesIn(fixture)).toEqual({});

      // Undo goes back to the opening, and leaves the answer of somebody else.
      await chooseInBar(modal, 'Undo all changes');
      await page
        .getByRole('alertdialog', { name: 'Undo all changes?' })
        .getByRole('button', { name: 'Undo all changes' })
        .click();
      await expect(mine).toHaveValue('');
      await expect(saveState(modal)).toHaveText('Saved');
      await expect.poll(() => readFile(path, 'utf8')).toBe(answered(content, 'b', 'their answer'));
    }),
  );
}

test(
  'Undo all changes in the editor is itself saved',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const modal = page.locator(MARKDOWN.dialog);
    const original = await textOf(fixture, MARKDOWN);
    await MARKDOWN.open(page);
    await page.keyboard.type('typed text');
    await expect(saveState(modal)).toHaveText('Saved');
    await chooseInBar(modal, 'Undo all changes');
    await expect.poll(() => textOf(fixture, MARKDOWN)).toBe(original);
    expect(await barEntries(modal)).not.toContain('Undo all changes');
  }),
);

test(
  'a settings file opened from a pane is only read',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const path = join(conceptionDir, 'resources', 'config.json');
    await writeFile(path, '{ "a": 1 }\n');
    const modal = page.locator('.note-modal');
    await openCard(page, 'config.json');
    await expect(modal).toContainText('"a"');
    await expect(modeButton(modal, 'Edit')).toHaveCount(0);
    await expect(saveButton(modal)).toHaveCount(0);
    await page.keyboard.type('half ');
    await page.waitForTimeout(2000);
    expect(await readFile(path, 'utf8')).toBe('{ "a": 1 }\n');
    await expect(saveState(modal)).toHaveCount(0);
  }),
);

test(
  'a way of leaving asked while a note waits for Discard takes the place of the first',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir, second, switchTo } = fixture;
    await refuseNoteSaves(app);
    const modal = page.locator(MARKDOWN.dialog);
    const discard = failedBar(modal).getByRole('button', { name: 'Discard' });
    await MARKDOWN.open(page);
    await page.keyboard.type('typed text');
    await switchTo(second);
    await expect(discard).toBeVisible();
    await page.keyboard.type(' and more');
    await chooseInSearch(fixture, 'Dunlin');
    await discard.click();
    await expect(modal).toContainText('Dunlin text.');
    await expect(conception(page)).toHaveText(conceptionDir);
  }),
);
