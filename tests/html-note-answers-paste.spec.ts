import { test, expect, type Locator } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { formatAnswerText } from '../src/shared/html-note/answer-text';
import type { NoteAnswer } from '../src/shared/html-note/questions';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { barEntries, chooseInBar, saveButton } from './fixtures/note-bar';

/** Answers that come back from an exported note, pasted into the viewer of the note. */

const SHOTS = resolve(__dirname, 'screenshots-out', 'html-note-answers-paste');
const FILE = 'plan.note.html';
const TITLE = 'Where a note renders';

const PARTS = `<fieldset class="question" name="parts">
  <legend>Which parts?</legend>
  <label><input type="checkbox" value="viewer" checked> The viewer</label>
  <label><input type="checkbox" value="export"> The export</label>
</fieldset>`;
const textQuestion = (name: string, legend: string) =>
  `<fieldset class="question" name="${name}"><legend>${legend}</legend><textarea></textarea></fieldset>`;
const noteWith = (content: string, title = TITLE) =>
  `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n<h1>${title}</h1>\n${content}\n`;
const NOTE = noteWith([PARTS, textQuestion('why', 'Why?'), textQuestion('who', 'Who?')].join('\n'));

const QUESTIONS = [
  {
    name: 'parts',
    legend: 'Which parts?',
    options: [
      { value: 'viewer', label: 'The viewer' },
      { value: 'export', label: 'The export' },
    ],
  },
  { name: 'why', legend: 'Why?', options: [] },
];
const sent = (answers: Record<string, NoteAnswer>, file = FILE, title = TITLE) =>
  formatAnswerText({ file, title, answers }, QUESTIONS);

interface OpenNote {
  booted: BootedApp;
  modal: Locator;
  dialog: Locator;
  file: string;
  answerTo: (name: string) => Locator;
  /** Open the dialog, paste a text and check it. */
  check: (text: string) => Promise<void>;
}

async function openNote(): Promise<OpenNote> {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      await mkdir(join(conceptionDir, 'resources'), { recursive: true });
      await writeFile(join(conceptionDir, 'resources', FILE), NOTE);
      await writeFile(join(conceptionDir, 'resources', 'plain.note.html'), noteWith('', 'Plain'));
    },
  });
  const { app, window, conceptionDir } = booted;
  await window.setViewportSize({ width: 1280, height: 900 });
  await window.emulateMedia({ colorScheme: 'light' });
  await sendMenu(app, 'show-resources');
  await mkdir(SHOTS, { recursive: true });
  await window
    .locator('.resources-card', { hasText: FILE })
    .locator('.resources-card-body')
    .click();
  const modal = window.locator('.html-note-modal');
  await expect(modal.locator('.html-note')).toBeVisible();
  const dialog = window.getByRole('dialog', { name: 'Paste answers' });
  return {
    booted,
    modal,
    dialog,
    file: join(conceptionDir, 'resources', FILE),
    answerTo: (name) => modal.locator(`fieldset[name="${name}"] textarea`),
    check: async (text) => {
      if ((await dialog.count()) === 0) {
        await chooseInBar(modal, 'Paste answers…');
      }
      await dialog.locator('textarea').fill(text);
      await dialog.getByRole('button', { name: 'Check answers' }).click();
    },
  };
}

test('pasted answers are listed, then saved without the other unsaved answers', async () => {
  const { booted, modal, dialog, file, answerTo, check } = await openNote();
  const { window } = booted;
  try {
    await answerTo('why').fill('My own reason');
    await answerTo('who').fill('Still typing');
    const answers = { parts: ['viewer', 'export'], why: 'It is <close>\nand fast' };
    // As an email client quotes it, below other text.
    await chooseInBar(modal, 'Paste answers…');
    await expect(dialog.locator('textarea')).toBeFocused();
    await dialog.screenshot({ path: join(SHOTS, 'paste-light.png') });
    await check(`Hello!\n\n${sent(answers).replace(/^/gm, '> ')}\nBye`);

    const rows = dialog.locator('li');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Which parts?');
    await expect(rows.nth(0).locator('dd')).toHaveText(['The viewer', 'The viewer\nThe export']);
    await expect(rows.nth(1).locator('dd')).toHaveText([
      'No answer',
      'It is <close>\nand fast',
      'My own reason',
    ]);
    await expect(rows.nth(1)).toContainText('Replaces your unsaved answer');
    await dialog.screenshot({ path: join(SHOTS, 'review-light.png') });
    await window.emulateMedia({ colorScheme: 'dark' });
    await dialog.screenshot({ path: join(SHOTS, 'review-dark.png') });

    // Cancel, then Escape: nothing has changed, and the note stays open.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await check(sent(answers));
    await expect(rows).toHaveCount(2);
    await window.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(modal).toBeVisible();
    await expect(modal.locator('.modal-confirm')).toHaveCount(0);
    await expect(answerTo('why')).toHaveValue('My own reason');
    await expect(modal.locator('input[value="export"]')).not.toBeChecked();
    expect(await readFile(file, 'utf8')).toBe(NOTE);

    await check(sent(answers));
    await dialog.getByRole('button', { name: 'Save to the note' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(modal.locator('.modal-saved')).toHaveText('Pasted answers saved');
    const pasted = NOTE.replace('<input type="checkbox" value="export">', (input) =>
      input.replace('<input', '<input checked'),
    ).replace('<textarea></textarea>', '<textarea>It is &lt;close>\nand fast</textarea>');
    expect(await readFile(file, 'utf8')).toBe(pasted);
    await expect(modal.locator('input[value="export"]')).toBeChecked();
    await expect(answerTo('why')).toHaveValue('It is <close>\nand fast');

    // The answer to the other question is still there, still unsaved.
    await expect(answerTo('who')).toHaveValue('Still typing');
    await window.keyboard.press('Escape');
    await expect(modal.locator('.modal-confirm')).toContainText('1 answer is not saved');
    await modal.locator('.modal-confirm').getByRole('button', { name: 'Keep editing' }).click();

    // The same text again has nothing to save.
    await check(sent(answers));
    await expect(dialog).toContainText('already holds these answers');
    await expect(dialog.getByRole('button', { name: 'Save to the note' })).toBeDisabled();
  } finally {
    await booted.cleanup();
  }
});

test('answers that do not match the note are refused, and nothing is written', async () => {
  const { booted, modal, dialog, file, check } = await openNote();
  try {
    const cases: [string, string][] = [
      ['Thanks, all good!', 'no answers for condash'],
      [sent({ why: 'x' }).replace('.end', ''), 'damaged or incomplete'],
      [sent({ why: 'x' }, 'other.note.html'), 'for the file "other.note.html"'],
      [sent({ why: 'x' }, FILE, 'Another title'), 'titled "Another title"'],
      [sent({ why: 'x', gone: 'x' }), 'no question "gone"'],
      [sent({ parts: ['viewer', 'cli'] }), '"Which parts?" does not take "cli"'],
      [sent({ why: ['viewer'] }), '"Why?" does not take "viewer"'],
      [sent({ why: 'cut \ud800' }), 'stands for lost text'],
      [sent({ ['x'.repeat(5000)]: 'x' }), 'no question "xxx'],
    ];
    for (const [text, problem] of cases) {
      await check(text);
      await expect(dialog.getByRole('alert')).toContainText(problem);
      await expect(dialog.locator('li')).toHaveCount(0);
    }
    await dialog.screenshot({ path: join(SHOTS, 'refused-light.png') });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(saveButton(modal)).toHaveCount(0);
    expect(await readFile(file, 'utf8')).toBe(NOTE);
  } finally {
    await booted.cleanup();
  }
});

test('the note on disk decides, before the check and after it', async () => {
  const { booted, modal, dialog, file, answerTo, check } = await openNote();
  try {
    await answerTo('who').fill('Typed before');
    const changed = noteWith(`<p>New text</p>${textQuestion('why', 'Why?')}`);
    await writeFile(file, changed);
    await check(sent({ parts: ['export'] }));
    await expect(dialog.getByRole('alert')).toContainText('no question "parts"');

    // Between the check and the save, the file changes once more.
    await check(sent({ why: 'pasted' }));
    await expect(dialog.locator('li')).toHaveCount(1);
    const again = changed.replace('New text', 'Newer text');
    await writeFile(file, again);
    await dialog.getByRole('button', { name: 'Save to the note' }).click();
    await expect(dialog.getByRole('alert')).toContainText('changed on disk in the meantime');
    expect(await readFile(file, 'utf8')).toBe(again);
    await expect(modal.locator('.html-note')).not.toContainText('New');
    await expect(answerTo('who')).toHaveValue('Typed before');

    // The text is still there to check again. Saving shows the new page.
    await dialog.getByRole('button', { name: 'Check answers' }).click();
    await dialog.getByRole('button', { name: 'Save to the note' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(modal.locator('.html-note')).toContainText('Newer text');
    await expect(answerTo('why')).toHaveValue('pasted');
    await expect(modal.locator('.html-note-lost')).toContainText('who: Typed before');
    expect(await readFile(file, 'utf8')).toBe(
      again.replace('<textarea></textarea>', '<textarea>pasted</textarea>'),
    );
  } finally {
    await booted.cleanup();
  }
});

test('leaving the note from search asks about the pasted answers, then about the others', async () => {
  const { booted, modal, dialog, answerTo, check } = await openNote();
  const { app, window } = booted;
  const openPlain = async () => {
    await sendMenu(app, 'search');
    await window.locator('.search-modal-input').fill('Plain');
    // Not a real click, since the dialog lies over the search window and has its keys.
    await window.locator('.search-row', { hasText: 'Plain' }).first().dispatchEvent('click');
  };
  const discardPasted = async () => {
    const question = window.getByRole('alertdialog', { name: 'Close with unsaved changes?' });
    await question.getByRole('button', { name: 'Discard changes' }).click();
  };
  try {
    await answerTo('who').fill('typed');
    await check(sent({ why: 'pasted' }));
    await expect(dialog.locator('li')).toHaveCount(1);
    await openPlain();
    await discardPasted();
    await modal.locator('.modal-confirm').getByRole('button', { name: 'Keep editing' }).click();
    await expect(answerTo('who')).toHaveValue('typed');
    await expect(dialog.locator('li')).toHaveCount(1);

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await window.keyboard.press('Escape');
    await expect(window.locator('.search-modal')).toHaveCount(0);
    await answerTo('who').fill('');
    await check(sent({ why: 'pasted' }));
    await openPlain();
    await discardPasted();
    await expect(modal.locator('.modal-title')).toHaveText('Plain');
    await expect(dialog).toHaveCount(0);
    // A note without questions takes no answers.
    const entries = await barEntries(modal);
    expect(entries).toContain('Export as HTML…');
    expect(entries).not.toContain('Paste answers…');
  } finally {
    await booted.cleanup();
  }
});
