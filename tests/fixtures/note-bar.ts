import { expect, type Locator, type Page } from '@playwright/test';

/** The top bar of a note or file window: `scope` is the window, or the page when it has one. */

export const moreButton = (scope: Page | Locator): Locator =>
  scope.locator('.modal-head .note-bar-more');

/** Only in the windows that do not save by themselves. */
export const saveButton = (scope: Page | Locator): Locator =>
  scope.locator('.modal-head').getByRole('button', { name: 'Save', exact: true });

/** What the bar says about the text: Saving…, Saved or Not saved. */
export const saveState = (scope: Page | Locator): Locator =>
  scope.locator('.modal-head').getByText(/^(Saving…|Saved|Not saved)$/);

/** The red bar of a save that failed. */
export const failedBar = (scope: Page | Locator): Locator => scope.locator('.note-strip--failed');

/** The line that says the window goes on in a copy. */
export const copyLine = (scope: Page | Locator): Locator =>
  scope.locator('.note-strip:not(.note-strip--failed, .note-strip--kept)');

/** The line that says a program replaced typed text, and that the user's version is kept. */
export const keptLine = (scope: Page | Locator): Locator => scope.locator('.note-strip--kept');

/** The menu is drawn at the end of the page, outside of its window. */
export const barMenu = (scope: Page | Locator): Locator =>
  ('page' in scope ? scope.page() : scope).locator('.note-bar-menu');

export const barEntry = (scope: Page | Locator, name: string): Locator =>
  barMenu(scope).getByRole('menuitem', { name, exact: true });

export async function openBarMenu(scope: Page | Locator): Promise<Locator> {
  await moreButton(scope).click();
  await barMenu(scope).waitFor();
  return barMenu(scope);
}

export async function chooseInBar(scope: Page | Locator, name: string): Promise<void> {
  await openBarMenu(scope);
  const entry = barEntry(scope, name);
  await underTheMouse(entry, () => entry.hover());
  await entry.click();
}

/** Move the mouse until `target` has it. For a few frames after the menu opens, faster than
 *  a hand, what is over a web page or a PDF still leaves the mouse to it. */
export async function underTheMouse(target: Locator, move: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await move();
    expect(await target.evaluate((element) => element.matches(':hover'))).toBe(true);
  }).toPass({ timeout: 10_000 });
}

/** The words of the menu, which is closed again. */
export async function barEntries(scope: Page | Locator): Promise<string[]> {
  const menu = await openBarMenu(scope);
  const names = await menu.getByRole('menuitem').allTextContents();
  await moreButton(scope).click();
  await menu.waitFor({ state: 'detached' });
  return names;
}

export const modeButton = (scope: Page | Locator, mode: 'Read' | 'Edit'): Locator =>
  scope
    .getByRole('group', { name: 'Read or edit' })
    .getByRole('button', { name: mode, exact: true });
