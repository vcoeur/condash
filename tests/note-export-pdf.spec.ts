import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';
import { barEntries, chooseInBar, modeButton } from './fixtures/note-bar';

/**
 * End-to-end export pipeline: open a markdown note in the viewer, click
 * "Export as PDF", and assert a real PDF lands at the picked path. The OS
 * save dialog is stubbed in the main process so the run stays headless; the
 * rest — renderer-built HTML document, hidden print window, `printToPDF`,
 * file write — runs for real.
 */
test('Export as PDF prints the open note to the picked path', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const target = join(booted.conceptionDir, 'exported.pdf');
    await booted.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, target);

    await win.waitForSelector('.row', { state: 'visible', timeout: 5000 });
    await win.click('.row .title');
    await win.waitForSelector('.project-preview', { state: 'visible' });
    await win.getByRole('button', { name: 'More', exact: true }).click();
    await win.getByRole('menuitem', { name: 'README.md', exact: true }).click();
    await win.waitForSelector('.modal.note-modal', { state: 'visible' });

    await chooseInBar(win.locator('.note-modal'), 'Export as PDF…');
    // Said for a moment once the main process reports the written file.
    await expect(win.locator('.note-modal .modal-saved')).toHaveText('PDF exported', {
      timeout: 15000,
    });

    const pdf = await readFile(target);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  } finally {
    await booted.cleanup();
  }
});

test('the menu offers no export in edit mode', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    await win.waitForSelector('.row', { state: 'visible', timeout: 5000 });
    await win.click('.row .title');
    await win.waitForSelector('.project-preview', { state: 'visible' });
    await win.getByRole('button', { name: 'More', exact: true }).click();
    await win.getByRole('menuitem', { name: 'README.md', exact: true }).click();
    await win.waitForSelector('.modal.note-modal', { state: 'visible' });

    expect(await barEntries(win.locator('.note-modal'))).toContain('Export as PDF…');
    // Switch to edit mode — the affordance only applies to the rendered view.
    await modeButton(win.locator('.note-modal'), 'Edit').click();
    expect(await barEntries(win.locator('.note-modal'))).not.toContain('Export as PDF…');
  } finally {
    await booted.cleanup();
  }
});
