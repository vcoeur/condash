import { expect, type Locator, type Page } from '@playwright/test';

/** The parts of the Settings window, by the key of a setting. */

export const settingLine = (page: Page, key: string): Locator =>
  page.locator(`.settings-line[data-setting="${key}"]`);

/** Open a group of settings, such as "Font", when it is closed. */
export async function openGroup(page: Page, name: string): Promise<void> {
  const heading = page.locator('.settings-group-head').filter({ hasText: new RegExp(`^${name}`) });
  if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click();
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
}

/** The items of the list of a setting, without those inside them. */
export const listItems = (page: Page, key: string): Locator =>
  settingLine(page, key).locator('.settings-line-control > .settings-items > .settings-item');

/** Open an item to edit it, when it is one line. */
export async function openItem(item: Locator): Promise<void> {
  const head = item.locator('.settings-item-head').first();
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  await expect(item.locator('.settings-item-form').first()).toBeVisible();
}

/** Wait until what was saved is in its file. Save alone does not tell it: it is disabled
 *  during the write too. */
export async function saveEnded(page: Page): Promise<void> {
  await expect(page.locator('.settings-pending')).toHaveCount(0);
  await expect(page.locator('.settings-save')).toBeDisabled();
}
