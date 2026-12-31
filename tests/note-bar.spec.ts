import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import {
  barEntries,
  barEntry,
  barMenu,
  chooseInBar,
  modeButton,
  moreButton,
  openBarMenu,
  saveButton,
  underTheMouse,
} from './fixtures/note-bar';
import { holdFirstCalls } from './fixtures/ipc-hold';
import { repaintsSettled } from './fixtures/terminal-tabs';
import { openCard } from './fixtures/unsaved-windows';

/** The top bar that every note and file window shares: a title, the state of the text,
 *  one menu and Close. What each export writes is in the specs of the exports. */

const LINKS_TUI = resolve(__dirname, 'fixtures/path-links-tui.mjs');
const LONG_TITLE = 'A title that says a lot more than the window has room for '.repeat(4).trim();
const FIELD = (name: string) =>
  `<fieldset class="question" name="${name}"><legend>${name}?</legend><textarea></textarea></fieldset>`;
const HTML_NOTE = `<!doctype html>\n<meta charset="utf-8">\n<meta name="condash-note" content="review">\n<title>Heron</title>\n<h1>Heron</h1>${FIELD('why')}${FIELD('when')}${FIELD('who')}`;
const PAPER = [
  '%PDF-1.4',
  '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
  '2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj',
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]>>endobj',
  'trailer<</Size 4/Root 1 0 R>>',
  '%%EOF',
].join('\n');

const FILES: Record<string, string> = {
  'curlew.md': '# Curlew\n\nFirst line.\n\n[to Dunlin](dunlin.md)\n',
  'dunlin.md': '# Dunlin\n\nDunlin text.\n',
  'heron.note.html': HTML_NOTE,
  'magpie.mdx':
    '---\ntitle: Magpie\nkind: review\n---\n\n<QuestionForm id="oq" questions={[{ id: "q1", title: "Why", mode: "freeform", answer: "old" }]} />\n',
  'page.html': '<!doctype html><meta charset="utf-8"><title>Page</title><p>A web page.</p>',
  'paper.pdf': PAPER,
  'picture.svg':
    '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><rect width="90" height="90" fill="teal"/></svg>',
  'long.note.html': `<!doctype html>\n<meta charset="utf-8">\n<title>${LONG_TITLE}</title>\n<h1>Long</h1>${FIELD('q')}`,
};

const FILE_ENTRIES = ['Open in default app', 'Show in folder', 'Copy path'];
const NOTE_ENTRIES = ['Open in editor', 'Show in folder', 'Copy path'];

/** The six windows, with the words of their bar in the order they show. */
const WINDOWS: Record<
  string,
  { file: string; dialog: string; title: RegExp; buttons: string[]; entries: string[] }
> = {
  'a Markdown note': {
    file: 'curlew.md',
    dialog: '.note-modal',
    title: /curlew/i,
    buttons: ['Read', 'Edit', 'More', 'Close'],
    entries: ['Reload', 'Export as PDF…', ...NOTE_ENTRIES],
  },
  'an HTML note': {
    file: 'heron.note.html',
    dialog: '.html-note-modal',
    title: /^Heron$/,
    buttons: ['More', 'Close'],
    entries: [
      'Show source',
      'Copy answers',
      'Paste answers…',
      'Export as PDF…',
      'Export as HTML…',
      ...NOTE_ENTRIES,
    ],
  },
  'an old MDX note': {
    file: 'magpie.mdx',
    dialog: '.mdx-modal',
    title: /^Magpie$/,
    buttons: ['More', 'Close'],
    entries: ['Show source', 'Export as PDF…', ...NOTE_ENTRIES],
  },
  'a web page': {
    file: 'page.html',
    dialog: '.html-modal',
    title: /^page\.html$/,
    buttons: ['More', 'Close'],
    entries: ['Show source', ...FILE_ENTRIES],
  },
  'a PDF': {
    file: 'paper.pdf',
    dialog: '.pdf-modal',
    title: /^paper\.pdf$/,
    buttons: ['More', 'Close'],
    entries: FILE_ENTRIES,
  },
  'an image': {
    file: 'picture.svg',
    dialog: '.image-modal',
    title: /^picture\.svg$/,
    buttons: ['More', 'Close'],
    entries: FILE_ENTRIES,
  },
};

interface Opened {
  booted: BootedApp;
  page: Page;
  file: string;
  modal: Locator;
}

const withWindow =
  (name: string, run: (opened: Opened) => Promise<void>, file = WINDOWS[name].file) =>
  async (): Promise<void> => {
    const booted = await bootApp({
      prepare: async (root) => {
        await mkdir(join(root, 'resources'), { recursive: true });
        for (const [path, text] of Object.entries(FILES))
          await writeFile(join(root, 'resources', path), text);
      },
      globalConfig: {
        theme: 'light',
        layout: { projects: true, working: 'resources', terminal: false },
        welcome: { dismissed: true },
        terminal: { shell: '/bin/sh', memory: { enabled: false } },
      },
    });
    const { window: page } = booted;
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await openCard(page, file);
      const modal = page.locator(WINDOWS[name].dialog);
      await expect(modal).toBeVisible();
      await run({ booted, page, file: join(booted.conceptionDir, 'resources', file), modal });
    } finally {
      await booted.cleanup();
    }
  };

const clipboard = ({ app }: BootedApp): Promise<string> =>
  app.evaluate(({ clipboard }) => clipboard.readText());

/** What each button of the bar is called, hidden ones left out. */
const buttonNames = (modal: Locator): Promise<string[]> =>
  modal
    .locator('.modal-head button')
    .evaluateAll((buttons) =>
      buttons
        .filter((button) => button.checkVisibility())
        .map((button) => button.getAttribute('aria-label') ?? button.textContent!.trim()),
    );

/** Every Save that the reader sees in the window. The terminal has one of its own, for its text. */
const savesIn = (modal: Locator): Locator =>
  modal.locator('button:visible').filter({ hasText: /save/i });

for (const [name, { title, buttons, entries }] of Object.entries(WINDOWS)) {
  test(
    `${name}: a title, one menu and Close`,
    withWindow(name, async ({ modal, file }) => {
      await expect(modal.locator('.modal-title')).toHaveText(title);
      await expect(modal.locator('.modal-title')).toHaveAttribute('title', file);
      await expect.poll(() => buttonNames(modal)).toEqual(buttons);
      await expect(modal.locator('.modal-head')).not.toContainText(/review|resources\//);
      await expect.poll(() => barEntries(modal)).toEqual(entries);
    }),
  );

  test(
    `${name}: the keyboard opens the menu, moves in it, and leaves the window open`,
    withWindow(name, async ({ booted, page, modal, file }) => {
      const more = moreButton(modal);
      await expect.poll(() => barEntries(modal)).toEqual(entries);
      await more.focus();
      await page.keyboard.press('Enter');
      const entry = (place: number) => barEntry(modal, entries.at(place)!);
      const enabled: string[] = [];
      for (const word of entries) if (await barEntry(modal, word).isEnabled()) enabled.push(word);
      expect(entries.filter((word) => !enabled.includes(word))).toEqual(
        name === 'an HTML note' ? ['Copy answers'] : [],
      );
      await expect(entry(0)).toBeFocused();
      for (const word of enabled.slice(1)) {
        await page.keyboard.press('ArrowDown');
        await expect(barEntry(modal, word)).toBeFocused();
      }
      await page.keyboard.press('ArrowDown');
      await expect(entry(0)).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(entry(-1)).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(barMenu(modal)).toHaveCount(0);
      await expect(modal).toBeVisible();
      await expect(more).toBeFocused();

      await page.keyboard.press('Space');
      await page.keyboard.press('End');
      await expect(barEntry(modal, 'Copy path')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(modal.getByRole('status').getByText('Path copied')).toBeVisible();
      expect(await clipboard(booted)).toBe(file);
      await expect(barMenu(modal)).toHaveCount(0);
      await expect(more).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
    }),
  );

  test(
    `${name}: the menu opens the file elsewhere, and its folder`,
    withWindow(name, async ({ booted, modal, file }) => {
      await booted.app.evaluate(({ shell }) => {
        const asked: string[] = [];
        (globalThis as { asked?: string[] }).asked = asked;
        shell.openPath = async (path) => {
          asked.push(`open ${path}`);
          return '';
        };
        shell.showItemInFolder = (path) => void asked.push(`show ${path}`);
      });
      const asked = () => booted.app.evaluate(() => (globalThis as { asked?: string[] }).asked);
      await chooseInBar(modal, entries.at(-3)!);
      await expect.poll(asked).toEqual([`open ${file}`]);
      await chooseInBar(modal, 'Show in folder');
      await expect.poll(asked).toEqual([`open ${file}`, `show ${file}`]);
      await expect(modal).toBeVisible();
    }),
  );
}

for (const [name, source] of [
  ['an HTML note', '.html-note-source'],
  ['an old MDX note', '.mdx-source'],
  ['a web page', '.html-source'],
]) {
  test(
    `${name}: Show source, then Hide source in its place`,
    withWindow(name, async ({ modal }) => {
      await chooseInBar(modal, 'Show source');
      await expect(modal.locator(source)).toContainText(name === 'an old MDX note' ? '---' : '<');
      const words = await barEntries(modal);
      expect(words[0]).toBe('Hide source');
      expect(words).not.toContain('Show source');
      expect(words.filter((word) => word.startsWith('Export'))).toEqual([]);
      await chooseInBar(modal, 'Hide source');
      await expect(modal.locator(source)).toHaveCount(0);
      expect((await barEntries(modal))[0]).toBe('Show source');
    }),
  );
}

test(
  'a click beside the menu closes it, and the window stays',
  withWindow('a web page', async ({ page, modal }) => {
    await expect(modal.locator('.html-webview')).toBeVisible();
    await openBarMenu(modal);
    await modal.locator('.modal-title').click();
    await expect(barMenu(modal)).toHaveCount(0);
    // The page of a preview keeps its clicks to itself.
    await openBarMenu(modal);
    const web = modal.locator('.html-webview');
    const { x, y } = (await web.boundingBox())!;
    await underTheMouse(web.locator('..'), () => page.mouse.move(x + 60, y + 60));
    await page.mouse.click(x + 60, y + 60);
    await expect(barMenu(modal)).toHaveCount(0);
    await expect(modal).toBeVisible();
  }),
);

/** What Undo all changes asks in a visual note. */
const undoQuestion = (page: Page): Locator =>
  page.getByRole('alertdialog', { name: 'Undo all changes?' });

/** Choose the entry, and confirm it where it asks. */
async function undoAll(name: string, { page, modal }: Opened): Promise<void> {
  await chooseInBar(modal, 'Undo all changes');
  // In the editor, Ctrl+Z takes it back.
  if (name === 'a Markdown note') return expect(page.getByRole('alertdialog')).toHaveCount(0);
  await undoQuestion(page).getByRole('button', { name: 'Undo all changes' }).click();
  await expect(undoQuestion(page)).toHaveCount(0);
}

/** Change the text of a window. */
const CHANGES: Record<
  string,
  { change: (opened: Opened) => Promise<Locator>; before: string; after: string; saved: RegExp }
> = {
  'a Markdown note': {
    change: async ({ page, modal }) => {
      await modeButton(modal, 'Edit').click();
      const editor = modal.locator('.cm-content');
      await expect(editor).toContainText('First line.');
      await editor.click();
      await page.keyboard.press('Control+End');
      await page.keyboard.type('typed text');
      return editor;
    },
    before: '',
    after: 'typed text',
    saved: /typed text/,
  },
  'an HTML note': {
    change: async ({ modal }) => {
      const field = modal.locator('textarea').first();
      await field.fill('typed text');
      return field;
    },
    before: '',
    after: 'typed text',
    saved: /<textarea>typed text<\/textarea>/,
  },
  'an old MDX note': {
    change: async ({ modal }) => {
      const field = modal.locator('.plan-answer-text');
      await field.fill('typed text');
      return field;
    },
    before: 'old',
    after: 'typed text',
    saved: /answer: "typed text"/,
  },
};

for (const [name, { change, before, after, saved }] of Object.entries(CHANGES)) {
  const expectText = async (field: Locator, text: string): Promise<void> => {
    if (name !== 'a Markdown note') await expect(field).toHaveValue(text);
    else if (text) await expect(field).toContainText(text);
    else await expect(field).not.toContainText(after);
  };

  test(
    `${name}: Save is there only while something is unsaved, and says when it is done`,
    withWindow(name, async (opened) => {
      const { modal, file } = opened;
      await expect(moreButton(modal)).toBeVisible();
      await expect(savesIn(modal)).toHaveCount(0);
      const field = await change(opened);
      await expect(savesIn(modal)).toHaveText(['Save']);
      await saveButton(modal).click();
      await expect(modal.getByRole('status').getByText('Saved', { exact: true })).toBeVisible();
      await expect(savesIn(modal)).toHaveCount(0);
      expect(await readFile(file, 'utf8')).toMatch(saved);
      await expectText(field, after);
      await expect(modal).toBeVisible();
    }),
  );

  test(
    `${name}: Undo all changes brings back the text of the opening, before a save and after`,
    withWindow(name, async (opened) => {
      const { modal, file } = opened;
      const original = await readFile(file, 'utf8');
      expect(await barEntries(modal)).not.toContain('Undo all changes');
      const field = await change(opened);
      const words = await barEntries(modal);
      expect(words[words.indexOf('Undo all changes') + 1]).toMatch(/^(Export|Open)/);

      await undoAll(name, opened);
      await expectText(field, before);
      await expect(saveButton(modal)).toHaveCount(0);
      expect(await barEntries(modal)).not.toContain('Undo all changes');
      expect(await readFile(file, 'utf8')).toBe(original);

      if (name === 'a Markdown note') {
        await field.press('Control+End');
        await field.pressSequentially('typed text');
      } else await field.fill('typed text');
      await saveButton(modal).click();
      await expect(saveButton(modal)).toHaveCount(0);
      await undoAll(name, opened);
      await expectText(field, before);
      // The file holds the other text: this one is not saved yet.
      await saveButton(modal).click();
      await expect(saveButton(modal)).toHaveCount(0);
      expect(await readFile(file, 'utf8')).toBe(original);
      expect(await barEntries(modal)).not.toContain('Undo all changes');
    }),
  );
}

for (const [name, { change }] of Object.entries(CHANGES)) {
  test(
    `${name}: a click on Save leaves the caret where the user types`,
    withWindow(name, async (opened) => {
      const { page, modal, file } = opened;
      const field = await change(opened);
      await field.press('Home');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Shift+ArrowRight');
      await saveButton(modal).click();
      await expect(modal.locator('.modal-saved')).toHaveText('Saved');
      await expect(field).toBeFocused();
      // In place of the letter that was selected.
      await page.keyboard.type('i');
      await page.keyboard.press('Control+s');
      await expect.poll(() => readFile(file, 'utf8')).toContain('tiped text');
    }),
  );

  test(
    `${name}: "Saved" does not show over what was typed since`,
    withWindow(name, async (opened) => {
      const { booted, modal } = opened;
      const gate = await holdFirstCalls(booted.app, 'writeNote', 1);
      const field = await change(opened);
      await saveButton(modal).click();
      await expect.poll(gate.count).toBe(1);
      await field.press('End');
      await field.pressSequentially(' and more');
      await gate.releaseWithOriginal(0);
      await expect(saveButton(modal)).toBeEnabled();
      // Read once: it would go by itself after a moment.
      expect(await modal.locator('.modal-saved').count()).toBe(0);
      await chooseInBar(modal, 'Copy path');
      await expect(modal.locator('.modal-saved')).toHaveText('Path copied');
      await saveButton(modal).click();
      await expect(modal.getByRole('status').getByText('Saved', { exact: true })).toBeVisible();
    }),
  );
}

for (const [name, text] of [
  ['an HTML note', '.html-note-frame'],
  ['an old MDX note', '.mdx-body'],
]) {
  test(
    `${name}: a click on Save from no field gives the focus to the text`,
    withWindow(name, async (opened) => {
      const { modal } = opened;
      await CHANGES[name].change(opened);
      await moreButton(modal).focus();
      await saveButton(modal).click();
      await expect(modal.locator('.modal-saved')).toHaveText('Saved');
      await expect(modal.locator(text)).toBeFocused();
    }),
  );
}

for (const isTypedSince of [false, true]) {
  test(
    `a Markdown note: the question of a quit asked during a save ${isTypedSince ? 'stays for what was typed since' : 'goes with the save'}`,
    withWindow('a Markdown note', async (opened) => {
      const { booted, page, modal, file } = opened;
      const gate = await holdFirstCalls(booted.app, 'writeNote', 1);
      const editor = await CHANGES['a Markdown note'].change(opened);
      await saveButton(modal).click();
      await expect.poll(gate.count).toBe(1);
      if (isTypedSince) await editor.pressSequentially(' and more');
      await booted.app.evaluate(({ app }) => void setTimeout(() => app.quit()));
      const question = page.getByRole('alertdialog', { name: 'Close with unsaved changes?' });
      await expect(question).toBeVisible();

      await gate.releaseWithOriginal(0);
      if (isTypedSince) {
        await expect(saveButton(modal)).toBeEnabled();
        await expect(question).toBeVisible();
        await question.getByRole('button', { name: 'Cancel' }).click();
      }
      await expect(question).toHaveCount(0);
      await expect(editor).toBeFocused();
      await expect(saveButton(modal)).toHaveCount(isTypedSince ? 1 : 0);
      expect(await readFile(file, 'utf8')).toMatch(/typed text$/);
    }),
  );
}

for (const name of ['an HTML note', 'an old MDX note']) {
  const { change, before, after, saved } = CHANGES[name];

  for (const refusal of ['Escape', 'Cancel', 'Close'] as const) {
    test(
      `${name}: Undo all changes asks first, and ${refusal} keeps everything`,
      withWindow(name, async (opened) => {
        const { page, modal, file } = opened;
        const original = await readFile(file, 'utf8');
        const field = await change(opened);
        await moreButton(modal).focus();
        await page.keyboard.press('Enter');
        // The first entry takes the focus a frame later, and would take the next Enter too.
        await expect(barEntry(modal, 'Show source')).toBeFocused();
        await barEntry(modal, 'Undo all changes').press('Enter');
        const question = undoQuestion(page);
        await expect(question).toContainText(
          'The answers typed since you opened this note will be lost.',
        );
        // The safe button, for an Enter pressed without reading.
        await expect(question.getByRole('button', { name: 'Close' })).toBeFocused();
        await expect(field).toHaveValue(after);

        if (refusal === 'Escape') await page.keyboard.press('Escape');
        else await question.getByRole('button', { name: refusal }).click();
        await expect(question).toHaveCount(0);
        await expect(modal).toBeVisible();
        await expect(modal.getByRole('alertdialog')).toHaveCount(0);
        await expect(moreButton(modal)).toBeFocused();
        await expect(field).toHaveValue(after);
        await expect(saveButton(modal)).toBeVisible();
        expect(await readFile(file, 'utf8')).toBe(original);
      }),
    );
  }

  test(
    `${name}: once confirmed, Undo all changes leaves the focus in the window`,
    withWindow(name, async (opened) => {
      const { page, modal } = opened;
      const field = await change(opened);
      await undoAll(name, opened);
      await expect(field).toHaveValue(before);
      await expect(moreButton(modal)).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
    }),
  );

  test(
    `${name}: a save that ends under the question changes nothing to what is put back`,
    withWindow(name, async (opened) => {
      const { booted, page, modal, file } = opened;
      const original = await readFile(file, 'utf8');
      const gate = await holdFirstCalls(booted.app, 'writeNote', 1);
      const field = await change(opened);
      await saveButton(modal).click();
      await expect.poll(gate.count).toBe(1);
      await chooseInBar(modal, 'Undo all changes');
      await expect(undoQuestion(page)).toBeVisible();
      await gate.releaseWithOriginal(0);
      await expect(saveButton(modal)).toHaveCount(0);
      expect(await readFile(file, 'utf8')).toMatch(saved);

      await undoQuestion(page).getByRole('button', { name: 'Undo all changes' }).click();
      await expect(field).toHaveValue(before);
      await saveButton(modal).click();
      await expect(saveButton(modal)).toHaveCount(0);
      expect(await readFile(file, 'utf8')).toBe(original);
    }),
  );

  test(
    `${name}: Undo all changes over a file that changed under the question shows that file`,
    withWindow(name, async (opened) => {
      const { page, modal, file } = opened;
      const original = await readFile(file, 'utf8');
      const field = await change(opened);
      await chooseInBar(modal, 'Undo all changes');
      await expect(undoQuestion(page)).toBeVisible();
      await writeFile(file, original.replace(/Heron|Magpie/g, 'Wren'));
      await expect(modal.getByText('Changed on disk', { exact: true })).toBeVisible();
      await expect(field).toHaveValue(after);
      await undoQuestion(page).getByRole('button', { name: 'Undo all changes' }).click();
      await expect(modal.locator('.modal-title')).toHaveText('Wren');
      await expect(field).toHaveValue(before);
      await expect(saveButton(modal)).toHaveCount(0);
      expect(await barEntries(modal)).not.toContain('Undo all changes');
    }),
  );

  test(
    `${name}: an answer that somebody else changed takes the question away`,
    withWindow(name, async (opened) => {
      const { page, modal, file } = opened;
      const field = await change(opened);
      await saveButton(modal).click();
      await expect(saveButton(modal)).toHaveCount(0);
      await chooseInBar(modal, 'Undo all changes');
      await expect(undoQuestion(page)).toBeVisible();
      await writeFile(file, (await readFile(file, 'utf8')).replace(after, 'their text'));
      await expect(field).toHaveValue('their text');
      await expect(undoQuestion(page)).toHaveCount(0);
      expect(await barEntries(modal)).not.toContain('Undo all changes');
      // It does not come back by itself.
      await field.fill('typed again');
      await expect(saveButton(modal)).toBeVisible();
      await expect(undoQuestion(page)).toHaveCount(0);
      await undoAll(name, opened);
      await expect(field).toHaveValue('their text');
    }),
  );
}

test(
  'Undo all changes in the editor can itself be undone',
  withWindow('a Markdown note', async (opened) => {
    const { page, modal } = opened;
    const editor = await CHANGES['a Markdown note'].change(opened);
    await chooseInBar(modal, 'Undo all changes');
    await expect(editor).not.toContainText('typed text');
    await editor.focus();
    await page.keyboard.press('Control+z');
    await expect(editor).toContainText('typed text');
    await expect(saveButton(modal)).toBeVisible();
  }),
);

test(
  'Copy answers takes the saved ones and the others, and Paste answers reads them back',
  withWindow('an HTML note', async ({ booted, page, modal, file }) => {
    const answerTo = (name: string) => modal.locator(`fieldset[name="${name}"] textarea`);
    await answerTo('why').fill('It is saved');
    await saveButton(modal).click();
    await expect(saveButton(modal)).toHaveCount(0);
    await answerTo('when').fill('Not saved yet');
    await chooseInBar(modal, 'Copy answers');
    await expect(modal.getByRole('status').getByText('Answers copied')).toBeVisible();
    const copied = await clipboard(booted);
    expect(copied).toContain('It is saved');
    expect(copied).toContain('Not saved yet');
    expect(copied).not.toContain('who');
    // Nothing is written, and the answer is still unsaved.
    await expect(saveButton(modal)).toBeVisible();
    expect(await readFile(file, 'utf8')).not.toContain('Not saved yet');

    await answerTo('when').fill('');
    await chooseInBar(modal, 'Paste answers…');
    const dialog = page.getByRole('dialog', { name: 'Paste answers' });
    await dialog.locator('textarea').fill(copied);
    await dialog.getByRole('button', { name: 'Check answers' }).click();
    await dialog.getByRole('button', { name: 'Save to the note' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(answerTo('when')).toHaveValue('Not saved yet');
    expect(await readFile(file, 'utf8')).toContain('<textarea>Not saved yet</textarea>');
  }),
);

test(
  'a long title gives its room to the rest, in a narrow window with everything to say',
  withWindow(
    'an HTML note',
    async ({ page, modal, file }) => {
      await page.setViewportSize({ width: 520, height: 700 });
      const title = modal.locator('.modal-title');
      await expect(title).toHaveText(LONG_TITLE);
      await expect(title).toHaveAttribute('title', file);
      await modal.locator('textarea').fill('typed');
      await writeFile(file, FILES['long.note.html'].replace('<h1>Long', '<h1>Longer'));
      const notice = modal.locator('.modal-head').getByText('Changed on disk', { exact: true });
      await expect(notice).toBeVisible();
      await expect.poll(() => buttonNames(modal)).toEqual(['Reload', 'Save', 'More', 'Close']);

      const head = (await modal.locator('.modal-head').boundingBox())!;
      const parts = [notice, ...(await modal.locator('.modal-head button').all())];
      for (const part of parts) {
        const box = (await part.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(head.x);
        expect(box.x + box.width).toBeLessThanOrEqual(head.x + head.width);
        expect(box.y + box.height).toBeLessThanOrEqual(head.y + head.height);
        expect(box.height).toBeLessThanOrEqual(34);
      }
      expect((await title.boundingBox())!.width).toBeGreaterThan(20);

      const menu = (await (await openBarMenu(modal)).boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(520);
    },
    'long.note.html',
  ),
);

/** Every part of the bar that shows is inside the head and the window, over no other one. */
async function expectNoOverlap(modal: Locator, width: number): Promise<void> {
  const parts = modal.locator('.modal-head :is(button, .modal-title, [role="status"]):visible');
  const [head, ...boxes] = await Promise.all(
    [modal.locator('.modal-head'), ...(await parts.all())].map(async (part) => {
      const { x, y, width, height } = (await part.boundingBox())!;
      return {
        name: ((await part.getAttribute('aria-label')) ?? (await part.textContent())!).trim(),
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
      };
    }),
  );
  expect(head.left).toBeGreaterThanOrEqual(0);
  expect(head.right).toBeLessThanOrEqual(width);
  for (const [index, box] of boxes.entries()) {
    const isInside =
      box.left >= head.left &&
      box.right <= head.right &&
      box.top >= head.top &&
      box.bottom <= head.bottom;
    expect(isInside, `${box.name} is inside the head at ${width} px`).toBe(true);
    for (const other of boxes.slice(index + 1)) {
      const isApart =
        box.right <= other.left ||
        other.right <= box.left ||
        box.bottom <= other.top ||
        other.bottom <= box.top;
      expect(isApart, `${box.name} is beside ${other.name} at ${width} px`).toBe(true);
    }
  }
}

for (const name of ['a Markdown note', 'an HTML note']) {
  test(
    `${name}: in a narrow window, all that the bar can say leaves each button free`,
    withWindow(name, async (opened) => {
      const { page, modal, file } = opened;
      const isMarkdown = name === 'a Markdown note';
      if (isMarkdown) {
        await modal.getByRole('link', { name: 'to Dunlin' }).click();
        await modeButton(modal, 'Edit').click();
        const editor = modal.locator('.cm-content');
        await expect(editor).toContainText('Dunlin text.');
        await editor.press('Control+End');
        await editor.pressSequentially('typed text');
        await writeFile(join(file, '..', 'dunlin.md'), '# Dunlin\n\nTheir text.\n');
      } else {
        await CHANGES[name].change(opened);
        await writeFile(file, HTML_NOTE.replace('<h1>Heron', '<h1>Wren'));
      }
      const notice = modal.locator('.modal-head').getByText('Changed on disk', { exact: true });
      await expect(notice).toBeVisible();
      const names = ['Reload', 'Save', ...(isMarkdown ? ['Read', 'Edit'] : []), 'More', 'Close'];
      await expect
        .poll(() => buttonNames(modal))
        .toEqual([...(isMarkdown ? [expect.stringMatching(/^Back to /)] : []), ...names]);

      for (const width of [640, 560, 480]) {
        await page.setViewportSize({ width, height: 700 });
        await expectNoOverlap(modal, width);
        const { shown, whole } = await modal
          .locator('.modal-title')
          .evaluate((title) => ({ shown: title.clientWidth, whole: title.scrollWidth }));
        expect(shown, `the title at ${width} px`).toBeGreaterThanOrEqual(Math.min(whole, 60));
        // A trial does all of a click but the press: nothing may cover the button.
        for (const button of [
          saveButton(modal),
          moreButton(modal),
          modal.getByRole('button', { name: 'Close', exact: true }),
        ])
          await button.click({ trial: true });
      }
    }),
  );
}

test(
  'a note opened from another one has Back before its title, and Back returns',
  withWindow('a Markdown note', async ({ modal }) => {
    const first = (await modal.locator('.modal-title').textContent())!;
    await modal.getByRole('link', { name: 'to Dunlin' }).click();
    await expect(modal.locator('.md-rendered')).toContainText('Dunlin text.');
    // Opened from a link, it has no title of its own: its file name stands in for it.
    await expect(modal.locator('.modal-title')).toHaveText('dunlin.md');
    const back = modal.getByRole('button', { name: `Back to ${first}`, exact: true });
    await expect(back).toHaveText(/Back$/);
    expect(await buttonNames(modal)).toEqual([
      `Back to ${first}`,
      ...WINDOWS['a Markdown note'].buttons,
    ]);
    await back.click();
    await expect(modal.locator('.md-rendered')).toContainText('First line.');
    await expect.poll(() => buttonNames(modal)).toEqual(WINDOWS['a Markdown note'].buttons);
  }),
);

/** Open the note by a real click on a link that a program printed in a terminal. */
async function openFromTerminal(booted: BootedApp, file: string): Promise<void> {
  const { window: page, conceptionDir } = booted;
  await page.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  const link = `\x1b]8;;file://${file}\x1b\\The heron note\x1b]8;;\x1b\\`;
  const { id } = await page.evaluate(
    ({ cwd, script, lines }) =>
      window.condash.termSpawn({
        side: 'my',
        cwd,
        command: `export PATH_LINES='${lines}'; exec node '${script}'`,
      }),
    { cwd: conceptionDir, script: LINKS_TUI, lines: JSON.stringify([link]) },
  );
  const screen = page.locator(`#terminal-${id} .xterm-screen`);
  const place = () =>
    page.evaluate((id) => {
      const term = window.__condashXterms?.get(id);
      const box = term?.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!term || !box) return null;
      for (let row = 0; row < term.rows; row++) {
        const line = term.buffer.active.getLine(term.buffer.active.viewportY + row);
        if (line?.translateToString().startsWith('The heron note'))
          return {
            x: box.left + (4.5 / term.cols) * box.width,
            y: box.top + ((row + 0.5) / term.rows) * box.height,
          };
      }
      return null;
    }, id);
  await expect.poll(place, { timeout: 20_000 }).not.toBeNull();
  await repaintsSettled(page);
  const { x, y } = (await place())!;
  await page.mouse.move(x, y);
  await expect(screen).toHaveClass(/xterm-cursor-pointer/);
  await page.mouse.down();
  await page.mouse.up();
}

for (const choice of ['Save', 'Discard', 'Keep editing'] as const) {
  test(`a note opened from a terminal, changed and closed: one Save on screen, and ${choice}`, async () => {
    const booted = await bootApp({
      prepare: async (root) => {
        await mkdir(join(root, 'resources'), { recursive: true });
        await writeFile(join(root, 'resources', 'heron.note.html'), HTML_NOTE);
      },
      globalConfig: {
        layout: { terminal: true },
        terminal: { shell: '/bin/bash', memory: { enabled: false } },
      },
    });
    const { window: page, conceptionDir } = booted;
    try {
      const file = join(conceptionDir, 'resources', 'heron.note.html');
      const modal = page.locator('.html-note-modal');
      const answer = modal.locator('textarea').first();
      const question = modal.getByRole('alertdialog', { name: 'Unsaved answers' });
      await openFromTerminal(booted, file);
      await answer.click();
      await page.keyboard.type('Because');
      await page.keyboard.press('Escape');

      await expect(question).toBeVisible();
      await expect(question).toHaveText(/^1 answer is not saved\.\s*Discard\s*Keep editing$/);
      await expect(savesIn(modal)).toHaveText(['Save']);
      if (choice === 'Save') await saveButton(modal).click();
      else await question.getByRole('button', { name: choice, exact: true }).click();

      if (choice === 'Discard') {
        await expect(modal).toHaveCount(0);
        expect(await readFile(file, 'utf8')).toBe(HTML_NOTE);
        return;
      }
      // Save keeps the note open, as it does without the question.
      await expect(question).toHaveCount(0);
      await expect(answer).toHaveValue('Because');
      expect(await readFile(file, 'utf8')).toBe(
        choice === 'Save'
          ? HTML_NOTE.replace('<textarea></textarea>', '<textarea>Because</textarea>')
          : HTML_NOTE,
      );
      await page.keyboard.press('Escape');
      if (choice === 'Save') await expect(modal).toHaveCount(0);
      else await expect(question).toBeVisible();
    } finally {
      await booted.cleanup();
    }
  });
}

test(
  'leaving the editor of a Markdown note asks beside the one Save, which stays in the editor',
  withWindow('a Markdown note', async (opened) => {
    const { modal, file } = opened;
    const editor = await CHANGES['a Markdown note'].change(opened);
    await modeButton(modal, 'Read').click();
    const question = modal.getByRole('alertdialog', { name: 'Unsaved changes' });
    await expect(question).toHaveText(/^Your changes are not saved\.\s*Discard\s*Keep editing$/);
    await expect(savesIn(modal)).toHaveText(['Save']);
    await saveButton(modal).click();
    await expect(question).toHaveCount(0);
    await expect(editor).toContainText('typed text');
    expect(await readFile(file, 'utf8')).toContain('typed text');
    await modeButton(modal, 'Read').click();
    await expect(editor).toHaveCount(0);
    await expect(modal.locator('.md-rendered')).toContainText('typed text');
  }),
);

test(
  'Discard while a save is running shows what the save wrote, and leaves nothing to save',
  withWindow('a Markdown note', async (opened) => {
    const { booted, page, modal, file } = opened;
    const original = await readFile(file, 'utf8');
    const gate = await holdFirstCalls(booted.app, 'writeNote', 1);
    const editor = await CHANGES['a Markdown note'].change(opened);
    await modeButton(modal, 'Read').click();
    const question = modal.getByRole('alertdialog', { name: 'Unsaved changes' });
    await expect(question).toBeVisible();
    await saveButton(modal).click();
    await expect.poll(gate.count).toBe(1);
    await question.getByRole('button', { name: 'Discard' }).click();
    await expect(editor).toHaveCount(0);
    await expect(modal.locator('.md-rendered')).toContainText('First line.');
    await expect(saveButton(modal)).toHaveCount(0);

    await gate.releaseWithOriginal(0);
    await expect(modal.locator('.md-rendered')).toContainText('typed text');
    await expect(saveButton(modal)).toHaveCount(0);
    await modal.locator('.modal-body').focus();
    await page.keyboard.press('Control+s');
    expect(await gate.count()).toBe(1);
    expect(await readFile(file, 'utf8')).toBe(`${original}typed text`);

    await modeButton(modal, 'Edit').click();
    await expect(editor).toContainText('typed text');
    await expect(saveButton(modal)).toHaveCount(0);
    await editor.press('Control+End');
    await editor.pressSequentially(' and more');
    await saveButton(modal).click();
    await expect(saveButton(modal)).toHaveCount(0);
    expect(await readFile(file, 'utf8')).toBe(`${original}typed text and more`);
  }),
);

test(
  'Undo all changes in the editor while a save is running leaves the earlier text to save',
  withWindow('a Markdown note', async (opened) => {
    const { booted, modal, file } = opened;
    const original = await readFile(file, 'utf8');
    const gate = await holdFirstCalls(booted.app, 'writeNote', 1);
    const editor = await CHANGES['a Markdown note'].change(opened);
    await saveButton(modal).click();
    await expect.poll(gate.count).toBe(1);
    await chooseInBar(modal, 'Undo all changes');
    await expect(editor).not.toContainText('typed text');

    await gate.releaseWithOriginal(0);
    await expect(saveButton(modal)).toBeEnabled();
    expect(await readFile(file, 'utf8')).toBe(`${original}typed text`);
    await expect(editor).not.toContainText('typed text');
    await saveButton(modal).click();
    await expect(saveButton(modal)).toHaveCount(0);
    expect(await readFile(file, 'utf8')).toBe(original);
  }),
);

/** From now on, the page is not told what changes on disk. */
const silenceWatcher = ({ app }: BootedApp): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0];
    const send = webContents.send.bind(webContents);
    webContents.send = (channel, ...payload) => {
      if (channel !== 'tree-events') send(channel, ...payload);
    };
  });

test(
  'a note opened again in Edit shows what the file holds now, with nothing to save',
  withWindow('a Markdown note', async ({ booted, page, modal, file }) => {
    const openAgain = async (): Promise<void> => {
      await sendMenu(booted.app, 'search');
      await page.locator('.search-modal-input').fill('Curlew');
      await page.locator('.search-row', { hasText: 'Curlew' }).first().click();
      await expect(page.locator('.search-modal')).toHaveCount(0);
    };
    const editor = modal.locator('.cm-content');
    await modeButton(modal, 'Edit').click();
    await expect(editor).toContainText('First line.');

    await silenceWatcher(booted);
    for (const line of ['Their line.', 'Their second line.']) {
      const theirs = `# Curlew\n\n${line}\n`;
      await writeFile(file, theirs);
      await openAgain();
      await expect(editor).toHaveCount(1);
      await expect(editor).toContainText(line);
      await expect(modeButton(modal, 'Edit')).toHaveAttribute('aria-pressed', 'true');
      await expect(saveButton(modal)).toHaveCount(0);
      expect(await barEntries(modal)).not.toContain('Undo all changes');
      expect(await readFile(file, 'utf8')).toBe(theirs);
    }

    // The file did not change this time.
    await openAgain();
    await expect(editor).toContainText('Their second line.');
    await editor.press('Control+End');
    await editor.pressSequentially('typed text');
    await openAgain();
    await expect(editor).toContainText('typed text');
    await saveButton(modal).click();
    await expect(saveButton(modal)).toHaveCount(0);
    expect(await readFile(file, 'utf8')).toBe('# Curlew\n\nTheir second line.\ntyped text');
  }),
);
