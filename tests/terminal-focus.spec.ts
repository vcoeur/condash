import { expect, test, type Page } from '@playwright/test';
import { sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import { openGroup, saveEnded } from './fixtures/settings-window';
import {
  bootTerminals,
  expectTypingReaches,
  moveToRightColumn,
  repaintsSettled,
  tab,
} from './fixtures/terminal-tabs';

/** Who has the focus once a tab, its menu or its name field goes away: what had it before,
 *  else the tab beside, and never a terminal that was not asked for. */

// `repaintsSettled` before a second look at the focus: by then, a terminal that takes it by
// itself has done so.

/** Memory figures come late and change the width of the tabs. */
const STEADY = { memory: { enabled: false } };

const shell = (page: Page, id: string) => page.locator(`#terminal-${id} .xterm-helper-textarea`);
const projectsFilter = (page: Page) => page.locator('.pane-projects input[type="text"]').first();
const terminalButton = (page: Page) => page.getByRole('button', { name: 'Terminal', exact: true });
const newShellButton = (page: Page) => page.locator('.terminal-tab-dropdown').first();
const nameField = (page: Page) => page.locator('.terminal-tab-rename');
const menu = (page: Page) => page.getByRole('menu');
const entry = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });

const output = (page: Page, id: string): Promise<string> =>
  page.evaluate(async (sid) => (await window.condash.termAttach(sid))?.output ?? '', id);

/** Type, and check that no shell hears it: what is written next comes out after it. */
async function expectTypingReachesNoShell(page: Page, ids: string[]): Promise<void> {
  await page.keyboard.type('lost');
  for (const id of ids) {
    await page.evaluate((sid) => window.condash.termWrite(sid, 'after\n'), id);
    await expect.poll(() => output(page, id)).toContain('after');
    expect(await output(page, id)).not.toContain('lost');
  }
}

/** Let the program of a tab end by itself: the end of its input ends `cat`. */
const endProgram = (page: Page, id: string): Promise<void> =>
  page.evaluate((sid) => window.condash.termWrite(sid, '\x04'), id);

async function middleOf(page: Page, id: string): Promise<{ x: number; y: number }> {
  const box = (await tab(page, id).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Press a tab and move until it is dragged. Near its left edge: its menu opens at the middle. */
async function startDrag(page: Page, id: string): Promise<{ x: number; y: number }> {
  const box = (await tab(page, id).boundingBox())!;
  const x = box.x + 10;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y, { steps: 5 });
  await expect(tab(page, id)).toHaveClass(/dragging/);
  return { x, y };
}

async function openMenuWithMouse(page: Page, id: string): Promise<void> {
  await tab(page, id).click({ button: 'right' });
  await expect(page.locator(`[role="menu"][data-sid="${id}"]`)).toBeVisible();
  await expect(menu(page)).toHaveCount(1);
}

async function openMenuWithKeyboard(page: Page, id: string): Promise<void> {
  await tab(page, id).focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page).locator(':focus')).toHaveCount(1);
}

/** A press on a tab that asks for nothing. */
const PRESSES: Record<string, (page: Page, id: string) => Promise<void>> = {
  'a tab dropped outside': async (page, id) => {
    const { x, y } = await startDrag(page, id);
    await page.mouse.move(x, y - 200, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('.dragging')).toHaveCount(0);
  },
  'a tab dropped on itself': async (page, id) => {
    await startDrag(page, id);
    await page.mouse.up();
    await expect(page.locator('.dragging')).toHaveCount(0);
  },
  'a middle click on a tab': (page, id) => tab(page, id).click({ button: 'middle' }),
  'a right click then Escape': async (page, id) => {
    await openMenuWithMouse(page, id);
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
  },
};

for (const [name, press] of Object.entries(PRESSES)) {
  test(`${name} leaves the focus where it was`, async () => {
    const { booted, ids } = await bootTerminals(2, STEADY);
    const { window: page } = booted;
    try {
      await expect(shell(page, ids[1])).toBeFocused();
      await press(page, ids[0]);
      await expect(shell(page, ids[1])).toBeFocused();
      await expectTypingReaches(page, ids[1], ids);

      await projectsFilter(page).focus();
      await press(page, ids[0]);
      await expect(projectsFilter(page)).toBeFocused();
      await repaintsSettled(page);
      await expect(projectsFilter(page)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('keys typed while the menu of a tab is open reach no shell', async () => {
  const { booted, ids } = await bootTerminals(2, STEADY);
  const { window: page } = booted;
  try {
    // The repaint of the chosen tab ends with the menu open.
    await tab(page, ids[0]).click();
    await tab(page, ids[1]).click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    await repaintsSettled(page);
    await page.keyboard.type('lost');
    await page.keyboard.press('Escape');
    await expectTypingReaches(page, ids[0], ids);
    expect(await output(page, ids[0])).not.toContain('lost');
  } finally {
    await booted.cleanup();
  }
});

test('Close from the menu, with the mouse, leaves the focus in the field that had it', async () => {
  const { booted, ids } = await bootTerminals(2, STEADY);
  const { window: page } = booted;
  try {
    await projectsFilter(page).focus();
    await tab(page, ids[1]).click({ button: 'right' });
    await entry(page, 'Close').click();
    await expect(page.locator('.terminal-tab')).toHaveCount(1);
    await repaintsSettled(page);
    await expect(projectsFilter(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('Close from the menu, with the mouse, leaves the focus on another tab that had it', async () => {
  const { booted, ids } = await bootTerminals(3, STEADY);
  const { window: page } = booted;
  try {
    const [first, second, third] = ids;
    await tab(page, second).focus();
    await openMenuWithMouse(page, first);
    await entry(page, 'Close').click();
    await expect(tab(page, first)).toHaveCount(0);
    await repaintsSettled(page);
    await expect(tab(page, second)).toBeFocused();
    await expectTypingReachesNoShell(page, [second, third]);
  } finally {
    await booted.cleanup();
  }
});

test('Close from the menu, with the mouse, leaves the focus on the Terminal button of a hidden terminal', async () => {
  const { booted, ids } = await bootTerminals(2, STEADY);
  const { window: page } = booted;
  try {
    await page.keyboard.press('Control+`');
    await expect(terminalButton(page)).toBeFocused();
    await openMenuWithMouse(page, ids[0]);
    await entry(page, 'Close').click();
    await expect(tab(page, ids[0])).toHaveCount(0);
    await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
    await repaintsSettled(page);
    await expect(terminalButton(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a right click on a tab of the other column keeps what had the focus before the first', async () => {
  const { booted, ids } = await bootTerminals(2, STEADY);
  const { window: page } = booted;
  try {
    const [left, right] = ids;
    await moveToRightColumn(page, right);
    for (const [first, second] of [
      [left, right],
      [right, left],
    ]) {
      await projectsFilter(page).focus();
      await openMenuWithMouse(page, first);
      await openMenuWithMouse(page, second);
      await page.keyboard.press('Escape');
      await expect(menu(page)).toHaveCount(0);
      await expect(projectsFilter(page)).toBeFocused();

      await openMenuWithKeyboard(page, first);
      await openMenuWithMouse(page, second);
      await page.keyboard.press('Escape');
      await expect(tab(page, first)).toBeFocused();
    }
  } finally {
    await booted.cleanup();
  }
});

test('a drag closes the menu of a tab, and a drop outside gives the focus back', async () => {
  const { booted, ids } = await bootTerminals(3, STEADY);
  const { window: page } = booted;
  try {
    const [first, , third] = ids;
    await projectsFilter(page).focus();
    await openMenuWithMouse(page, third);
    const { x, y } = await startDrag(page, third);
    await expect(menu(page)).toHaveCount(0);
    await page.mouse.move(x, y - 200, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('.dragging')).toHaveCount(0);
    await expect(projectsFilter(page)).toBeFocused();

    await openMenuWithMouse(page, third);
    await startDrag(page, third);
    const target = await middleOf(page, first);
    await page.mouse.move(target.x, target.y, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('.terminal-tab').first()).toHaveAttribute('data-sid', third);
    await expect(menu(page)).toHaveCount(0);
    await expectTypingReaches(page, third, ids);

    await openMenuWithMouse(page, first);
    await startDrag(page, first);
    const zone = (await page.locator('.terminal-split-dropzone').boundingBox())!;
    await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('.terminal-column')).toHaveCount(2);
    await expect(shell(page, first)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a click that ends a rename reaches the tab under the pointer', async () => {
  const { booted, ids } = await bootTerminals(3, STEADY);
  const { window: page } = booted;
  try {
    const [first, second, third] = ids;
    for (const [button, name] of [
      ['left', 'a'],
      ['right', 'b'],
    ] as const) {
      await tab(page, first).locator('.terminal-tab-label').dblclick();
      await repaintsSettled(page);
      await expect(nameField(page)).toBeFocused();
      await page.keyboard.type(name);
      const before = await middleOf(page, second);
      await page.mouse.click(before.x, before.y, { button });
      await expect(nameField(page)).toHaveCount(0);
      await expect(tab(page, first).locator('.terminal-tab-label')).toHaveText(name);
      // The click was one that the end of the rename could misplace.
      expect((await middleOf(page, second)).x).toBeLessThan(before.x - 30);
      if (button === 'left') {
        await expect(tab(page, second)).toHaveClass(/active/);
        await expectTypingReaches(page, second, ids);
      } else {
        await entry(page, 'Close').click();
        await expect(tab(page, second)).toHaveCount(0);
        await expectTypingReaches(page, first, [first, third]);
      }
    }
  } finally {
    await booted.cleanup();
  }
});

for (const from of ['the mouse', 'the keyboard']) {
  test(`hiding the terminal closes the menu of a tab opened with ${from}`, async () => {
    const { booted, ids } = await bootTerminals(1, STEADY);
    const { window: page } = booted;
    try {
      if (from === 'the mouse') await tab(page, ids[0]).click({ button: 'right' });
      else await openMenuWithKeyboard(page, ids[0]);
      await expect(menu(page)).toBeVisible();
      await page.keyboard.press('Control+`');
      await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
      await expect(menu(page)).toHaveCount(0);
      // The tabs stay on screen: the focus can go back to the one that opened its menu.
      await expect(from === 'the mouse' ? terminalButton(page) : tab(page, ids[0])).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('a window that hides the terminal closes the menu of a tab', async () => {
  const { booted, ids } = await bootTerminals(1, STEADY);
  const { window: page } = booted;
  try {
    await tab(page, ids[0]).click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    await sendMenu(booted.app, 'open-settings');
    await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator('.settings-search')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('beside a window, Escape in the menu of a tab gives the focus back to what had it', async () => {
  const { booted, ids } = await bootTerminals(2, STEADY);
  const { window: page } = booted;
  try {
    const search = page.locator('.settings-search');
    await sendMenu(booted.app, 'open-settings');
    await expect(search).toBeFocused();
    await page.keyboard.press('Control+`');
    await expect(shell(page, ids[1])).toBeFocused();
    await PRESSES['a right click then Escape'](page, ids[0]);
    await expect(shell(page, ids[1])).toBeFocused();
    await expectTypingReaches(page, ids[1], ids);

    // A terminal never takes the focus from the window.
    await search.focus();
    await PRESSES['a right click then Escape'](page, ids[0]);
    await expect(search).toBeFocused();
    await repaintsSettled(page);
    await expect(search).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a menu of a tab closed long ago does not take the focus when the terminal hides', async () => {
  const { booted, ids } = await bootTerminals(1, STEADY);
  const { window: page } = booted;
  try {
    await openMenuWithKeyboard(page, ids[0]);
    await page.keyboard.press('Escape');
    await expect(tab(page, ids[0])).toBeFocused();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press('Control+`');
    await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
    await repaintsSettled(page);
    await expect(tab(page, ids[0])).not.toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

const lastColumnTab = (page: Page, id: string) =>
  page.locator('.terminal-column').last().locator(`.terminal-tab[data-sid="${id}"]`);

/** What asks for the terminal with the mouse on the first of three tabs, and leaves it hidden. */
const ASKED_WHILE_HIDDEN: Record<string, (page: Page, id: string) => Promise<void>> = {
  Refresh: async (page, id) => {
    await openMenuWithMouse(page, id);
    await entry(page, 'Refresh').click();
    await expect(tab(page, id)).toHaveClass(/active/);
  },
  'Move right': async (page, id) => {
    await openMenuWithMouse(page, id);
    await entry(page, 'Move right').click();
    await expect(page.locator('.terminal-tab').nth(1)).toHaveAttribute('data-sid', id);
  },
  'Move to the right column': async (page, id) => {
    await openMenuWithMouse(page, id);
    await entry(page, 'Move to the right column').click();
    await expect(page.locator('.terminal-column')).toHaveCount(2);
    await expect(lastColumnTab(page, id)).toHaveCount(1);
  },
  Restart: async (page) => {
    const count = (await page.locator('.terminal-tab').count()) + 1;
    const { id } = await page.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: 'exit 3' }),
    );
    await expect(tab(page, id).locator('.terminal-tab-death')).toBeVisible();
    await openMenuWithMouse(page, id);
    await entry(page, 'Restart').click();
    await expect(tab(page, id)).toHaveCount(0);
    await expect(page.locator('.terminal-tab')).toHaveCount(count);
  },
  'a drop before another tab': async (page, id) => {
    const target = page.locator('.terminal-tab').last();
    const targetId = (await target.getAttribute('data-sid'))!;
    await startDrag(page, id);
    const { x, y } = await middleOf(page, targetId);
    await page.mouse.move(x, y, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('.terminal-tab').nth(1)).toHaveAttribute('data-sid', id);
  },
};

for (const [name, ask] of Object.entries(ASKED_WHILE_HIDDEN)) {
  test(`${name}, with the mouse and the terminal hidden, gives the focus back to what had it`, async () => {
    const { booted } = await bootTerminals(3, STEADY);
    const { window: page } = booted;
    try {
      await page.keyboard.press('Control+`');
      await expect(terminalButton(page)).toBeFocused();
      for (const before of [terminalButton(page), projectsFilter(page)]) {
        await before.focus();
        await ask(page, (await page.locator('.terminal-tab').first().getAttribute('data-sid'))!);
        await repaintsSettled(page);
        await expect(before).toBeFocused();
        await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
      }
    } finally {
      await booted.cleanup();
    }
  });
}

test('a tab that had the focus keeps it when the mouse moves it, the terminal hidden', async () => {
  const { booted, ids } = await bootTerminals(3, STEADY);
  const { window: page } = booted;
  try {
    await page.keyboard.press('Control+`');
    await tab(page, ids[0]).focus();
    await ASKED_WHILE_HIDDEN['Move right'](page, ids[0]);
    await repaintsSettled(page);
    await expect(tab(page, ids[0])).toBeFocused();
    // The other column draws the tab anew.
    await ASKED_WHILE_HIDDEN['Move to the right column'](page, ids[0]);
    await repaintsSettled(page);
    await expect(terminalButton(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the last tab that ends by itself gives the focus to New shell', async () => {
  const { booted, ids } = await bootTerminals(1, STEADY);
  const { window: page } = booted;
  try {
    await expect(shell(page, ids[0])).toBeFocused();
    await page.keyboard.press('Control+d');
    await expect(page.locator('.terminal-tab')).toHaveCount(0);
    await expect(newShellButton(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

/** What can have the focus in the strip while the program of its tab ends. */
const IN_THE_STRIP: Record<string, (page: Page, id: string) => Promise<void>> = {
  'its tab': (page, id) => tab(page, id).focus(),
  'its menu': openMenuWithKeyboard,
  'its name field': async (page, id) => {
    await tab(page, id).focus();
    await page.keyboard.press('F2');
    await expect(nameField(page)).toBeFocused();
  },
};

for (const [name, focus] of Object.entries(IN_THE_STRIP)) {
  test(`a program that ends with the focus on ${name} gives it to the next tab`, async () => {
    const { booted, ids } = await bootTerminals(3, STEADY);
    const { window: page } = booted;
    try {
      const [first, second, third] = ids;
      await focus(page, first);
      await endProgram(page, first);
      await expect(tab(page, first)).toHaveCount(0);
      await expect(menu(page)).toHaveCount(0);
      await expect(tab(page, second)).toBeFocused();
      await repaintsSettled(page);
      await expect(tab(page, second)).toBeFocused();
      await expect(tab(page, third)).toHaveClass(/active/);
      await expectTypingReachesNoShell(page, [second, third]);

      await tab(page, third).focus();
      await endProgram(page, third);
      await expect(tab(page, second)).toBeFocused();
      await endProgram(page, second);
      await expect(page.locator('.terminal-tab')).toHaveCount(0);
      await expect(newShellButton(page)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('Close from the keyboard never goes to a tab that is closing too', async () => {
  const { booted, ids } = await bootTerminals(3, STEADY);
  const { window: page } = booted;
  try {
    const [first, second, third] = ids;
    await tab(page, first).click();
    await repaintsSettled(page);
    const close = async (id: string): Promise<void> => {
      await openMenuWithKeyboard(page, id);
      await page.keyboard.press('End');
      await expect(entry(page, 'Close')).toBeFocused();
      await page.keyboard.press('Enter');
    };
    // The third tab goes on closing until the test lets it end.
    const closing = await holdFirstCalls(booted.app, 'termClose', 1, { whenReleased: true });
    await close(third);
    await expect.poll(() => closing.count()).toBe(1);
    await expect(tab(page, second)).toBeFocused();
    await close(second);
    await expect(tab(page, second)).toHaveCount(0);
    await expect(tab(page, third)).toHaveCount(1);
    await expect(tab(page, first)).toBeFocused();
    await closing.releaseWithOriginal(0);
    await expect(tab(page, third)).toHaveCount(0);
    await repaintsSettled(page);
    await expect(tab(page, first)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

/** Wait until the grid of a terminal fills its column. */
const expectGridFillsColumn = (page: Page, id: string): Promise<void> =>
  expect
    .poll(() =>
      page.evaluate((sid) => {
        const host = document.getElementById(`terminal-${sid}`)!;
        const screen = host.querySelector('.xterm-screen')!.getBoundingClientRect();
        const { cols, rows } = window.__condashXterms!.get(sid)!;
        // The room left is less than two cells, and the scroll bar.
        const isFilled = (room: number, size: number, cells: number): boolean =>
          size <= room && room - size < (2 * size) / cells + 20;
        return (
          isFilled(host.clientWidth, screen.width, cols) &&
          isFilled(host.clientHeight, screen.height, rows)
        );
      }, id),
    )
    .toBe(true);

test('a tab shown because its neighbour moved to the right column takes the new width', async () => {
  const { booted, ids } = await bootTerminals(2, STEADY);
  const { window: page } = booted;
  try {
    await moveToRightColumn(page, ids[1]);
    await expectGridFillsColumn(page, ids[1]);
    await expectGridFillsColumn(page, ids[0]);
  } finally {
    await booted.cleanup();
  }
});

test('a tab shown in the other column after a change of font takes its size', async () => {
  const { booted, ids } = await bootTerminals(3, STEADY);
  const { window: page } = booted;
  try {
    const [left, hidden, right] = ids;
    await moveToRightColumn(page, hidden);
    await moveTabToColumn(page, right);
    await tab(page, left).click();
    await repaintsSettled(page);
    await setFontSize(booted, '20');
    await tab(page, right).click({ button: 'right' });
    await entry(page, 'Close').click();
    await expect(tab(page, right)).toHaveCount(0);
    await expect(tab(page, hidden)).toHaveClass(/active/);
    await repaintsSettled(page);
    await expect
      .poll(() =>
        page.evaluate((sid) => window.__condashXterms!.get(sid)?.options.fontSize, hidden),
      )
      .toBe(20);
    await expectGridFillsColumn(page, hidden);
  } finally {
    await booted.cleanup();
  }
});

/** Move a tab of the left column to the right one, from its menu. */
async function moveTabToColumn(page: Page, id: string): Promise<void> {
  await tab(page, id).click({ button: 'right' });
  await entry(page, 'Move to the right column').click();
  await expect(page.locator('.terminal-column').last().locator('.terminal-tab')).toHaveCount(2);
  await repaintsSettled(page);
}

/** Save another font size in Settings, then come back to the terminal. */
async function setFontSize({ app, window: page }: BootedApp, size: string): Promise<void> {
  await sendMenu(app, 'open-settings');
  await expect(page.locator('.settings-section[inert]')).toHaveCount(0);
  await openGroup(page, 'Font');
  await page.getByLabel('Font size', { exact: true }).fill(size);
  await page.locator('.settings-save').click();
  await saveEnded(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-modal')).toHaveCount(0);
  await expect(page.locator('.terminal-pane.closed')).toHaveCount(0);
  await repaintsSettled(page);
}
