import { test, expect } from '@playwright/test';
import { bootApp } from './fixtures/electron-app';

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
