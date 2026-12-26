import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/** The right-click menu of the project cards: every entry, with the mouse and with
 *  the keyboard, and what has the focus afterwards. */

const SAMPLE = '2026-04-26-sample';
const ALPHA = '2026-04-20-alpha';

const readmeOf = (root: string, slug: string): string =>
  join(root, 'projects', '2026-04', slug, 'README.md');

async function seedAlpha(root: string): Promise<void> {
  await mkdir(join(root, 'projects', '2026-04', ALPHA), { recursive: true });
  await writeFile(
    readmeOf(root, ALPHA),
    `---\ndate: 2026-04-20\nkind: project\nstatus: now\n---\n\n# Alpha project\n`,
    'utf8',
  );
}

const boot = () =>
  bootApp({
    prepare: seedAlpha,
    globalConfig: { layout: { projects: true, working: 'code', terminal: true } },
    extraConfig: {
      terminal: {
        projectActions: [
          { label: 'Review', template: 'echo review {shortSlug}', submit: true },
          { label: 'Plan', template: 'echo plan {shortSlug}' },
        ],
      },
    },
  });

const cardOf = (page: Page, title: string): Locator =>
  page.locator('article.row', { hasText: title });
const menuOf = (page: Page): Locator => page.locator('.card-menu');

async function openTab(page: Page, command = 'cat'): Promise<string> {
  const { id } = await page.evaluate(
    (typed) => window.condash.termSpawn({ side: 'my', command: typed }),
    command,
  );
  const tab = page.locator(`.terminal-tab[data-sid="${id}"]`);
  await expect(tab).toHaveClass(/active/);
  await expect(
    page.locator('.terminal-pane:visible .xterm-helper-textarea').first(),
  ).toBeAttached();
  return id;
}

/** Longer than the frame in which a menu opened with the keyboard takes the focus. */
const settleFocus = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

test('a right-click opens the menu of the card under the pointer, and nothing else', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const menu = menuOf(page);
    const alpha = cardOf(page, 'Alpha project');
    await alpha.click({ button: 'right', position: { x: 120, y: 20 } });
    await expect(menu).toHaveAttribute('aria-label', 'Alpha project');
    await expect(menu.getByRole('menuitem')).toHaveText([
      'Work on',
      'Review⏎',
      'Plan',
      'Link to the focused tab',
      'Copy slug',
      'Copy path',
    ]);
    await expect(menu.getByRole('menuitemradio')).toHaveText([
      'now',
      'review',
      'later',
      'backlog',
      'done',
    ]);
    await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveText('now');
    // Without a terminal tab there is nothing to link to.
    await expect(menu.getByRole('menuitem', { name: 'Link to' })).toBeDisabled();
    const [outer, box] = [(await alpha.boundingBox())!, (await menu.boundingBox())!];
    // Up to the 1px border and the rounding of the pointer position.
    expect(Math.abs(box.x - outer.x - 120)).toBeLessThan(2);
    expect(Math.abs(box.y - outer.y - 20)).toBeLessThan(2);
    await settleFocus(page);
    await expect(menu.locator(':focus')).toHaveCount(0);

    // Another card, also from one of its buttons: one menu, for that card.
    await cardOf(page, 'Sample project').locator('.star-toggle').click({ button: 'right' });
    await expect(menu).toHaveCount(1);
    await expect(menu).toHaveAttribute('aria-label', 'Sample project');
    await expect(cardOf(page, 'Sample project').locator('.star-toggle')).not.toHaveClass(/starred/);

    // A click elsewhere closes it.
    await page.locator('.projects-pane').click({ position: { x: 5, y: 5 } });
    await expect(menu).toHaveCount(0);
    await expect(page.locator('.project-preview')).toHaveCount(0);

    // The menu is drawn outside the pane, and leaves with it.
    await alpha.click({ button: 'right' });
    await expect(menu).toBeVisible();
    await page.getByRole('button', { name: 'Projects', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(alpha).toBeHidden();
    await expect(menu).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('Work on and the configured actions type in the focused tab', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const typed = join(booted.conceptionDir, 'typed.txt');
    await openTab(page, `cat > '${typed}'`);
    const alpha = cardOf(page, 'Alpha project');
    await alpha.click({ button: 'right' });
    await menuOf(page).getByRole('menuitem', { name: 'Work on' }).click();
    await expect(menuOf(page)).toHaveCount(0);
    // It links the tab too, and hands the keyboard to the terminal.
    await expect(alpha.locator('.card-tab.focused')).toHaveCount(1);
    await expect(page.locator('.terminal-pane .xterm-helper-textarea:focus')).toHaveCount(1);

    await alpha.click({ button: 'right' });
    await menuOf(page).getByRole('menuitem', { name: 'Review' }).click();
    // One line: only the second entry submits.
    await expect.poll(() => readFile(typed, 'utf8')).toMatch(/^.*alpha.*echo review alpha\n$/);
    await expect(page.locator('.project-preview')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('the menu links and unlinks the focused tab', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    await openTab(page);
    const alpha = cardOf(page, 'Alpha project');
    await alpha.focus();
    await page.keyboard.press('Shift+F10');
    const link = menuOf(page).getByRole('menuitem', { name: 'Link to the focused tab' });
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(alpha.locator('.card-tab.focused')).toHaveText('shell');
    await expect(alpha).toBeFocused();

    await page.keyboard.press('Shift+F10');
    await expect(menuOf(page)).toBeVisible();
    await expect(link).toHaveCount(0);
    await menuOf(page).getByRole('menuitem', { name: 'Unlink “shell”' }).focus();
    await page.keyboard.press('Enter');
    await expect(alpha.locator('.card-tabs')).toHaveCount(0);
    await expect(alpha).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the menu changes the status, and the focus follows the card', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const status = async () =>
      /^status: (.*)$/m.exec(await readFile(readmeOf(booted.conceptionDir, ALPHA), 'utf8'))?.[1];
    const alpha = cardOf(page, 'Alpha project');
    await alpha.focus();
    await page.keyboard.press('Shift+F10');
    await expect(menuOf(page).getByRole('menuitem', { name: 'Work on' })).toBeFocused();
    // Past Work on, the two actions and `now`.
    for (let presses = 0; presses < 4; presses++) await page.keyboard.press('ArrowDown');
    await expect(menuOf(page).getByRole('menuitemradio', { name: 'review' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menuOf(page)).toHaveCount(0);
    const moved = page.locator('.group-block[data-status="review"] article.row');
    await expect(moved).toHaveText(/Alpha project/);
    await expect(moved).toBeFocused();
    await expect.poll(status).toBe('review');

    await page.keyboard.press('Shift+F10');
    await expect(menuOf(page).getByRole('menuitemradio', { checked: true })).toHaveText('review');
  } finally {
    await booted.cleanup();
  }
});

test('the menu copies the slug and the path', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const clipboard = () => booted.app.evaluate(({ clipboard }) => clipboard.readText());
    const alpha = cardOf(page, 'Alpha project');
    for (const [entry, text, toast] of [
      ['Copy slug', ALPHA, 'Slug copied'],
      ['Copy path', readmeOf(booted.conceptionDir, ALPHA), 'Path copied'],
    ]) {
      await alpha.focus();
      await page.keyboard.press('Shift+F10');
      await menuOf(page).getByRole('menuitem', { name: entry }).focus();
      await page.keyboard.press('Enter');
      await expect.poll(clipboard).toBe(text);
      await expect(page.locator('.toast')).toHaveText(toast);
      await expect(alpha).toBeFocused();
    }
  } finally {
    await booted.cleanup();
  }
});

test('the menu key, Shift+F10 and their context menu event open it from the card and its buttons', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const menu = menuOf(page);
    const alpha = cardOf(page, 'Alpha project');
    // The system may turn the key into an event with no mouse button.
    const asEvent = () =>
      page.evaluate(() =>
        document.activeElement!.dispatchEvent(
          new PointerEvent('contextmenu', { bubbles: true, cancelable: true, button: -1 }),
        ),
      );
    const ways: (() => Promise<unknown>)[] = [
      () => page.keyboard.press('ContextMenu'),
      () => page.keyboard.press('Shift+F10'),
      asEvent,
    ];
    for (const open of ways) {
      for (const from of [alpha, alpha.locator('.star-toggle')]) {
        await from.focus();
        await open();
        await expect(menu.getByRole('menuitem').first()).toBeFocused();
        const [outer, box] = [(await alpha.boundingBox())!, (await menu.boundingBox())!];
        expect(box.x).toBeCloseTo(outer.x + 20, 0);
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(alpha).toBeFocused();
      }
    }

    // Tab closes it, on the card.
    await alpha.focus();
    await page.keyboard.press('Shift+F10');
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(menu).toHaveCount(0);
    await expect(alpha).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('an Enter held down on an entry does not open the card', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const alpha = cardOf(page, 'Alpha project');
    await alpha.focus();
    await page.keyboard.press('Shift+F10');
    await menuOf(page).getByRole('menuitem', { name: 'Copy slug' }).focus();
    await page.keyboard.down('Enter');
    await expect(alpha).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await settleFocus(page);
    await expect(page.locator('.project-preview')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(page.locator('.project-preview:visible')).toHaveCount(1);
  } finally {
    await booted.cleanup();
  }
});

test('the menu closes when its project disappears', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    await cardOf(page, 'Alpha project').click({ button: 'right' });
    await expect(menuOf(page)).toBeVisible();
    await rm(join(booted.conceptionDir, 'projects', '2026-04', ALPHA), { recursive: true });
    await expect(cardOf(page, 'Alpha project')).toHaveCount(0, { timeout: 10_000 });
    await expect(menuOf(page)).toHaveCount(0);
    await expect(cardOf(page, 'Sample project')).toHaveAttribute('data-path', new RegExp(SAMPLE));
  } finally {
    await booted.cleanup();
  }
});

test('a press that opens the menu, as Ctrl+click on macOS, starts no drag', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const alpha = cardOf(page, 'Alpha project');
    const { x, y } = (await alpha.boundingBox())!;
    await page.mouse.move(x + 150, y + 20);
    await page.mouse.down();
    await alpha.dispatchEvent('contextmenu', {
      pointerType: 'mouse',
      clientX: x + 150,
      clientY: y,
    });
    await expect(menuOf(page)).toBeVisible();
    await page.mouse.move(x + 150, y + 60, { steps: 4 });
    await expect(page.locator('body > article.row')).toHaveCount(0);
    await page.mouse.up();
  } finally {
    await booted.cleanup();
  }
});
