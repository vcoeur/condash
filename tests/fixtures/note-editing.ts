import { expect, type Locator } from '@playwright/test';
import { modeButton } from './note-bar';

/** The one place of the terminal link specs that knows how a note is put in edit mode. */
export const editButton = (note: Locator): Locator => modeButton(note, 'Edit');

/** Type at the end of the note on show, and save it. */
export async function addToNote(note: Locator, text: string): Promise<void> {
  await editButton(note).click();
  const editor = note.locator('.cm-content');
  await editor.click();
  await editor.press('Control+End');
  await editor.pressSequentially(text);
  await expect(editor).toContainText(text);
  await editor.press('Control+s');
}
