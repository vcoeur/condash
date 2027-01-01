import { expect, test, type Locator } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { modeButton } from './fixtures/note-bar';

/**
 * No page reads the clipboard through a browser permission, the app's own
 * included, while the user copies and pastes everywhere as before. No page gets
 * the microphone or the camera either.
 */

const NOTE = `<!doctype html>
<meta charset="utf-8">
<title>A note with a question</title>
<h1>A note with a question</h1>
<fieldset class="question" name="why"><legend>Why?</legend><textarea></textarea></fieldset>
`;

const boot = (): Promise<BootedApp> =>
  bootApp({
    globalConfig: {
      layout: { working: 'code', projects: true, terminal: true },
      terminal: { shell: '/bin/bash', memory: { enabled: false, appScope: { enabled: false } } },
    },
    prepare: async (conceptionDir) => {
      const resources = join(conceptionDir, 'resources');
      await mkdir(resources, { recursive: true });
      await writeFile(join(resources, 'README.md'), '# Resources home\n');
      await writeFile(join(resources, 'plan.note.html'), NOTE);
    },
  });

const clipboardText = ({ app }: BootedApp): Promise<string> =>
  app.evaluate(({ clipboard }) => clipboard.readText());
const setClipboard = ({ app }: BootedApp, text: string): Promise<void> =>
  app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);

/** Choose Edit → Copy or Edit → Paste. */
const chooseEdit = ({ app }: BootedApp, role: 'copy' | 'paste'): Promise<void> =>
  app.evaluate(({ BrowserWindow, Menu }, wanted) => {
    const edit = Menu.getApplicationMenu()!.items.find((item) => item.label === 'Edit')!;
    const entry = edit.submenu!.items.find((item) => item.role === wanted)!;
    const [window] = BrowserWindow.getAllWindows();
    (entry.click as (...args: unknown[]) => void)({}, window, window.webContents);
  }, role);

const resourceCard = ({ window }: BootedApp, name: string): Locator =>
  window.locator('.resources-card', { hasText: name });

test("the app's own page cannot read the clipboard, and its copy button works", async () => {
  const booted = await boot();
  const { app, window } = booted;
  try {
    await setClipboard(booted, 'KEPT FROM THE PAGE');
    // A page without the focus is refused whatever the permission.
    expect(await window.evaluate(() => document.hasFocus())).toBe(true);
    const outcomes = await window.evaluate(async () => {
      const outcome = (request: Promise<unknown>): Promise<string> =>
        request.then(
          () => 'read',
          (error) => error.name,
        );
      const state = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
      return {
        state: state.state,
        readText: await outcome(navigator.clipboard.readText()),
        read: await outcome(navigator.clipboard.read()),
        execCommand: document.execCommand('paste'),
      };
    });
    expect(outcomes).toEqual({
      state: 'denied',
      readText: 'NotAllowedError',
      read: 'NotAllowedError',
      execCommand: false,
    });

    await sendMenu(app, 'show-resources');
    await resourceCard(booted, 'Resources home')
      .locator('.resources-card-action', { hasText: 'copy' })
      .click();
    await expect.poll(() => clipboardText(booted)).toContain('resources/README.md');
  } finally {
    await booted.cleanup();
  }
});

test("the app's own page gets neither the microphone nor the camera", async () => {
  const { window, cleanup } = await boot();
  try {
    const states = await window.evaluate(async () => {
      const stateOf = async (name: string): Promise<string> =>
        (await navigator.permissions.query({ name: name as PermissionName })).state;
      return { microphone: await stateOf('microphone'), camera: await stateOf('camera') };
    });
    expect(states).toEqual({ microphone: 'denied', camera: 'denied' });
  } finally {
    await cleanup();
  }
});

test('the user copies and pastes in a text field, the note editor and an answer', async () => {
  const booted = await boot();
  const { app, window } = booted;
  const copyAndPaste = async (field: Locator, content: () => Promise<string>): Promise<void> => {
    for (const way of ['keys', 'menu'] as const) {
      const act = (role: 'copy' | 'paste'): Promise<void> =>
        way === 'menu'
          ? chooseEdit(booted, role)
          : window.keyboard.press(role === 'copy' ? 'Control+c' : 'Control+v');
      await field.fill(`typed, ${way}`);
      await window.keyboard.press('Control+a');
      await act('copy');
      await expect.poll(() => clipboardText(booted)).toBe(`typed, ${way}`);
      await setClipboard(booted, `pasted, ${way}`);
      await act('paste');
      await expect.poll(content).toBe(`pasted, ${way}`);
    }
  };
  try {
    await sendMenu(app, 'search');
    const search = window.locator('.search-modal-input');
    await copyAndPaste(search, () => search.inputValue());
    await window.keyboard.press('Escape');
    await expect(search).toHaveCount(0);

    await sendMenu(app, 'show-resources');
    await resourceCard(booted, 'plan.note.html').locator('.resources-card-body').click();
    const answer = window.locator('.html-note-modal fieldset[name="why"] textarea');
    await copyAndPaste(answer, () => answer.inputValue());
    // The first one only leaves the field.
    await window.keyboard.press('Escape');
    await window.keyboard.press('Escape');
    await expect(window.locator('.html-note-modal')).toHaveCount(0);

    await resourceCard(booted, 'Resources home').locator('.resources-card-body').click();
    await modeButton(window.locator('.note-modal'), 'Edit').click();
    const editor = window.locator('.note-modal .cm-content');
    await copyAndPaste(editor, () => editor.innerText());
  } finally {
    await booted.cleanup();
  }
});

test('the user copies and pastes in a terminal', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
    const id = await window.evaluate(
      async () => (await window.condash.termSpawn({ side: 'my', command: 'echo COPY ME; cat' })).id,
    );
    const shown = (): Promise<string> =>
      window.evaluate((sid) => {
        const buffer = window.__condashXterms?.get(sid)?.buffer.active;
        return Array.from({ length: buffer?.length ?? 0 }, (_, row) =>
          buffer!.getLine(row)!.translateToString(true),
        ).join('\n');
      }, id);
    await expect.poll(shown).toContain('COPY ME');
    await setClipboard(booted, 'BEFORE');
    await window.evaluate((sid) => {
      const terminal = window.__condashXterms!.get(sid)!;
      terminal.focus();
      terminal.selectAll();
    }, id);
    await window.keyboard.press('Control+c');
    await expect.poll(() => clipboardText(booted)).toContain('COPY ME');

    await setClipboard(booted, 'PASTED BY KEYS');
    await window.keyboard.press('Control+v');
    await expect.poll(shown).toContain('PASTED BY KEYS');
    await setClipboard(booted, 'PASTED BY MENU');
    await chooseEdit(booted, 'paste');
    await expect.poll(shown).toContain('PASTED BY MENU');
  } finally {
    await booted.cleanup();
  }
});
