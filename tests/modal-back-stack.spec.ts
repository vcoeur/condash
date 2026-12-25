import { test, expect } from '@playwright/test';
import { bootApp, sendMenu } from './fixtures/electron-app';

/**
 * A document opens over the project it came from, which stays there: closing the
 * document leaves the user on the project, not on the bare pane. The back stack
 * between documents (wikilink click, relative .md link) is covered by the
 * modal-router unit tests.
 */
test('closing the README leaves the project it was opened from', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;

    // Wait for the dashboard to render (the projects view shows a list of
    // .row cards once `listProjects` resolves).
    await win.waitForSelector('.row', { state: 'visible', timeout: 5000 });

    // Click the seed project's row to open it.
    await win.click('.row .title');
    await win.waitForSelector('.project-preview', { state: 'visible' });

    // Open the README from the project.
    await win.getByRole('button', { name: 'More', exact: true }).click();
    await win.getByRole('menuitem', { name: 'README.md', exact: true }).click();
    await win.waitForSelector('.modal.note-modal', { state: 'visible' });

    await win.click('.modal.note-modal .modal-head button[aria-label="Close"]');
    await win.waitForSelector('.modal.note-modal', { state: 'detached' });

    const previewVisible = await win.isVisible('.project-preview');
    expect(previewVisible).toBe(true);
  } finally {
    await booted.cleanup();
  }
});

test('Esc on the README leaves the project too', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;

    await win.waitForSelector('.row', { state: 'visible', timeout: 5000 });
    await win.click('.row .title');
    await win.waitForSelector('.project-preview', { state: 'visible' });
    await win.getByRole('button', { name: 'More', exact: true }).click();
    await win.getByRole('menuitem', { name: 'README.md', exact: true }).click();
    await win.waitForSelector('.modal.note-modal', { state: 'visible' });

    // Click the markdown body so focus is inside the modal, then Esc.
    await win.click('.modal.note-modal');
    await win.keyboard.press('Escape');
    await win.waitForSelector('.modal.note-modal', { state: 'detached' });

    expect(await win.isVisible('.project-preview')).toBe(true);
  } finally {
    await booted.cleanup();
  }
});

test('Help, About and the shortcuts open over a document', async () => {
  const booted = await bootApp();
  const { app, window: win } = booted;
  try {
    await win.click('.row .title');
    await win.getByRole('button', { name: 'More', exact: true }).click();
    await win.getByRole('menuitem', { name: 'README.md', exact: true }).click();
    const note = win.locator('.modal.note-modal');
    await expect(note).toBeVisible();

    /** Whether the middle of the window belongs to this dialog. */
    const isOnTop = (dialog: string) =>
      win.evaluate((selector) => {
        const element = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        return element?.closest('[aria-modal="true"]')?.matches(selector) ?? false;
      }, dialog);
    const openers = {
      '.help-modal': () => sendMenu(app, 'help-configuration'),
      '.about-modal': () => sendMenu(app, 'about'),
      '.shortcuts-overlay': () => win.keyboard.press('?'),
    };
    for (const [dialog, open] of Object.entries(openers)) {
      await open();
      await expect(win.locator(dialog)).toBeVisible();
      await expect.poll(() => isOnTop(dialog)).toBe(true);
      await win.locator(dialog).getByRole('button', { name: 'Close', exact: true }).click();
      await expect(win.locator(dialog)).toHaveCount(0);
      await expect(note).toBeVisible();
    }
  } finally {
    await booted.cleanup();
  }
});
