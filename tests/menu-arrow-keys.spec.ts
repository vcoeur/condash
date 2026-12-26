import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu } from './fixtures/electron-app';

/**
 * Every dropdown menu can be used without the mouse, through the shared
 * `createDropdownMenu`: real key presses, one test per kind of menu.
 */

const ACTIONS = [
  { label: 'First action', template: 'one', submit: false },
  { label: 'Second action', template: 'two', submit: false },
];

const REPOS = [{ name: 'site-one', force_stop: 'true' }, { name: 'site-two' }];

const OPEN_WITH = {
  main_ide: { label: 'Main IDE', command: 'true' },
  terminal: { label: 'External terminal', command: 'true' },
};

/** Two projects on two apps, for the apps filter. */
async function seedApps(root: string): Promise<void> {
  for (const app of ['alpha', 'bravo']) {
    const dir = join(root, 'projects', '2026-05', `2026-05-01-${app}`);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: 2026-05-01\nkind: project\nstatus: now\napps:\n  - ${app}\n---\n\n# On ${app}\n\n## Goal\n\nGoal.\n`,
    );
  }
}

/** Longer than the frame in which a menu opened with the keyboard takes the focus. */
async function settleFocus(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** Down and Up go round, Home and End reach the ends, starting on the first entry. */
async function expectArrowsWalk(page: Page, entries: Locator): Promise<void> {
  const count = await entries.count();
  expect(count).toBeGreaterThan(1);
  await expect(entries.first()).toBeFocused();
  await expect(entries.first()).not.toHaveCSS('outline-style', 'none');
  for (let index = 1; index < count; index++) {
    await page.keyboard.press('ArrowDown');
    await expect(entries.nth(index)).toBeFocused();
  }
  await page.keyboard.press('ArrowDown');
  await expect(entries.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(entries.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(entries.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(entries.last()).toBeFocused();
}

test('action button menu: keyboard, mouse, Tab, Escape and a held Enter', async () => {
  const booted = await bootApp({ extraConfig: { terminal: { newProjectActions: ACTIONS } } });
  try {
    const page = booted.window;
    const trigger = page.locator('.new-project-button');
    const menu = page.locator('.action-dropdown-menu');
    const entries = menu.locator('button');

    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(entries).toHaveCount(3);
    await expectArrowsWalk(page, entries);

    // Tab only closes; the next one moves on from the trigger.
    await page.keyboard.press('Tab');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(trigger).not.toBeFocused();

    await trigger.focus();
    await page.keyboard.press('Space');
    await expect(entries.first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // With the mouse, nothing in the menu has the focus before the first arrow.
    await trigger.click();
    await expect(menu).toBeVisible();
    await settleFocus(page);
    await expect(menu.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('ArrowUp');
    await expect(entries.last()).toBeFocused();
    await page.keyboard.press('Escape');
    await trigger.click();
    await page.keyboard.press('ArrowDown');
    await expect(entries.first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // The Enter that opened the menu, still down, does not press the first entry.
    await trigger.focus();
    await page.keyboard.down('Enter');
    await expect(entries.first()).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(menu).toBeVisible();
    await expect(page.locator('.new-project-modal')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('project header menus: the entry under the focus is the one Enter runs', async () => {
  const booted = await bootApp();
  try {
    const page = booted.window;
    await page.locator('article.row', { hasText: 'Sample project' }).click();
    const more = page.locator('.project-header-actions:visible [aria-label="More"]');
    await more.focus();
    await page.keyboard.press('Enter');
    await expectArrowsWalk(page, page.locator('.project-more-menu button'));
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();

    const status = page.locator('.status-select:visible');
    await status.focus();
    await page.keyboard.press('Enter');
    const options = page.locator('.status-menu-item');
    await expect(options.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveText('review');
    // Still down after it chose, a key does not open the menu again.
    const statusMenu = page.locator('.status-menu');
    for (const key of ['Enter', 'Space']) {
      await page.keyboard.down(key);
      await page.keyboard.down(key);
      await page.keyboard.down(key);
      await settleFocus(page);
      if (key === 'Enter') await expect(statusMenu).toHaveCount(0);
      await page.keyboard.up(key);
      await settleFocus(page);
      await expect(statusMenu).toHaveCount(0);
      await expect(status).toHaveText('review');
      await expect(status).toBeFocused();

      // Pressed again after the release, it does.
      await page.keyboard.press(key);
      await expect(options.first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(options.nth(1)).toBeFocused();
    }
  } finally {
    await booted.cleanup();
  }
});

test('apps filter: the arrows move between the boxes and Space ticks one', async () => {
  const booted = await bootApp({ prepare: seedApps });
  try {
    const page = booted.window;
    const trigger = page.locator('.projects-filter-apps');
    const menu = page.locator('.projects-filter-apps-menu');
    const boxes = menu.locator('input');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(boxes).toHaveCount(2);
    await expectArrowsWalk(page, boxes);

    await page.keyboard.press('Space');
    await expect(boxes.last()).toBeChecked();
    await expect(boxes.last()).toBeFocused();
    await expect(page.locator('article.row')).toHaveCount(1);

    // "Clear apps" is an entry too, and goes away with the focus on it.
    await page.keyboard.press('ArrowDown');
    await expect(menu.locator('.projects-filter-apps-clear')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu.locator('.projects-filter-apps-clear')).toHaveCount(0);
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // The search field beside the menu keeps its own keys.
    const search = page.locator('.projects-filter-input');
    await search.fill('goal');
    await page.keyboard.press('Home');
    await page.keyboard.type('a ');
    await expect(search).toHaveValue('a goal');

    // A window opened over the menu keeps its arrows, and Tab does not close the menu.
    await trigger.click();
    await sendMenu(booted.app, 'search');
    const query = page.locator('.search-modal-input');
    await expect(query).toBeFocused();
    await query.fill('sample');
    await page.keyboard.press('Home');
    await page.keyboard.type('x');
    await expect(query).toHaveValue('xsample');
  } finally {
    await booted.cleanup();
  }
});

test('repository and branch menus', async () => {
  const booted = await bootApp({
    extraConfig: { workspace_path: '/nonexistent/workspace', repositories: REPOS },
    globalConfig: { open_with: OPEN_WITH },
  });
  try {
    const page = booted.window;
    await sendMenu(booted.app, 'show-code');
    const cards = page.locator('.repos-pane .repo-row');
    await expect(cards).toHaveCount(2);

    // The branch menu of a missing folder has its file manager entry disabled.
    const openWith = cards.first().locator('[aria-label="Open with…"]').first();
    const branchMenu = page.locator('.branch-action-menu');
    await openWith.focus();
    await page.keyboard.press('Enter');
    await expect(branchMenu.locator('button:disabled')).toHaveCount(1);
    await expectArrowsWalk(page, branchMenu.locator('button:enabled'));
    await page.keyboard.press('Tab');
    await expect(branchMenu).toHaveCount(0);
    await expect(openWith).toBeFocused();

    const repoMenu = page.locator('.repo-card-menu');
    const withStop = cards.filter({ hasText: 'site-one' }).locator('.repo-card-menu-trigger');
    await withStop.focus();
    await page.keyboard.press('Enter');
    await expect(repoMenu.locator('button')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(repoMenu.locator('button')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(withStop).toBeFocused();

    // Nothing to choose: the focus stays on the trigger.
    const withoutStop = cards.filter({ hasText: 'site-two' }).locator('.repo-card-menu-trigger');
    await withoutStop.focus();
    await page.keyboard.press('Enter');
    await expect(repoMenu).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await settleFocus(page);
    await expect(withoutStop).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('terminal tab menu: arrows after a right-click, with no other menu left open', async () => {
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  try {
    const page = booted.window;
    await page.evaluate(() => window.condash.termSpawn({ side: 'my', command: 'sleep 120' }));
    await expect(page.locator('.terminal-pane .xterm-helper-textarea')).toBeFocused();
    const tab = page.locator('.terminal-tab');
    const menu = page.locator('.terminal-tab-context-menu');
    const entries = menu.locator('button');

    await tab.click({ button: 'right' });
    await expect(entries).toHaveText(['Rename', 'Refresh', 'Close']);
    await settleFocus(page);
    await expect(menu.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expectArrowsWalk(page, entries);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // Only one menu is open at a time, so only one hears the arrows.
    await page.locator('.projects-filter-apps').click();
    await expect(page.locator('.projects-filter-apps-menu')).toBeVisible();
    await tab.click({ button: 'right' });
    await expect(page.locator('.projects-filter-apps-menu')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(page.locator('.terminal-tab-rename')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('New shell moves its highlight by one entry per key press', async () => {
  const agents = ['one', 'two', 'three'].map((id) => ({ id, label: id, command: 'true' }));
  const booted = await bootApp({ extraConfig: { agents } });
  try {
    const page = booted.window;
    const trigger = page.locator('.terminal-tab-dropdown').first();
    const menu = page.locator('.terminal-tab-dropdown-menu');
    const highlighted = menu.locator('li.highlighted');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(highlighted).toHaveText('New shell');
    for (const label of ['one', 'two', 'three', 'New shell']) {
      await page.keyboard.press('ArrowDown');
      await expect(highlighted).toHaveText(label);
    }
    await page.keyboard.press('ArrowUp');
    await expect(highlighted).toHaveText('three');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // The Enter that opened the menu, still down, starts no terminal.
    await page.keyboard.down('Enter');
    await expect(menu).toBeVisible();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await settleFocus(page);
    await expect(menu).toBeVisible();
    await expect(page.locator('.terminal-tab')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});
