import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/** Who or what moves a project next, changed from the menu of its card and from the
 *  open project. Each change is read back from the README. */

const API = '2026-05-01-api';
const SCHEMA = '2026-05-02-schema';
const CART = '2026-05-03-cart';
const CLOSED = '2026-05-04-closed';

const readmeOf = (root: string, slug: string): string =>
  join(root, 'projects', '2026-05', slug, 'README.md');

const contentOf = (slug: string, status: string, next: string): string =>
  `---\ndate: ${slug.slice(0, 10)}\nkind: project\nstatus: ${status}\n${next}---\n\n# The ${slug.slice(11)}\n`;

async function writeItem(root: string, slug: string, status: string, next = ''): Promise<void> {
  await mkdir(join(root, 'projects', '2026-05', slug), { recursive: true });
  await writeFile(readmeOf(root, slug), contentOf(slug, status, next), 'utf8');
}

async function boot(cartNext = '') {
  const booted = await bootApp({
    globalConfig: { layout: { projects: true, working: 'code', terminal: false } },
    prepare: async (root) => {
      await writeItem(root, API, 'done');
      await writeItem(root, SCHEMA, 'now');
      await writeItem(root, CART, 'now', cartNext);
      await writeItem(root, CLOSED, 'done', 'next: agent\n');
    },
  });
  const page = booted.window;
  /** The lines of the README that say what the cart waits for. */
  const saved = async (): Promise<string> =>
    (await readFile(readmeOf(booted.conceptionDir, CART), 'utf8'))
      .split('\n')
      .filter((line) => /^next|^  - /.test(line))
      .join('\n');
  await expect(cardOf(page, 'The cart')).toBeVisible({ timeout: 15_000 });
  return { ...booted, page, saved };
}

const cardOf = (page: Page, title: string): Locator =>
  page.locator('article.row', { hasText: title });
const rowOf = (page: Page): Locator =>
  page.locator('.card-menu').getByRole('group', { name: 'Waits for' });
const windowOf = (page: Page): Locator => page.getByRole('dialog', { name: 'Waits for' });
const lineOf = (page: Page): Locator => page.locator('.project-next:visible');
const iconOf = (page: Page): Locator => cardOf(page, 'The cart').locator('.next-icon');

async function chooseFromMenu(page: Page, name: string): Promise<void> {
  await cardOf(page, 'The cart').click({ button: 'right' });
  await rowOf(page).getByRole('menuitemradio', { name, exact: true }).click();
}

test('a state that needs nothing more applies at once, unless it loses a reason', async () => {
  const { page, saved, cleanup } = await boot();
  try {
    await cardOf(page, 'The cart').click({ button: 'right' });
    await expect(rowOf(page).getByRole('menuitemradio')).toHaveText([
      'You',
      'An agent',
      'Agent working',
      'Blocked',
      'Nothing',
    ]);
    await expect(rowOf(page).getByRole('menuitemradio', { checked: true })).toHaveText('Nothing');
    await rowOf(page).getByRole('menuitemradio', { name: 'An agent' }).click();
    await expect(iconOf(page)).toHaveAttribute('data-next', 'agent');
    await expect.poll(saved).toBe('next: agent');
    await expect(windowOf(page)).toHaveCount(0);

    await chooseFromMenu(page, 'Nothing');
    await expect(iconOf(page)).toHaveCount(0);
    await expect.poll(saved).toBe('');

    await chooseFromMenu(page, 'You');
    const reason = windowOf(page).getByLabel('Reason');
    await expect(reason).toBeFocused();
    await expect(windowOf(page).getByRole('button', { name: 'Clear' })).toHaveCount(0);
    await reason.fill('Choose: A or B');
    await windowOf(page).getByRole('button', { name: 'Save' }).click();
    await expect(windowOf(page)).toHaveCount(0);
    expect(await saved()).toBe('next: user\nnext_reason: "Choose: A or B"');

    // The reason would be lost: the window opens with the choice made, and keeps it.
    await chooseFromMenu(page, 'Agent working');
    await expect(windowOf(page).getByRole('radio', { name: 'Agent working' })).toBeChecked();
    await expect(reason).toHaveValue('Choose: A or B');
    expect(await saved()).toBe('next: user\nnext_reason: "Choose: A or B"');
    await windowOf(page).getByRole('button', { name: 'Clear' }).click();
    await expect(windowOf(page)).toHaveCount(0);
    expect(await saved()).toBe('');
  } finally {
    await cleanup();
  }
});

test('Blocked takes projects from the list, and the open project links to them', async () => {
  const { page, saved, conceptionDir, cleanup } = await boot(
    `next: blocked\nnext_blocked_by:\n  - ${API}\n`,
  );
  try {
    await cardOf(page, 'The cart').click();
    const line = lineOf(page);
    await expect(line).toContainText('No longer blocked');
    await expect(line).toContainText('Was blocked by:The api (done)');

    await line.getByRole('button', { name: 'No longer blocked' }).click();
    const field = windowOf(page).getByRole('combobox');
    const options = windowOf(page).getByRole('option');
    await expect(field).toBeFocused();
    await expect(windowOf(page).getByRole('listitem')).toHaveText(['The api (done)']);
    // Neither the project itself nor a done one is offered.
    await field.fill('the c');
    await expect(options).toHaveCount(0);
    await field.fill('sch');
    await expect(options).toHaveText(['The schemanow']);
    await options.first().click();
    await expect(field).toBeFocused();
    await expect(windowOf(page).getByRole('listitem')).toHaveText(['The api (done)', 'The schema']);
    await windowOf(page).getByRole('button', { name: 'Save' }).click();
    await expect(windowOf(page)).toHaveCount(0);
    expect(await saved()).toBe(`next: blocked\nnext_blocked_by:\n  - ${API}\n  - ${SCHEMA}`);
    await expect(line).toContainText('Blocked by:The api (done)The schema');
    await expect(line.getByRole('button').first()).toBeFocused();

    await line.getByRole('button', { name: 'The schema' }).click();
    await expect(page.locator('.project-title:visible')).toHaveText('The schema');
    await expect(lineOf(page)).toHaveText('Waits for…');

    // A change made elsewhere shows in the open project too.
    await cardOf(page, 'The cart').click();
    await writeItem(conceptionDir, CART, 'now', 'next: user\nnext_reason: From outside\n');
    await expect(lineOf(page)).toHaveText('Waiting for you — From outside', { timeout: 10_000 });
    await expect(iconOf(page)).toHaveAttribute('data-next', 'user');
  } finally {
    await cleanup();
  }
});

test('one slow click is enough on each button while the list is open', async () => {
  const before = 'next: blocked\nnext_reason: Theirs';
  const { page, saved, conceptionDir, cleanup } = await boot(`${before}\n`);
  try {
    const dialog = windowOf(page);
    const list = dialog.getByRole('listbox');
    const button = (name: string): Locator => dialog.getByRole('button', { name, exact: true });
    const pressWithListOpen = async (target: Locator): Promise<void> => {
      await chooseFromMenu(page, 'Blocked');
      await dialog.getByLabel('Reason').fill('Mine');
      await dialog.getByRole('combobox').pressSequentially('s');
      await expect(list.getByRole('option')).toHaveCount(2);
      await target.hover();
      await page.mouse.down();
      await page.waitForTimeout(150);
      await page.mouse.up();
      await expect(list).toHaveCount(0);
    };

    await pressWithListOpen(button('Save'));
    await expect(dialog).toHaveCount(0);
    expect(await saved()).toBe('next: blocked\nnext_reason: "Mine"');

    await writeItem(conceptionDir, CART, 'now', `${before}\n`);
    await expect(iconOf(page)).toHaveAttribute('title', /Theirs/, { timeout: 10_000 });
    for (const name of ['Cancel', 'Close']) {
      await pressWithListOpen(button(name));
      await expect(dialog, name).toHaveCount(0);
      expect(await saved(), name).toBe(before);
    }

    await pressWithListOpen(dialog.getByText('An agent', { exact: true }));
    await expect(dialog.getByRole('radio', { name: 'An agent' })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await pressWithListOpen(button('Clear'));
    await expect(dialog).toHaveCount(0);
    expect(await saved()).toBe('');
  } finally {
    await cleanup();
  }
});

test('a README that is gone is refused in plain words', async () => {
  const { page, conceptionDir, cleanup } = await boot();
  try {
    await chooseFromMenu(page, 'You');
    await windowOf(page).getByLabel('Reason').fill('Mine');
    await rm(dirname(readmeOf(conceptionDir, CART)), { recursive: true });
    await windowOf(page).getByRole('button', { name: 'Save' }).click();
    await expect(windowOf(page).getByRole('alert')).toHaveText(/^path does not resolve: /);
    await expect(windowOf(page).getByLabel('Reason')).toHaveValue('Mine');
  } finally {
    await cleanup();
  }
});

test('a refusal is shown: in the window, which keeps the text, or as an error', async () => {
  const { page, saved, cleanup } = await boot();
  try {
    await chooseFromMenu(page, 'Blocked');
    await windowOf(page).getByRole('button', { name: 'Save' }).click();
    await expect(windowOf(page).getByRole('alert')).toHaveText(
      `'blocked' needs a reason or a blocking project`,
    );
    await windowOf(page).getByText('You', { exact: true }).click();
    await windowOf(page).getByLabel('Reason').fill('  ');
    await windowOf(page).getByRole('button', { name: 'Save' }).click();
    await expect(windowOf(page).getByRole('alert')).toHaveText(`'user' needs a reason`);
    await expect(windowOf(page).getByLabel('Reason')).toHaveValue('  ');
    expect(await saved()).toBe('');
    await windowOf(page).getByRole('button', { name: 'Cancel' }).click();

    // A header in the old form, which the writer does not edit.
    const sample = cardOf(page, 'Sample project');
    await sample.click({ button: 'right' });
    await rowOf(page).getByRole('menuitemradio', { name: 'An agent' }).click();
    await expect(page.locator('.toast')).toHaveText(
      /^Change failed: The README has no YAML header/,
    );
    await expect(sample.locator('.next-icon')).toHaveCount(0);
  } finally {
    await cleanup();
  }
});

test('a README changed meanwhile is written only after the user has seen it', async () => {
  const { page, saved, conceptionDir, cleanup } = await boot('next: agent\n');
  try {
    await cardOf(page, 'The cart').click();
    await lineOf(page).getByRole('button').click();
    await windowOf(page).getByText('You', { exact: true }).click();
    const reason = windowOf(page).getByLabel('Reason');
    await reason.fill('Mine');
    await writeItem(conceptionDir, CART, 'now', 'next: working\nnext_reason: Theirs\n');
    await reason.press('Enter');
    const alert = windowOf(page).getByRole('alert');
    await expect(alert).toContainText('Agent working\nTheirs', { useInnerText: true });
    expect(await saved()).toBe('next: working\nnext_reason: Theirs');
    // Enter does not answer the question by mistake.
    await reason.press('Enter');
    await expect(alert).toBeVisible();
    await expect(reason).toHaveValue('Mine');
    expect(await saved()).toBe('next: working\nnext_reason: Theirs');

    await windowOf(page).getByRole('button', { name: 'Replace' }).click();
    await expect(windowOf(page)).toHaveCount(0);
    expect(await saved()).toBe('next: user\nnext_reason: "Mine"');
  } finally {
    await cleanup();
  }
});

test('a done project shows nothing and offers nothing', async () => {
  const { page, cleanup } = await boot();
  try {
    await page.locator('.group-block[data-status="done"] .group-header').click();
    await cardOf(page, 'The closed').click({ button: 'right' });
    await expect(page.locator('.card-menu').getByRole('group', { name: 'Status' })).toBeVisible();
    await expect(rowOf(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await cardOf(page, 'The closed').click();
    await expect(page.locator('.project-title:visible')).toHaveText('The closed');
    await expect(lineOf(page)).toHaveCount(0);
  } finally {
    await cleanup();
  }
});

test('everything works with the keyboard alone', async () => {
  const { page, saved, cleanup } = await boot();
  try {
    const card = cardOf(page, 'The cart');
    const choice = (name: string): Locator => rowOf(page).getByRole('menuitemradio', { name });
    await card.focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.locator('.card-menu').getByRole('menuitem').first()).toBeFocused();
    // Past Work on and the five statuses.
    for (let presses = 0; presses < 6; presses++) await page.keyboard.press('ArrowDown');
    await expect(choice('You')).toBeFocused();
    for (let presses = 0; presses < 3; presses++) await page.keyboard.press('ArrowRight');
    await expect(choice('Blocked')).toBeFocused();
    await page.keyboard.press('Enter');

    const field = windowOf(page).getByRole('combobox');
    const list = windowOf(page).getByRole('listbox');
    await expect(field).toBeFocused();
    await page.keyboard.type('s');
    await expect(windowOf(page).getByRole('option')).toHaveCount(2);
    await page.keyboard.press('ArrowUp');
    await expect(windowOf(page).getByRole('option', { selected: true })).toHaveText(
      /schema|Sample/,
    );
    // Escape closes the list, then the window.
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(windowOf(page)).toBeVisible();
    await page.keyboard.type('chema');
    await page.keyboard.press('Enter');
    await expect(windowOf(page).getByRole('listitem')).toHaveText(['The schema']);
    await page.keyboard.press('Shift+Tab');
    await expect(windowOf(page).getByRole('button', { name: 'Remove' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(windowOf(page).getByLabel('Reason')).toBeFocused();
    await page.keyboard.type('Needs its tables');
    await page.keyboard.press('Enter');
    await expect(windowOf(page)).toHaveCount(0);
    expect(await saved()).toBe(
      `next: blocked\nnext_reason: "Needs its tables"\nnext_blocked_by:\n  - ${SCHEMA}`,
    );
    await expect(card).toBeFocused();

    await page.keyboard.press('Shift+F10');
    await choice('Blocked').focus();
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(windowOf(page)).toHaveCount(0);
    await expect(card).toBeFocused();
  } finally {
    await cleanup();
  }
});
