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

const writeAlpha = (root: string, status: string): Promise<void> =>
  writeFile(
    readmeOf(root, ALPHA),
    `---\ndate: 2026-04-20\nkind: project\nstatus: ${status}\n---\n\n# Alpha project\n`,
    'utf8',
  );

async function seedAlpha(root: string): Promise<void> {
  await mkdir(join(root, 'projects', '2026-04', ALPHA), { recursive: true });
  await writeAlpha(root, 'now');
}

const boot = (moreActions: { label: string; template: string }[] = []) =>
  bootApp({
    prepare: seedAlpha,
    globalConfig: { layout: { projects: true, working: 'code', terminal: true } },
    extraConfig: {
      terminal: {
        projectActions: [
          { label: 'Review', template: 'echo review {shortSlug}', submit: true },
          { label: 'Plan', template: 'echo plan {shortSlug}' },
          ...moreActions,
        ],
      },
    },
  });

const cardOf = (page: Page, title: string): Locator =>
  page.locator('article.row', { hasText: title });
const menuOf = (page: Page): Locator => page.locator('.card-menu');
const statusesOf = (page: Page): Locator =>
  menuOf(page).getByRole('group', { name: 'Status' }).getByRole('menuitemradio');
const headerOf = (page: Page, status: string): Locator =>
  page.locator(`.group-block[data-status="${status}"] .group-toggle`);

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

/** Opens the menu of the card that has the focus. The first entry takes the focus a
 *  frame later: a test that moves the focus before that loses it. */
const openWithKeyboard = async (page: Page): Promise<void> => {
  await page.keyboard.press('Shift+F10');
  await expect(menuOf(page).getByRole('menuitem').first()).toBeFocused();
};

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
    await expect(statusesOf(page)).toHaveText(['now', 'review', 'later', 'backlog', 'done']);
    await expect(statusesOf(page).and(menu.locator('[aria-checked="true"]'))).toHaveText('now');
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
    await openWithKeyboard(page);
    const link = menuOf(page).getByRole('menuitem', { name: 'Link to the focused tab' });
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(alpha.locator('.card-tab.focused')).toHaveText('shell');
    await expect(alpha).toBeFocused();

    await openWithKeyboard(page);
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
    await expect(statusesOf(page).and(menuOf(page).locator('[aria-checked="true"]'))).toHaveText(
      'review',
    );
  } finally {
    await booted.cleanup();
  }
});

test('a card that goes to a closed section leaves the focus in the list it left', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const closeFromMenu = async (title: string): Promise<void> => {
      await cardOf(page, title).focus();
      await openWithKeyboard(page);
      await menuOf(page).getByRole('menuitemradio', { name: 'done' }).focus();
      await page.keyboard.press('Enter');
      await expect(cardOf(page, title)).toHaveCount(0);
    };
    await closeFromMenu('Sample project');
    await expect(cardOf(page, 'Alpha project')).toBeFocused();
    await closeFromMenu('Alpha project');
    await expect(headerOf(page, 'now')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('Escape finds the card again when its project changed section under the menu', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const alpha = cardOf(page, 'Alpha project');
    const inReview = page.locator('.group-block[data-status="review"] article.row');
    await alpha.focus();
    await page.keyboard.press('Shift+F10');
    await expect(menuOf(page).getByRole('menuitem').first()).toBeFocused();
    await writeAlpha(booted.conceptionDir, 'review');
    await expect(inReview).toHaveText(/Alpha project/, { timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(menuOf(page)).toHaveCount(0);
    await expect(inReview).toBeFocused();

    // To a closed section, with a menu opened with the mouse.
    await alpha.click({ button: 'right' });
    await expect(menuOf(page)).toBeVisible();
    await writeAlpha(booted.conceptionDir, 'done');
    await expect(alpha).toHaveCount(0, { timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(menuOf(page)).toHaveCount(0);
    await expect(headerOf(page, 'review')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a menu taller than the window scrolls, and the arrows bring each entry into view', async () => {
  const actions = Array.from({ length: 30 }, (_, index) => ({
    label: `Action ${index}`,
    template: 'x',
  }));
  const booted = await boot(actions);
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1200, height: 600 });
    await cardOf(page, 'Alpha project').focus();
    await page.keyboard.press('Shift+F10');
    const first = menuOf(page).getByRole('menuitem', { name: 'Work on' });
    const last = menuOf(page).getByRole('menuitem', { name: 'Copy path' });
    await expect(first).toBeFocused();
    await expect(first).toBeInViewport({ ratio: 1 });
    const box = (await menuOf(page).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(600);
    // Squeezed by the height, a divider would vanish.
    for (const divider of await menuOf(page).getByRole('separator').all()) {
      expect(await divider.evaluate((element) => element.clientHeight)).toBe(1);
    }

    await page.keyboard.press('ArrowUp');
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('ArrowDown');
    await expect(first).toBeFocused();
    await expect(first).toBeInViewport({ ratio: 1 });
  } finally {
    await booted.cleanup();
  }
});

test('the menu closes when the list scrolls under it, and only then', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const list = page.locator('.projects-stack');
    const alpha = cardOf(page, 'Alpha project');
    const scrolled = () => list.evaluate((element) => element.scrollTop);
    await page.addStyleTag({
      content: '.projects-stack::after { content: ""; flex: 0 0 2000px; }',
    });
    await alpha.focus();
    await page.keyboard.press('Shift+F10');
    await expect(menuOf(page).getByRole('menuitem').first()).toBeFocused();
    // The app can scroll the list and leave its cards where they are.
    await list.evaluate((element) => element.dispatchEvent(new Event('scroll')));
    await settleFocus(page);
    await expect(menuOf(page)).toBeVisible();

    const { x, y } = (await list.boundingBox())!;
    await page.mouse.move(x + 5, y + 5);
    await page.mouse.wheel(0, 300);
    await expect(menuOf(page)).toHaveCount(0);
    await expect.poll(scrolled).toBe(300);
    await expect(alpha).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('Left and Right move inside the status row', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    const status = (name: string) => menuOf(page).getByRole('menuitemradio', { name });
    await cardOf(page, 'Alpha project').focus();
    await page.keyboard.press('Shift+F10');
    await expect(menuOf(page).getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(menuOf(page).getByRole('menuitem').first()).toBeFocused();
    await status('now').focus();
    for (const [key, name] of [
      ['ArrowLeft', 'now'],
      ['ArrowRight', 'review'],
      ['ArrowRight', 'later'],
      ['ArrowLeft', 'review'],
    ]) {
      await page.keyboard.press(key);
      await expect(status(name)).toBeFocused();
    }
    await status('done').focus();
    await page.keyboard.press('ArrowRight');
    await expect(status('done')).toBeFocused();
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
      await openWithKeyboard(page);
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
    await openWithKeyboard(page);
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

    // A menu that only looks closed would keep the arrows for itself.
    const reached = page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.body.addEventListener('keydown', (event) => resolve(event.key), { once: true });
          setTimeout(() => resolve('nothing'), 3000);
        }),
    );
    await page.keyboard.press('ArrowDown');
    expect(await reached).toBe('ArrowDown');
    await expect(cardOf(page, 'Sample project')).toBeFocused();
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
