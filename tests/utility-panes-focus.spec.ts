import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { failedBar, modeButton, saveState } from './fixtures/note-bar';
import { allowNoteSaves, refuseNoteSaves } from './fixtures/unsaved-windows';

/** The topmost open dialog owns the focus and its keys, whatever opened it and in
 *  whichever order the dialogs under it arrived. */

/** Longer than the frames over which a terminal shown again asks for the focus. */
const TERMINAL_SETTLE_MS = 700;

async function seed(root: string): Promise<void> {
  await writeFile(join(root, 'knowledge', 'probe.md'), '# Save probe\n');
  await mkdir(join(root, 'resources'), { recursive: true });
  await writeFile(
    join(root, 'resources', 'form.mdx'),
    '---\ntitle: Form\nkind: review\n---\n\n<QuestionForm id="form" questions={[{ id: "q", title: "Say", mode: "freeform" }]} />\n',
  );
}

function boot(extraConfig?: Record<string, unknown>): Promise<BootedApp> {
  return bootApp({
    prepare: seed,
    extraConfig,
    globalConfig: { layout: { terminal: true } },
  });
}

async function startTerminal(booted: BootedApp, command = 'sleep 120'): Promise<Locator> {
  await booted.window.evaluate(
    ([cwd, command]) => window.condash.termSpawn({ side: 'my', cwd, command }),
    [booted.conceptionDir, command],
  );
  const input = booted.window.locator('.terminal-pane .xterm-helper-textarea');
  await expect(input).toHaveCount(1);
  await booted.window.waitForTimeout(TERMINAL_SETTLE_MS);
  return input;
}

function railButton(page: Page, name: string): Locator {
  return page.locator('.rail').getByRole('button', { name, exact: true });
}

function noteCard(page: Page): Locator {
  return page.locator('.knowledge-card', { hasText: 'Save probe' });
}

async function openNote(page: Page): Promise<Locator> {
  await showPane(page, 'Knowledge');
  await noteCard(page).click();
  const note = page.locator('.note-modal');
  await expect(note.locator('.md-rendered')).toContainText('Save probe');
  return note;
}

async function editNote(page: Page): Promise<Locator> {
  const note = await openNote(page);
  await modeButton(note, 'Edit').click();
  await note.locator('.cm-content').click();
  await page.keyboard.type('unsaved');
  return note;
}

/** What a note offers when it cannot be saved and something takes it away. */
const discardIn = (note: Locator): Locator =>
  failedBar(note).getByRole('button', { name: 'Discard' });

async function expectFocusInside(dialog: Locator): Promise<void> {
  await expect
    .poll(() => dialog.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
}

/** Replace IPC handlers with recorders; returns the channels called so far. */
async function recordCalls(
  app: ElectronApplication,
  channels: string[],
): Promise<() => Promise<string[]>> {
  await app.evaluate(({ ipcMain }, names) => {
    const calls: string[] = [];
    (globalThis as any).recordedCalls = calls;
    for (const name of names) {
      ipcMain.removeHandler(name);
      ipcMain.handle(name, () => void calls.push(name));
    }
  }, channels);
  return () => app.evaluate(() => (globalThis as any).recordedCalls);
}

async function openSettingsField(app: ElectronApplication, page: Page): Promise<Locator> {
  await sendMenu(app, 'open-settings');
  const field = page.locator('.settings-modal .settings-scroll input[type="text"]').first();
  await expectFocusInside(page.locator('.settings-modal'));
  await field.focus();
  return field;
}

/** Open a second tab from the strip, which stays usable under Settings. */
async function chooseNewShell(page: Page): Promise<void> {
  const tabs = page.locator('.terminal-tab');
  await page.getByRole('button', { name: 'Spawn new terminal' }).click();
  await page.locator('.terminal-tab-dropdown-menu li', { hasText: 'New shell' }).first().click();
  await expect(tabs).toHaveCount(2);
  await expect(tabs.last()).toHaveClass(/\bactive\b/);
  await expect(page.locator('.terminal-pane')).toHaveClass(/closed/);
}

test('a terminal shown over an open dialog takes the focus', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window } = booted;
  try {
    const terminalInput = await startTerminal(booted);
    await sendMenu(app, 'open-settings');
    const settings = window.locator('.settings-modal');
    await expectFocusInside(settings);
    await expect(window.locator('.terminal-pane')).toHaveClass(/closed/);

    await sendMenu(app, 'toggle-terminal');
    await expect(window.locator('.terminal-pane')).not.toHaveClass(/closed/);
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(terminalInput).toBeFocused();
    await expect(settings).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('a note opens with the focus and gets it back when Settings closes over it', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const note = await openNote(window);
    await expect(note.locator('.modal-body')).toBeFocused();

    await window.keyboard.press('Control+f');
    const search = note.locator('.find-input');
    await expect(search).toBeFocused();
    await sendMenu(app, 'open-settings');
    await expectFocusInside(settings);
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(search).toBeFocused();

    // Nothing usable had the focus: it goes in the note, not behind it.
    await search.blur();
    await sendMenu(app, 'open-settings');
    await expectFocusInside(settings);
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expectFocusInside(note);
  } finally {
    await booted.cleanup();
  }
});

test('Settings opened from the menu gives the focus back to the terminal, or to its button', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const terminalInput = await startTerminal(booted);
    await terminalInput.focus();
    for (const close of [
      () => window.keyboard.press('Escape'),
      () => settings.locator('.settings-back').click(),
    ]) {
      await sendMenu(app, 'open-settings');
      await expectFocusInside(settings);
      await close();
      await expect(settings).toHaveCount(0);
      await window.waitForTimeout(TERMINAL_SETTLE_MS);
      await expect(terminalInput).toBeFocused();
    }

    // The pane that held the opener is replaced while Settings covers it.
    await window.locator('.empty-cta').click();
    await expectFocusInside(settings);
    await sendMenu(app, 'show-knowledge');
    await expect(window.locator('.knowledge-card').first()).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(
      window.locator('.status-bar').getByRole('button', { name: 'Settings', exact: true }),
    ).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a tab that ends while Settings is open does not cost the terminal its focus', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window, conceptionDir } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const tabs = window.locator('.terminal-tab');
    await startTerminal(booted);
    const endSignal = join(conceptionDir, 'end-second');
    const terminalInput = await startTerminal(
      booted,
      `until [ -e '${endSignal}' ]; do sleep 0.1; done`,
    );
    await expect(tabs).toHaveCount(2);
    await tabs.first().click();
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(terminalInput).toBeFocused();

    await sendMenu(app, 'open-settings');
    await expectFocusInside(settings);
    await writeFile(endSignal, '');
    await expect(tabs).toHaveCount(1);
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(terminalInput).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a new shell chosen while Settings is open stays selected when it closes', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const tabs = window.locator('.terminal-tab');
    const terminalInput = await startTerminal(booted);
    await terminalInput.focus();
    const field = await openSettingsField(app, window);
    await chooseNewShell(window);

    await field.click();
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(tabs.last()).toHaveClass(/\bactive\b/);
    await expect(tabs.first()).not.toHaveClass(/\bactive\b/);
  } finally {
    await booted.cleanup();
  }
});

test('a new shell that ends while Settings is open leaves the focus to the first tab', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const tabs = window.locator('.terminal-tab');
    const terminalInput = await startTerminal(booted);
    await terminalInput.focus();
    await openSettingsField(app, window);
    await chooseNewShell(window);
    const secondId = (await tabs.last().getAttribute('data-sid'))!;
    await window.evaluate((id) => window.condash.termClose(id), secondId);
    await expect(tabs).toHaveCount(1);
    await window.waitForTimeout(TERMINAL_SETTLE_MS);

    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(terminalInput).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a note that opens under Settings waits its turn', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const note = window.locator('.note-modal');
    await railButton(window, 'Knowledge').click();
    const card = noteCard(window);
    await expect(card).toBeVisible();
    await sendMenu(app, 'open-settings');
    await expectFocusInside(settings);

    // Settings covers the card, so it is clicked from script.
    await card.evaluate((element: HTMLElement) => element.click());
    await expect(note).toHaveCount(1);
    await window.waitForTimeout(200);
    await expectFocusInside(settings);
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(note).toBeVisible();
    await expectFocusInside(note);
  } finally {
    await booted.cleanup();
  }
});

test('Enter and Ctrl+F in Settings leave the note and its red bar alone', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const note = await openNote(window);

    await openSettingsField(app, window);
    await window.keyboard.press('Control+f');
    await expect(settings.locator('.settings-search')).toBeFocused();
    await expect(note.locator('.find-input')).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await window.keyboard.press('Control+f');
    await expect(note.locator('.find-input')).toBeFocused();
    await note.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(note).toHaveCount(0);

    await refuseNoteSaves(app);
    await editNote(window);
    await note.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(discardIn(note)).toBeVisible();
    await openSettingsField(app, window);
    await window.keyboard.press('Enter');
    await window.waitForTimeout(200);
    await expect(note.locator('.cm-content')).toContainText('unsaved');
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(discardIn(note)).toBeVisible();
    await expectFocusInside(note);
  } finally {
    await booted.cleanup();
  }
});

test('Ctrl+S in Settings does not save the note or the form under it', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window, conceptionDir } = booted;
  try {
    const settings = window.locator('.settings-modal');
    await sendMenu(app, 'show-knowledge');
    await window.locator('.knowledge-card', { hasText: 'Save probe' }).click();
    const note = window.locator('.note-modal');
    await modeButton(note, 'Edit').click();
    await note.locator('.cm-content').click();
    await refuseNoteSaves(app);
    await window.keyboard.type('unsaved');
    await sendMenu(app, 'show-resources');
    const saves = [
      { dialog: note, file: join(conceptionDir, 'knowledge', 'probe.md'), text: 'unsaved' },
      {
        dialog: window.locator('.mdx-modal'),
        file: join(conceptionDir, 'resources', 'form.mdx'),
        text: 'my answer',
      },
    ];
    for (const { dialog, file, text } of saves) {
      if (dialog !== note) {
        await refuseNoteSaves(app);
        await window
          .locator('.resources-card', { hasText: 'form.mdx' })
          .locator('.resources-card-body')
          .click();
        await dialog.locator('.plan-answer-text').fill(text);
      }
      await expect(saveState(dialog)).toBeVisible();
      await openSettingsField(app, window);
      // The note tried again as its field was left, and does so next in five seconds.
      await expect(saveState(dialog)).toHaveText('Not saved');
      await allowNoteSaves(app);
      await window.keyboard.press('Control+s');
      await window.waitForTimeout(300);
      expect(await readFile(file, 'utf8')).not.toContain(text);
      await settings.locator('.settings-back').click();
      await expect(settings).toHaveCount(0);
      await window.keyboard.press('Control+s');
      await expect.poll(() => readFile(file, 'utf8')).toContain(text);
      await expect(saveState(dialog)).toHaveText('Saved');
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
  } finally {
    await booted.cleanup();
  }
});

type PromptName = 'discard project' | 'force-stop' | 'quit';

const PROMPTS: Record<PromptName, { title: string; firstFocus: string }> = {
  'discard project': { title: 'Close with unsaved changes?', firstFocus: 'Close' },
  'force-stop': { title: 'Force-stop fixture-repo?', firstFocus: 'Force-stop' },
  quit: { title: 'Quit Condash?', firstFocus: 'Quit' },
};
const PROMPT_NAMES = Object.keys(PROMPTS) as PromptName[];

/** Boot with every action a prompt can confirm recorded instead of run. */
async function bootWithPrompts(): Promise<{
  booted: BootedApp;
  calls: () => Promise<string[]>;
}> {
  const booted = await boot({
    workspace_path: '/nonexistent/workspace',
    repositories: [{ name: 'fixture-repo', force_stop: 'true' }],
  });
  const calls = await recordCalls(booted.app, ['forceStopRepo', 'quitApp']);
  return { booted, calls };
}

/** A rail button hides its pane when pressed again. */
async function showPane(page: Page, name: string): Promise<void> {
  const button = railButton(page, name);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
}

const newProjectTitle = (page: Page): Locator =>
  page.locator('.new-project-modal').getByLabel('Title');

/** Bring up the button that opens a prompt, or nothing for one that a menu opens. */
async function promptOpener(
  { app, window: page }: BootedApp,
  name: PromptName,
): Promise<Locator | null> {
  if (name === 'discard project') {
    await sendMenu(app, 'new-project');
    await newProjectTitle(page).fill('unsaved');
    return null;
  }
  if (name === 'force-stop') {
    await showPane(page, 'Code (Ctrl+Shift+C)');
    await page.getByRole('button', { name: 'Actions for fixture-repo' }).click();
    return page.getByRole('menuitem', { name: 'Force-stop fixture-repo' });
  }
  return null;
}

async function openPrompt(booted: BootedApp, name: PromptName): Promise<Locator> {
  const { app, window } = booted;
  const opener = await promptOpener(booted, name);
  if (opener) await opener.press('Enter');
  else if (name === 'quit') await sendMenu(app, 'request-quit');
  else
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('menu-open-recent', '/another-conception'),
    );
  const prompt = window.getByRole('alertdialog');
  await expect(prompt).toContainText(PROMPTS[name].title);
  return prompt;
}

/** Close what a cancelled prompt leaves open, so the next one starts afresh. */
async function closeOwner(page: Page, name: PromptName): Promise<void> {
  if (name !== 'discard project') return;
  await page.keyboard.press('Escape');
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
}

async function holdEnter(page: Page): Promise<void> {
  for (let i = 0; i < 9; i++) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(40);
  }
  await page.keyboard.up('Enter');
  await page.waitForTimeout(200);
}

test('Enter presses the button a prompt focuses first', async () => {
  test.setTimeout(60_000);
  const { booted, calls } = await bootWithPrompts();
  const { window } = booted;
  try {
    for (const name of PROMPT_NAMES) {
      await test.step(name, async () => {
        const prompt = await openPrompt(booted, name);
        await expect(
          prompt.getByRole('button', { name: PROMPTS[name].firstFocus, exact: true }),
        ).toBeFocused();
        await window.keyboard.press('Enter');
        await expect(prompt).toHaveCount(0);
        if (name === 'discard project') {
          await expect(newProjectTitle(window)).toBeFocused();
        }
        await closeOwner(window, name);
      });
    }
    expect(await calls()).toEqual(['forceStopRepo', 'quitApp']);
  } finally {
    await booted.cleanup();
  }
});

test('holding Enter on Close discards nothing of a note that cannot be saved', async () => {
  test.setTimeout(60_000);
  const { booted } = await bootWithPrompts();
  const { app, window } = booted;
  try {
    await refuseNoteSaves(app);
    const note = await editNote(window);
    const close = note.getByRole('button', { name: 'Close', exact: true });
    await close.focus();
    await holdEnter(window);
    await expect(discardIn(note)).toBeVisible();
    await expect(close).toBeFocused();
    await expect(note.locator('.cm-content')).toContainText('unsaved');
  } finally {
    await booted.cleanup();
  }
});

test('Enter typed in a terminal shown beside a prompt answers none', async () => {
  test.setTimeout(90_000);
  const { booted, calls } = await bootWithPrompts();
  const { app, window, conceptionDir } = booted;
  try {
    const typed = join(conceptionDir, 'typed.txt');
    const terminalInput = await startTerminal(booted, `cat > ${typed}`);
    const terminal = window.locator('.terminal-pane');
    let expected = '';
    for (const name of PROMPT_NAMES) {
      await test.step(name, async () => {
        const prompt = await openPrompt(booted, name);
        if (await terminal.evaluate((pane) => !pane.classList.contains('closed'))) {
          await sendMenu(app, 'toggle-terminal');
          await expect(terminal).toHaveClass(/closed/);
        }
        await sendMenu(app, 'toggle-terminal');
        await expect(terminal).not.toHaveClass(/closed/);
        await expect(terminalInput).toBeFocused();
        await window.waitForTimeout(TERMINAL_SETTLE_MS);
        await window.keyboard.type('hello');
        await window.keyboard.press('Enter');
        expected += 'hello\n';
        await expect.poll(() => readFile(typed, 'utf8')).toBe(expected);
        await expect(prompt).toContainText(PROMPTS[name].title);
        expect(await calls()).toEqual([]);
        await prompt.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(prompt).toHaveCount(0);
        if (name === 'discard project') {
          await window.locator('[aria-modal="true"] .modal-head button').last().focus();
        }
        await closeOwner(window, name);
      });
    }

    await terminalInput.focus();
    const quit = await openPrompt(booted, 'quit');
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(quit.getByRole('button', { name: 'Quit', exact: true })).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(quit).toHaveCount(0);
    await expect(terminalInput).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('Quit over a note takes the keyboard', async () => {
  test.setTimeout(60_000);
  const { booted, calls } = await bootWithPrompts();
  const { app, window } = booted;
  try {
    const prompt = window.getByRole('alertdialog', { name: 'Quit Condash?' });
    const note = await openNote(window);
    await expectFocusInside(note);
    await sendMenu(app, 'request-quit');
    await expect(prompt.getByRole('button', { name: 'Quit', exact: true })).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    await expect(note).toBeVisible();
    await expectFocusInside(note);

    await sendMenu(app, 'request-quit');
    await expect(prompt.getByRole('button', { name: 'Quit', exact: true })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(prompt).toHaveCount(0);
    expect(await calls()).toEqual(['quitApp']);
    await expect(note).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(note).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('Quit over a note with its Find bar open takes the keyboard', async () => {
  test.setTimeout(60_000);
  const { booted, calls } = await bootWithPrompts();
  const { app, window } = booted;
  try {
    const prompt = window.getByRole('alertdialog', { name: 'Quit Condash?' });
    const quit = prompt.getByRole('button', { name: 'Quit', exact: true });
    const note = window.locator('.note-modal');
    const find = note.locator('.find-input');
    await sendMenu(app, 'show-knowledge');
    await window.locator('.knowledge-card', { hasText: 'Save probe' }).click();
    await expect(note.locator('.md-rendered')).toContainText('Save probe');
    await window.keyboard.press('Control+f');
    await expect(find).toBeFocused();

    await sendMenu(app, 'request-quit');
    await expect(quit).toBeFocused();
    await test.step('Ctrl+F and Ctrl+E leave the note alone', async () => {
      await window.keyboard.press('Control+f');
      await window.keyboard.press('Control+e');
      await window.waitForTimeout(200);
      await expect.soft(quit).toBeFocused();
      await expect.soft(note.locator('.cm-host')).toHaveCount(0);
    });
    await test.step('Enter quits', async () => {
      await quit.focus();
      await window.keyboard.press('Enter');
      await expect(prompt).toHaveCount(0);
      expect(await calls()).toEqual(['quitApp']);
    });

    await window.keyboard.press('Control+f');
    await expect(find).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('holding Enter on "Discard" presses nothing in the pane behind', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window, conceptionDir } = booted;
  try {
    // An empty Resources pane, whose only control opens the file manager.
    await rm(join(conceptionDir, 'resources'), { recursive: true });
    const calls = await recordCalls(app, ['openConceptionDirectory']);
    await sendMenu(app, 'show-knowledge');
    await window.locator('.knowledge-card', { hasText: 'Save probe' }).click();
    const note = window.locator('.note-modal');
    await refuseNoteSaves(app);
    await modeButton(note, 'Edit').click();
    await note.locator('.cm-content').click();
    await window.keyboard.type('unsaved');
    // The card that opened the note leaves with its pane.
    await sendMenu(app, 'show-resources');
    const openFolder = window.getByRole('button', { name: 'Open in file manager' });
    await expect(openFolder).toBeVisible();

    await note.getByRole('button', { name: 'Close', exact: true }).click();
    await discardIn(note).focus();
    await holdEnter(window);
    await expect(note).toHaveCount(0);
    expect(await calls()).toEqual([]);

    // The keyboard goes on from the pane.
    await expect(window.locator('.pane-working')).toBeFocused();
    await window.keyboard.press('Tab');
    await expect(openFolder).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('with no pane on screen, a held Enter on "Discard" stays out of the terminal', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  const { app, window, conceptionDir } = booted;
  try {
    const typed = join(conceptionDir, 'typed.txt');
    const terminalInput = await startTerminal(booted, `cat > ${typed}`);
    const note = window.locator('.note-modal');
    const workspace = window.locator('.workspace');
    await sendMenu(app, 'show-knowledge');
    await railButton(window, 'Knowledge').click();
    await expect(window.locator('.right-side')).toBeHidden();
    const openFromSearch = async (): Promise<void> => {
      await sendMenu(app, 'search');
      await window.locator('.search-modal-input').fill('Save probe');
      await window.locator('.search-row', { hasText: 'probe' }).first().click();
      await expect(note).toBeVisible();
    };

    await refuseNoteSaves(app);
    await openFromSearch();
    await modeButton(note, 'Edit').click();
    await note.locator('.cm-content').click();
    await window.keyboard.type('unsaved');
    await note.getByRole('button', { name: 'Close', exact: true }).click();
    await discardIn(note).focus();
    await holdEnter(window);
    await expect(note).toHaveCount(0);
    await window.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect.soft(workspace).toBeFocused();
    await window.keyboard.type('letters');

    await test.step('Escape on an unedited note', async () => {
      await openFromSearch();
      await window.keyboard.press('Escape');
      await expect(note).toHaveCount(0);
      await window.waitForTimeout(TERMINAL_SETTLE_MS);
      await expect.soft(workspace).toBeFocused();
    });
    await test.step('Tab goes on inside', async () => {
      await window.keyboard.press('Tab');
      await expect.soft(window.locator('.pane-projects :focus')).toHaveCount(1);
    });

    // A line of its own proves that the terminal still writes what it receives.
    await terminalInput.focus();
    await window.keyboard.type('end');
    await window.keyboard.press('Enter');
    await expect.poll(() => readFile(typed, 'utf8')).toContain('end\n');
    expect(await readFile(typed, 'utf8')).toBe('end\n');
  } finally {
    await booted.cleanup();
  }
});

for (const [holder, paneShown] of [
  ['.pane-working', true],
  ['.workspace', false],
] as const) {
  test(`Settings gives the focus back to ${holder}`, async () => {
    test.setTimeout(60_000);
    const booted = await boot();
    const { app, window } = booted;
    try {
      await sendMenu(app, 'show-knowledge');
      if (paneShown) {
        await window.locator('article.row').first().click();
        await window.getByRole('button', { name: 'Back to Knowledge' }).click();
      } else {
        await window.locator('.knowledge-card', { hasText: 'Save probe' }).click();
        await expect(window.locator('.note-modal')).toBeVisible();
        await railButton(window, 'Knowledge').evaluate((el) => (el as HTMLElement).click());
        await window.keyboard.press('Escape');
      }
      await expect(window.locator(holder)).toBeFocused();

      const settings = window.locator('.settings-modal');
      await sendMenu(app, 'open-settings');
      await expectFocusInside(settings);
      await window.keyboard.press('Escape');
      await expect(settings).toHaveCount(0);
      await expect.soft(window.locator(holder)).toBeFocused();
      await window.keyboard.press('Enter');
      await window.waitForTimeout(200);
      await expect(settings).toHaveCount(0);
    } finally {
      await booted.cleanup();
    }
  });
}
