import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sendMenu } from './fixtures/electron-app';
import { bootTerminals, expectTypingReaches, repaintsSettled, tab } from './fixtures/terminal-tabs';

/** The terminal strip and the dividers without a mouse, and the two faults of the mouse on
 *  a tab. Real key presses only. */

/** Set it to a folder to get a picture of each focused control in both themes. */
const picturesDir = process.env.CONDASH_TERMINAL_PICTURES;

const column = (page: Page, index: number) => page.locator('.terminal-column').nth(index);
const terminalButton = (page: Page) => page.getByRole('button', { name: 'Terminal', exact: true });
const spawnButton = (page: Page) => page.locator('.terminal-tab-dropdown').first();
const findButton = (page: Page) => page.locator('[data-label="find"]').first();
const findBar = (page: Page) => page.locator('.terminal-search-bar');
const nameField = (page: Page) => page.locator('.terminal-tab-rename');
const shell = (page: Page, id: string) => page.locator(`#terminal-${id} .xterm-helper-textarea`);
const entry = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const order = (strip: Locator) =>
  strip
    .locator('.terminal-tab')
    .evaluateAll((tabs) => tabs.map((element) => (element as HTMLElement).dataset.sid));

/** Hold a key down: the first press, then the repeats that a keyboard sends. */
async function hold(page: Page, key: string): Promise<void> {
  for (let presses = 0; presses < 4; presses++) await page.keyboard.down(key);
  await page.keyboard.up(key);
}

/** Go to the tabs with Tab, from the button before them. */
async function focusStrip(page: Page): Promise<void> {
  await terminalButton(page).focus();
  await page.keyboard.press('Tab');
}

/** Press Tab until `control` has the focus. */
async function tabTo(page: Page, control: Locator): Promise<void> {
  await expect(control).toHaveCount(1);
  for (let presses = 0; presses < 80; presses++) {
    await page.keyboard.press('Tab');
    if (await control.evaluate((element) => element === document.activeElement)) return;
  }
  await expect(control).toBeFocused();
}

/** Choose an entry of the menu of the focused tab, with the keyboard. */
async function chooseFromMenu(page: Page, name: string): Promise<void> {
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem').first()).toBeFocused();
  for (let presses = 0; presses < 12; presses++) {
    if (await entry(page, name).evaluate((button) => button === document.activeElement)) break;
    await page.keyboard.press('ArrowDown');
  }
  await expect(entry(page, name)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toHaveCount(0);
}

for (const from of ['the terminal', 'Find', 'the divider'] as const) {
  test(`hiding the terminal from ${from} gives the focus to its button`, async () => {
    const { booted, ids } = await bootTerminals(1);
    const { window: page } = booted;
    try {
      if (from === 'Find') await findButton(page).click();
      else if (from === 'the divider') await page.locator('.terminal-pane-resize').focus();
      else await shell(page, ids[0]).focus();
      await page.keyboard.press('Control+`');
      await expect(terminalButton(page)).toBeFocused();
      await expect(findBar(page)).toBeHidden();
      await page.waitForTimeout(500);
      await expect(terminalButton(page)).toBeFocused();
      await page.keyboard.press('Enter');
      await expectTypingReaches(page, ids[0], ids);
    } finally {
      await booted.cleanup();
    }
  });
}

test('hiding the terminal leaves alone a focus that is elsewhere', async () => {
  const { booted } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    const field = page.locator('.pane-projects input[type="text"]').first();
    await field.focus();
    await page.keyboard.press('Control+`');
    await expect(page.locator('.terminal-pane')).toHaveClass(/closed/);
    await expect(field).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('beside a window, hiding the terminal gives the focus to the window', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    await sendMenu(booted.app, 'open-settings');
    await expect(page.locator('.settings-search')).toBeFocused();
    await page.keyboard.press('Control+`');
    await expect(shell(page, ids[0])).toBeFocused();
    await page.keyboard.press('Control+`');
    await expect(page.locator('.settings-modal :focus')).toHaveCount(1);
  } finally {
    await booted.cleanup();
  }
});

test('the tabs are one Tab stop, with the arrows between them', async () => {
  const { booted, ids } = await bootTerminals(3);
  const { window: page } = booted;
  try {
    const [first, second, third] = ids;
    await focusStrip(page);
    await expect(tab(page, third)).toBeFocused();
    await expect(tab(page, third)).toHaveCSS('outline-width', '2px');
    await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-sid', third);
    for (const [key, id] of [
      ['ArrowRight', first],
      ['ArrowLeft', third],
      ['Home', first],
      ['ArrowRight', second],
      ['End', third],
      ['Home', first],
    ]) {
      await page.keyboard.press(key);
      await expect(tab(page, id)).toBeFocused();
    }
    // The arrows choose no tab, and Tab leaves the strip from any of them.
    await expect(tab(page, third)).toHaveClass(/active/);
    await page.keyboard.press('Tab');
    await expect(spawnButton(page)).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(tab(page, third)).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(terminalButton(page)).toBeFocused();

    for (const [key, id] of [
      ['Enter', first],
      ['Space', second],
    ]) {
      await focusStrip(page);
      await page.keyboard.press('Home');
      if (id === second) await page.keyboard.press('ArrowRight');
      // Held down, it reaches no shell.
      await hold(page, key);
      await expect(tab(page, id)).toHaveClass(/active/);
      await expectTypingReaches(page, id, [id]);
      await page.keyboard.press('Control+C');
      const output = await page.evaluate(
        async (sid) => (await window.condash.termAttach(sid))!.output,
        id,
      );
      expect(output.trimStart()).toBe(output);
    }
  } finally {
    await booted.cleanup();
  }
});

test('the mouse never leaves the focus on a tab', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await tab(page, ids[0]).click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(tab(page, ids[0])).not.toBeFocused();
    await page.keyboard.press('Escape');
    await tab(page, ids[0]).click();
    await expectTypingReaches(page, ids[0], ids);
  } finally {
    await booted.cleanup();
  }
});

test('a rename started from a tab returns to it', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    const first = tab(page, ids[0]);
    const label = first.locator('.terminal-tab-label');
    await focusStrip(page);
    await page.keyboard.press('Home');
    for (const [start, key, name] of [
      ['F2', 'Enter', 'one'],
      ['F2', 'Escape', 'one'],
      ['the menu', 'Enter', 'two'],
    ]) {
      if (start === 'F2') await page.keyboard.press('F2');
      else await chooseFromMenu(page, 'Rename');
      await expect(nameField(page)).toBeFocused();
      await page.keyboard.type(key === 'Escape' ? 'dropped' : name);
      // Still down, it does not select the tab.
      await hold(page, key);
      await expect(label).toHaveText(name);
      await expect(first).toBeFocused();
      await page.waitForTimeout(300);
      await expect(first).toBeFocused();
      await expect(tab(page, ids[1])).toHaveClass(/active/);
    }
    await expect(first).toHaveAccessibleName('two');
  } finally {
    await booted.cleanup();
  }
});

test('the menu of a tab moves it, and the focus follows it', async () => {
  const { booted, ids } = await bootTerminals(3);
  const { window: page } = booted;
  try {
    const [first, second, third] = ids;
    const isMoved = async (id: string, left: string[], right: string[] = []) => {
      await expect.poll(() => order(column(page, 0))).toEqual(left);
      if (right.length > 0) await expect.poll(() => order(column(page, 1))).toEqual(right);
      await expect(page.locator('.terminal-column')).toHaveCount(right.length > 0 ? 2 : 1);
      await repaintsSettled(page);
      await expect(tab(page, id)).toBeFocused();
      await expect(tab(page, id)).toHaveClass(/active/);
    };
    await focusStrip(page);
    await page.keyboard.press('Shift+F10');
    await expect(entry(page, 'Move left')).toBeVisible();
    await expect(entry(page, 'Move right')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(tab(page, third)).toBeFocused();

    await chooseFromMenu(page, 'Move left');
    await isMoved(third, [first, third, second]);
    await chooseFromMenu(page, 'Move left');
    await isMoved(third, [third, first, second]);
    await chooseFromMenu(page, 'Move right');
    await isMoved(third, [first, third, second]);

    await chooseFromMenu(page, 'Move to the right column');
    await isMoved(third, [first, second], [third]);
    // The column it left shows another terminal.
    await expect(column(page, 0).locator('.terminal-tab.active')).toHaveCount(1);
    await expect(column(page, 0).locator('.xterm-screen')).toBeVisible();
    await page.keyboard.press('Shift+F10');
    await expect(entry(page, 'Move left')).toHaveCount(0);
    await expect(entry(page, 'Move right')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await expectTypingReaches(page, third, ids);

    await tab(page, third).focus();
    await chooseFromMenu(page, 'Move to the left column');
    await isMoved(third, [first, second, third]);
  } finally {
    await booted.cleanup();
  }
});

test('the only tab has no move in its menu, and one moved with the mouse gets the keys', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    await tab(page, ids[0]).click({ button: 'right' });
    await expect(entry(page, 'Close')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /^Move/ })).toHaveCount(0);
    await page.keyboard.press('Escape');

    const { id } = await page.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: 'cat' }),
    );
    await expect(tab(page, id)).toHaveClass(/active/);
    await tab(page, ids[0]).click({ button: 'right' });
    await entry(page, 'Move to the right column').click();
    await expect.poll(() => order(column(page, 1))).toEqual([ids[0]]);
    await expectTypingReaches(page, ids[0], [...ids, id]);
  } finally {
    await booted.cleanup();
  }
});

test('Close from the keyboard goes to the next tab, then to New shell', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await focusStrip(page);
    await page.keyboard.press('Home');
    await chooseFromMenu(page, 'Close');
    await expect(page.locator('.terminal-tab')).toHaveCount(1);
    await expect(tab(page, ids[1])).toBeFocused();
    await chooseFromMenu(page, 'Close');
    await expect(page.locator('.terminal-tab')).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(spawnButton(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('Close on the last tab of the right column goes to the left one', async () => {
  const { booted, ids } = await bootTerminals(3);
  const { window: page } = booted;
  try {
    const [first, second, third] = ids;
    await tab(page, third).focus();
    await chooseFromMenu(page, 'Move to the right column');
    await tab(page, second).click();
    await tab(page, third).focus();
    await chooseFromMenu(page, 'Close');
    await expect(page.locator('.terminal-column')).toHaveCount(1);
    await repaintsSettled(page);
    await page.waitForTimeout(300);
    await expect(tab(page, second)).toBeFocused();
    await expect(tab(page, second)).toHaveClass(/active/);

    // With no tab at all on the left, New shell is what is left.
    await chooseFromMenu(page, 'Move to the right column');
    await tab(page, first).focus();
    await chooseFromMenu(page, 'Close');
    await expect(tab(page, first)).toHaveCount(0);
    await expect(spawnButton(page)).toBeFocused();
    await tab(page, second).focus();
    await chooseFromMenu(page, 'Close');
    await expect(page.locator('.terminal-tab')).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(spawnButton(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

for (const shown of [true, false]) {
  const place = shown ? 'the terminal' : 'its tab when the terminal is hidden';
  test(`Refresh and Restart from the menu of a tab give the focus to ${place}`, async () => {
    const { booted, ids } = await bootTerminals(2);
    const { window: page } = booted;
    try {
      if (!shown) await page.keyboard.press('Control+`');
      await tab(page, ids[0]).focus();
      await chooseFromMenu(page, 'Refresh');
      await page.waitForTimeout(500);
      await expect(shown ? shell(page, ids[0]) : tab(page, ids[0])).toBeFocused();

      const { id } = await page.evaluate(() =>
        window.condash.termSpawn({ side: 'my', command: 'exit 3' }),
      );
      await expect(tab(page, id).locator('.terminal-tab-death')).toBeVisible();
      await tab(page, id).focus();
      await chooseFromMenu(page, 'Restart');
      await expect(tab(page, id)).toHaveCount(0);
      await page.waitForTimeout(500);
      const restarted = (await order(column(page, 0))).at(-1)!;
      expect(ids).not.toContain(restarted);
      await expect(shown ? shell(page, restarted) : tab(page, restarted)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('a session that failed starts again from the menu of its tab', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    const { id } = await page.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: 'exit 3' }),
    );
    await expect(tab(page, id).locator('.terminal-tab-death')).toBeVisible();
    await tab(page, id).focus();
    await expect(tab(page, id)).toHaveAccessibleName(/3/);
    await chooseFromMenu(page, 'Restart');
    await expect(tab(page, id)).toHaveCount(0);
    await expect(page.locator('.terminal-tab')).toHaveCount(ids.length + 1);
  } finally {
    await booted.cleanup();
  }
});

test('Escape closes Find from each of its buttons', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    for (const name of ['Previous match', 'Next match', 'Close find']) {
      await findButton(page).click();
      await findBar(page).getByRole('button', { name }).focus();
      await page.keyboard.press('Escape');
      await expect(findBar(page)).toHaveCount(0);
      await expect(shell(page, ids[0])).toBeFocused();
    }
    // Beside a window, it closes Find and not the window.
    await sendMenu(booted.app, 'open-settings');
    await expect(page.locator('.settings-search')).toBeFocused();
    await page.keyboard.press('Control+`');
    await findButton(page).click();
    await findBar(page).getByRole('button', { name: 'Next match' }).focus();
    await page.keyboard.press('Escape');
    await expect(findBar(page)).toHaveCount(0);
    await expect(page.locator('.settings-modal')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('a double-click on the right end of a tab renames it', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    // The memory figure comes late and moves the button.
    await expect(tab(page, ids[0]).locator('.terminal-tab-mem')).toBeVisible();
    const box = (await tab(page, ids[0]).locator('.terminal-tab-refresh').boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.dblclick(x, y);
    await expect(nameField(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await repaintsSettled(page);

    // On the selected tab, the button is there to be pressed.
    const repaints = () => page.evaluate(() => window.__condashRefreshLog?.length ?? 0);
    const before = await repaints();
    await page.mouse.move(x, y + 100);
    await page.waitForTimeout(600);
    await page.mouse.dblclick(x, y);
    await expect.poll(repaints).toBeGreaterThan(before);
    await expect(nameField(page)).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a tab keeps its width when it is selected, whatever the font', async () => {
  // The memory figures widen the tabs when they come.
  const { booted, ids } = await bootTerminals(2, { memory: { enabled: false } });
  const { window: page } = booted;
  try {
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--ui-font-terminal', 'sans-serif'),
    );
    const width = async (id: string) => (await tab(page, id).boundingBox())!.width;
    const label = tab(page, ids[0]).locator('.terminal-tab-label');
    await tab(page, ids[0]).locator('.terminal-tab-label').dblclick();
    await page.keyboard.type('Wide name of a tab');
    await page.keyboard.press('Enter');
    await expect(label).toHaveText('Wide name of a tab');
    await expect(label).toHaveCSS('font-weight', '700');
    const selected = await width(ids[0]);
    await tab(page, ids[1]).click();
    await expect(label).toHaveCSS('font-weight', '500');
    expect(await width(ids[0])).toBeCloseTo(selected, 1);
  } finally {
    await booted.cleanup();
  }
});

test('the dividers of the terminal move with the arrows', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    const height = page.getByRole('separator', { name: 'Height of the terminal' });
    const paneHeight = async () => (await page.locator('.terminal-pane').boundingBox())!.height;
    const value = async (divider: Locator) => Number(await divider.getAttribute('aria-valuenow'));
    const before = await paneHeight();
    await height.focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect.poll(paneHeight).toBeCloseTo(before + 40, 0);
    expect(await value(height)).toBe(Math.round(before + 40));
    await page.keyboard.press('ArrowDown');
    await expect.poll(paneHeight).toBeCloseTo(before + 20, 0);
    await expect(height).toBeFocused();
    for (let presses = 0; presses < 60; presses++) await page.keyboard.press('ArrowDown');
    expect(await value(height)).toBe(Number(await height.getAttribute('aria-valuemin')));

    await tab(page, ids[1]).focus();
    await chooseFromMenu(page, 'Move to the right column');
    const width = page.getByRole('separator', { name: 'Width of the left terminal column' });
    const leftWidth = async () => (await column(page, 0).boundingBox())!.width;
    const wide = await leftWidth();
    await width.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(leftWidth).toBeCloseTo(wide - 20, 0);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(leftWidth).toBeCloseTo(wide + 20, 0);
    await expect(width).toBeFocused();

    // Kept after a reload.
    await page.waitForTimeout(400);
    const [savedHeight, savedWidth] = [await paneHeight(), await leftWidth()];
    await page.reload();
    await expect.poll(leftWidth).toBeCloseTo(savedWidth, 0);
    await expect.poll(paneHeight).toBeCloseTo(savedHeight, 0);
  } finally {
    await booted.cleanup();
  }
});

test('from a shell, Tab reaches the right column and both dividers', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    const [first, second] = ids;
    await tab(page, second).focus();
    await chooseFromMenu(page, 'Move to the right column');
    await page.keyboard.press('Enter');
    await expect(shell(page, second)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(shell(page, second)).toBeFocused();

    // The width and the tabs, once the terminal is hidden.
    await page.keyboard.press('Control+`');
    await expect(terminalButton(page)).toBeFocused();
    await tabTo(page, tab(page, first));
    const leftWidth = async () => (await column(page, 0).boundingBox())!.width;
    const width = await leftWidth();
    await tabTo(page, page.getByRole('separator', { name: 'Width of the left terminal column' }));
    await page.keyboard.press('ArrowRight');
    await expect.poll(leftWidth).toBeCloseTo(width + 20, 0);
    await tabTo(page, tab(page, second));
    await page.keyboard.press('Enter');
    await expect(shell(page, second)).toBeFocused();

    // The height, through Find.
    const paneHeight = async () => (await page.locator('.terminal-pane').boundingBox())!.height;
    await repaintsSettled(page);
    const height = await paneHeight();
    await page.keyboard.press('Control+f');
    await expect(page.locator('.terminal-search-input')).toBeFocused();
    await tabTo(page, page.getByRole('separator', { name: 'Height of the terminal' }));
    await page.keyboard.press('ArrowUp');
    await expect.poll(paneHeight).toBeCloseTo(height + 20, 0);
  } finally {
    await booted.cleanup();
  }
});

test('a tab dropped before another one lands there', async () => {
  // The memory figures widen the tabs when they come: the press would be on another tab.
  const { booted, ids } = await bootTerminals(3, { memory: { enabled: false } });
  const { window: page } = booted;
  try {
    const [first, second, third] = ids;
    const drop = async (id: string, on: string) => {
      const from = (await tab(page, id).boundingBox())!;
      const to = (await tab(page, on).boundingBox())!;
      await page.mouse.move(from.x + 15, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 25, from.y + from.height / 2, { steps: 3 });
      await page.mouse.move(to.x + 15, to.y + to.height / 2, { steps: 5 });
      await page.mouse.up();
      await expect(page.locator('.dragging')).toHaveCount(0);
    };
    await drop(third, first);
    await expect.poll(() => order(column(page, 0))).toEqual([third, first, second]);
    await expectTypingReaches(page, third, ids);
    // On itself, it stays.
    await drop(first, first);
    await page.waitForTimeout(300);
    expect(await order(column(page, 0))).toEqual([third, first, second]);
  } finally {
    await booted.cleanup();
  }
});

for (const theme of ['light', 'dark']) {
  test(`pictures of the focused terminal controls, ${theme}`, async () => {
    test.skip(!picturesDir, 'only with CONDASH_TERMINAL_PICTURES');
    const { booted, ids } = await bootTerminals(3);
    const { window: page } = booted;
    try {
      await mkdir(picturesDir!, { recursive: true });
      await page.evaluate((kind) => {
        document.documentElement.dataset.theme = kind;
        document.documentElement.dataset.themeKind = kind;
      }, theme);
      const shoot = (name: string) =>
        page
          .locator('.terminal-pane')
          .screenshot({ path: join(picturesDir!, `${name}-${theme}.png`) });
      await focusStrip(page);
      await page.keyboard.press('Home');
      await shoot('tab');
      await page.keyboard.press('Shift+F10');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.screenshot({ path: join(picturesDir!, `menu-${theme}.png`) });
      await page.keyboard.press('Escape');
      await chooseFromMenu(page, 'Move to the right column');
      await expect(tab(page, ids[0])).toBeFocused();
      await page.locator('.terminal-splitter').focus();
      await page.keyboard.press('ArrowRight');
      await shoot('columns');
      await page.locator('.terminal-pane-resize').focus();
      await page.keyboard.press('ArrowUp');
      await shoot('height');
      await shell(page, ids[0]).focus();
      await page.keyboard.press('Control+`');
      await shoot('closed');
    } finally {
      await booted.cleanup();
    }
  });
}
