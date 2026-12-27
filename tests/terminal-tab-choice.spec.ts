import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

// A repaint gives the focus to its terminal after a wait, and a terminal that
// takes the focus selects its tab: a tab chosen during the wait must stay chosen.

type HeldFrames = { held: FrameRequestCallback[]; release: () => void };

const tab = (page: Page, id: string) => page.locator(`.terminal-tab[data-sid="${id}"]`);

async function repaintsSettled(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const counts = window.__condashRepaints;
        return !!counts && counts.started === counts.settled;
      }),
    )
    .toBe(true);
}

/** Boot with `count` terminals that echo what is typed; the last one is active. */
async function bootTerminals(
  count: number,
  terminal: Record<string, unknown> = {},
): Promise<{ booted: BootedApp; ids: string[] }> {
  const booted = await bootApp({
    globalConfig: {
      layout: { projects: true, terminal: true },
      terminal,
    },
  });
  const { window: page } = booted;
  await page.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const { id } = await page.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: 'cat' }),
    );
    ids.push(id);
    await expect(tab(page, id)).toHaveClass(/active/);
  }
  if (count > 0) await repaintsSettled(page);
  return { booted, ids };
}

async function moveToRightColumn(page: Page, id: string): Promise<void> {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await tab(page, id).dispatchEvent('dragstart', { dataTransfer });
  await page.locator('.terminal-split-dropzone').dispatchEvent('drop', { dataTransfer });
  await expect(page.locator('.terminal-column')).toHaveCount(2);
  await repaintsSettled(page);
}

/** Keep every animation frame the page asks for, until `releaseFrames`. */
async function holdFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = window.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => held.push(callback);
    (window as unknown as { __frames: HeldFrames }).__frames = {
      held,
      release: () => {
        window.requestAnimationFrame = original;
        for (const callback of held) original(callback);
      },
    };
  });
}

const releaseFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { __frames: HeldFrames }).__frames.release());

/** Wait until `id` is the terminal on screen and its repaint waits for a frame. */
async function repaintHeld(page: Page, id: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((sid) => {
        const { held } = (window as unknown as { __frames: HeldFrames }).__frames;
        const focused = window.__condashXterms?.get(sid)?.element?.contains(document.activeElement);
        return focused === true && held.length > 0;
      }, id),
    )
    .toBe(true);
}

/** Type on the keyboard, and check that only `chosen` received the text. */
async function expectTypingReaches(page: Page, chosen: string, ids: string[]): Promise<void> {
  await repaintsSettled(page);
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1);
  await page.keyboard.type('typed-text');
  const receivers = () =>
    page.evaluate(async (sids) => {
      const received: string[] = [];
      for (const sid of sids) {
        const attached = await window.condash.termAttach(sid);
        if (attached?.output.includes('typed-text')) received.push(sid);
      }
      return received;
    }, ids);
  await expect.poll(async () => (await receivers()).length).toBeGreaterThan(0);
  expect(await receivers()).toEqual([chosen]);
}

test('a tab chosen while another one repaints stays chosen', async () => {
  const { booted, ids } = await bootTerminals(3);
  const { window: page } = booted;
  try {
    const [first, second] = ids;
    await holdFrames(page);
    await tab(page, first).click();
    await repaintHeld(page, first);
    await tab(page, second).click();
    await releaseFrames(page);
    await expectTypingReaches(page, second, ids);
    await expect(tab(page, second)).toHaveClass(/active/);
  } finally {
    await booted.cleanup();
  }
});

test('a column chosen while the other one repaints stays chosen', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    const [left, right] = ids;
    await moveToRightColumn(page, right);
    await tab(page, left).click();
    await repaintsSettled(page);
    await holdFrames(page);
    await tab(page, left).locator('.terminal-tab-refresh').click();
    await repaintHeld(page, left);
    await tab(page, right).click();
    await releaseFrames(page);
    await expectTypingReaches(page, right, ids);
  } finally {
    await booted.cleanup();
  }
});

test('the pane comes back on the column that was chosen', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page, app } = booted;
  try {
    const [left, right] = ids;
    await moveToRightColumn(page, right);
    await tab(page, left).click();
    await repaintsSettled(page);
    const host = page.locator('.terminal-host').first();
    await sendMenu(app, 'toggle-terminal');
    await expect(host).toBeHidden();
    await sendMenu(app, 'toggle-terminal');
    await expect(host).toBeVisible();
    await expectTypingReaches(page, left, ids);
  } finally {
    await booted.cleanup();
  }
});

test('two tab clicks with nothing between them end on the second tab', async () => {
  const { booted, ids } = await bootTerminals(3);
  const { window: page } = booted;
  try {
    const [first, second] = ids;
    await page.evaluate(
      (sids) => {
        for (const sid of sids) {
          document.querySelector<HTMLElement>(`.terminal-tab[data-sid="${sid}"]`)!.click();
        }
      },
      [first, second],
    );
    await expectTypingReaches(page, second, ids);
  } finally {
    await booted.cleanup();
  }
});

/** A tab on the left, and one alone on the right with the focus. */
async function bootSplit(): Promise<{ booted: BootedApp; left: string; right: string }> {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  const [left, right] = ids;
  await moveToRightColumn(page, right);
  await tab(page, left).click();
  await repaintsSettled(page);
  await tab(page, right).click();
  await repaintsSettled(page);
  return { booted, left, right };
}

const closeTerminal = (page: Page, id: string) =>
  page.evaluate((sid) => window.condash.termClose(sid), id);

const projectsFilter = (page: Page) => page.locator('.pane-projects input[type="text"]').first();
const railButton = (page: Page) => page.locator('.rail button').first();

test('closing the last tab of a column gives the keys to the other column', async () => {
  const { booted, left, right } = await bootSplit();
  const { window: page } = booted;
  try {
    await closeTerminal(page, right);
    await expect(page.locator('.terminal-column')).toHaveCount(1);
    await expectTypingReaches(page, left, [left]);
  } finally {
    await booted.cleanup();
  }
});

for (const [name, elsewhere] of [
  ['a field', projectsFilter],
  ['a button', railButton],
] as const) {
  test(`a tab that closes leaves the focus on ${name} outside the pane`, async () => {
    const { booted, left, right } = await bootSplit();
    const { window: page } = booted;
    try {
      await elsewhere(page).focus();
      await closeTerminal(page, right);
      await expect(page.locator('.terminal-column')).toHaveCount(1);
      await page.waitForTimeout(500);
      await expect(elsewhere(page)).toBeFocused();
      await tab(page, left).click();
      await expectTypingReaches(page, left, [left]);
    } finally {
      await booted.cleanup();
    }
  });
}

const findButton = (page: Page) => page.locator('[data-label="find"]').first();

test('a hidden tab that ends by itself leaves the focus on a button of the strip', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await findButton(page).focus();
    // The end of its input ends `cat`.
    await page.evaluate((sid) => window.condash.termWrite(sid, '\x04'), ids[0]);
    await expect(page.locator('.terminal-tab')).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(findButton(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.terminal-search-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expectTypingReaches(page, ids[1], [ids[1]]);
  } finally {
    await booted.cleanup();
  }
});

test('the end of a repaint leaves the focus on a button of the strip', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await holdFrames(page);
    await tab(page, ids[0]).click();
    await repaintHeld(page, ids[0]);
    await findButton(page).focus();
    await releaseFrames(page);
    await repaintsSettled(page);
    await expect(findButton(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

for (const beside of ['no window', 'Settings']) {
  test(`beside ${beside}, a button of the strip that asks for a terminal gives it the focus`, async () => {
    const { booted, ids } = await bootTerminals(1);
    const { window: page } = booted;
    try {
      if (beside === 'Settings') {
        await sendMenu(booted.app, 'open-settings');
        await expect(page.locator('.settings-search')).toBeFocused();
        await page.keyboard.press('Control+`');
      }
      const terminalOf = (id: string) => page.locator(`#terminal-${id} .xterm-helper-textarea`);
      await tab(page, ids[0]).locator('.terminal-tab-refresh').press('Enter');
      await expect(terminalOf(ids[0])).toBeFocused();
      await repaintsSettled(page);

      await page.locator('.terminal-tab-dropdown').press('Enter');
      await expect(page.locator('.terminal-tab-dropdown-menu')).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.locator('.terminal-tab')).toHaveCount(2);
      const added = await page.locator('.terminal-tab').nth(1).getAttribute('data-sid');
      await expect(terminalOf(added!)).toBeFocused();
      await repaintsSettled(page);
      await expect(terminalOf(added!)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('the Find field opened while a tab repaints keeps the focus', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await holdFrames(page);
    await tab(page, ids[0]).click();
    await repaintHeld(page, ids[0]);
    await page.locator('[data-label="find"]').first().click();
    const field = page.locator('.terminal-search-input');
    await expect(field).toBeFocused();
    await releaseFrames(page);
    await repaintsSettled(page);
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expectTypingReaches(page, ids[0], ids);
  } finally {
    await booted.cleanup();
  }
});

test('a double-click on a hidden tab opens its name for editing until Enter', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await holdFrames(page);
    await tab(page, ids[0]).locator('.terminal-tab-label').dblclick();
    await expect
      .poll(() => page.evaluate((sid) => window.__condashXterms?.has(sid), ids[0]))
      .toBe(true);
    await releaseFrames(page);
    await repaintsSettled(page);
    await expect(page.locator('.terminal-tab-rename')).toBeFocused();
    await page.keyboard.type('renamed');
    await page.keyboard.press('Enter');
    await expect(tab(page, ids[0]).locator('.terminal-tab-label')).toHaveText('renamed');
  } finally {
    await booted.cleanup();
  }
});

test('the terminal shown by its shortcut takes the focus from a field', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    const host = page.locator('.terminal-host').first();
    await page.keyboard.press('Control+`');
    await expect(host).toBeHidden();
    await projectsFilter(page).focus();
    await page.keyboard.press('Control+`');
    await expect(host).toBeVisible();
    await expectTypingReaches(page, ids[0], ids);
  } finally {
    await booted.cleanup();
  }
});

const renameField = (page: Page) => page.locator('.terminal-tab-rename');

/** Open the name of a tab for editing, once its terminal is on screen, and type. */
async function typeName(page: Page, id: string): Promise<void> {
  await tab(page, id).locator('.terminal-tab-label').dblclick();
  await expect.poll(() => page.evaluate((sid) => window.__condashXterms?.has(sid), id)).toBe(true);
  await repaintsSettled(page);
  await expect(renameField(page)).toBeFocused();
  await page.keyboard.type('renamed');
}

/** The name kept for the next start, or null when the tab was never renamed. */
const savedName = (page: Page, id: string) =>
  page.evaluate((sid) => {
    const saved = JSON.parse(localStorage.getItem('condash:term:meta:v1') ?? '{}');
    return (saved[sid]?.customName as string | undefined) ?? null;
  }, id);

for (const key of ['Enter', 'Escape']) {
  for (const [name, index] of [
    ['the active tab', 1],
    ['a hidden tab', 0],
  ] as const) {
    const outcome = key === 'Enter' ? 'saves it' : 'keeps the old one';
    test(`${key} in the name of ${name} ${outcome} and gives the keys to its terminal`, async () => {
      const { booted, ids } = await bootTerminals(2);
      const { window: page } = booted;
      try {
        const label = tab(page, ids[index]).locator('.terminal-tab-label');
        const oldName = await label.innerText();
        await typeName(page, ids[index]);
        await page.keyboard.press(key);
        await expect(label).toHaveText(key === 'Enter' ? 'renamed' : oldName);
        await expectTypingReaches(page, ids[index], ids);
        await page.waitForTimeout(500);
        expect(await savedName(page, ids[index])).toBe(key === 'Enter' ? 'renamed' : null);
      } finally {
        await booted.cleanup();
      }
    });
  }
}

test('Enter saves the name of a tab once', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    await typeName(page, ids[0]);
    // Close writes are grouped into one, but each save first reads what is stored.
    const saves = await renameField(page).evaluate((field) => {
      let reads = 0;
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === 'condash:term:meta:v1') reads++;
        return getItem.call(this, key);
      };
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      Storage.prototype.getItem = getItem;
      return reads;
    });
    await expect(tab(page, ids[0]).locator('.terminal-tab-label')).toHaveText('renamed');
    expect(saves).toBe(1);
  } finally {
    await booted.cleanup();
  }
});

/** Let `cat` print one line of its own, here a sequence of the terminal. */
const print = (page: Page, id: string, text: string) =>
  page.evaluate(([sid, data]) => window.condash.termWrite(sid, data), [id, `${text}\n`]);

/** Send the list of the terminals again, with another memory figure for `id`. */
async function setMemory({ app, window: page }: BootedApp, id: string): Promise<void> {
  const sessions = await page.evaluate(() => window.condash.termList());
  const changed = sessions.map((session) =>
    session.id === id ? { ...session, memBytes: 5 * 1024 ** 3 } : session,
  );
  await app.evaluate(({ BrowserWindow }, list) => {
    BrowserWindow.getAllWindows()[0].webContents.send('termSessions', list);
  }, changed);
}

/** What changes in a tab, and how it shows once the name field is closed. */
const CHANGES: Record<
  string,
  {
    change: (booted: BootedApp, id: string) => Promise<void>;
    shown: string;
    terminal?: Record<string, unknown>;
  }
> = {
  'its title': {
    change: ({ window: page }, id) => print(page, id, '\x1b]0;New title\x07'),
    shown: '.terminal-tab-label',
  },
  'its folder': {
    change: ({ window: page }, id) => print(page, id, '\x1b]7;file://host/new/folder\x07'),
    shown: '.terminal-tab[title*="/new/folder"]',
  },
  'its busy state': {
    change: ({ window: page }, id) => print(page, id, '\x1b]9;4;3\x07'),
    shown: '.terminal-tab-busy',
  },
  'its memory figure': {
    change: setMemory,
    shown: '.terminal-tab-mem:text-is("5.0G")',
    // A real figure would replace the one of the test.
    terminal: { memory: { enabled: false } },
  },
};

for (const [name, { change, shown, terminal }] of Object.entries(CHANGES)) {
  test(`a tab that changes ${name} during its rename keeps the name field`, async () => {
    const { booted, ids } = await bootTerminals(1, terminal);
    const { window: page } = booted;
    try {
      await typeName(page, ids[0]);
      for (let presses = 0; presses < 3; presses++) await page.keyboard.press('ArrowLeft');
      const field = (await renameField(page).elementHandle())!;
      await change(booted, ids[0]);
      // Then a title, which shows in the tooltip: the change before it is done too.
      await print(page, ids[0], '\x1b]0;Last title\x07');
      await expect(tab(page, ids[0])).toHaveAttribute('title', /Last title|new.folder/);
      expect(
        await field.evaluate((element: HTMLInputElement) => [
          element === document.activeElement,
          element.value,
          element.selectionStart,
          element.selectionEnd,
        ]),
      ).toEqual([true, 'renamed', 4, 4]);
      await page.keyboard.type('XY');
      await page.keyboard.press('Enter');
      await expect(tab(page, ids[0]).locator('.terminal-tab-label')).toHaveText('renaXYmed');
      await expect.poll(() => savedName(page, ids[0])).toBe('renaXYmed');
      await expect(page.locator(shown)).toHaveCount(1);
    } finally {
      await booted.cleanup();
    }
  });
}

test('a tab that changes during its drag keeps its row and can be dropped', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    const [left, right] = ids;
    const row = (await tab(page, right).elementHandle())!;
    const from = (await row.boundingBox())!;
    await page.mouse.move(from.x + 15, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y + from.height / 2, { steps: 5 });
    await expect(tab(page, right)).toHaveClass(/dragging/);
    await print(page, right, '\x1b]0;New title\x07');
    await expect(tab(page, right).locator('.terminal-tab-label')).toHaveText('New title');
    expect(await row.evaluate((element) => element.isConnected)).toBe(true);
    await expect(tab(page, right)).toHaveClass(/dragging/);
    const zone = (await page.locator('.terminal-split-dropzone').boundingBox())!;
    await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2, { steps: 5 });
    await page.mouse.up();
    const columns = page.locator('.terminal-column');
    await expect(columns).toHaveCount(2);
    await expect(columns.last().locator('.terminal-tab')).toHaveAttribute('data-sid', right);
    await expect(columns.first().locator('.terminal-tab')).toHaveAttribute('data-sid', left);
    await expect(page.locator('.dragging')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('the list of projects under the pointer follows the title of its tab', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    await projectCard(page).locator('.link-button').click();
    await tab(page, ids[0]).hover();
    const title = page.locator('.terminal-tab-popover-title');
    await expect(title).toBeVisible();
    await print(page, ids[0], '\x1b]0;New title\x07');
    await expect(title).toHaveText('New title');
  } finally {
    await booted.cleanup();
  }
});

test('a click outside while a tab is renamed keeps the focus where it was clicked', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await typeName(page, ids[0]);
    await projectsFilter(page).click();
    await expect(tab(page, ids[0]).locator('.terminal-tab-label')).toHaveText('renamed');
    await page.waitForTimeout(500);
    await expect(projectsFilter(page)).toBeFocused();
    expect(await savedName(page, ids[0])).toBe('renamed');
  } finally {
    await booted.cleanup();
  }
});

/** The only tab is on the right, and the user clicks the empty strip on the left. */
async function bootEmptyLeft(): Promise<{ booted: BootedApp; right: string }> {
  const { booted, left, right } = await bootSplit();
  const { window: page } = booted;
  await closeTerminal(page, left);
  await expect(tab(page, left)).toHaveCount(0);
  await page
    .locator('.terminal-tabs')
    .first()
    .evaluate((strip: HTMLElement) => strip.click());
  await expect(page.locator('.terminal-column').first()).toHaveClass(/active/);
  return { booted, right };
}

test('the pane comes back on the column that has a tab', async () => {
  const { booted, right } = await bootEmptyLeft();
  const { window: page, app } = booted;
  try {
    const host = page.locator('.terminal-host').first();
    await sendMenu(app, 'toggle-terminal');
    await expect(host).toBeHidden();
    await sendMenu(app, 'toggle-terminal');
    await expect(host).toBeVisible();
    await expectTypingReaches(page, right, [right]);
  } finally {
    await booted.cleanup();
  }
});

test('a new shell opens in the empty column it was asked in', async () => {
  const { booted, right } = await bootEmptyLeft();
  const { window: page } = booted;
  try {
    const leftColumn = page.locator('.terminal-column').first();
    await leftColumn.getByRole('button', { name: 'Spawn new terminal' }).click();
    await page.locator('.terminal-tab-dropdown-menu li', { hasText: 'New shell' }).first().click();
    const opened = leftColumn.locator('.terminal-tab');
    await expect(opened).toHaveClass(/active/);
    const id = (await opened.getAttribute('data-sid'))!;
    await expectTypingReaches(page, id, [id, right]);
  } finally {
    await booted.cleanup();
  }
});

test('a screenshot pasted from a field reaches the terminal and leaves the focus', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'condash-screenshots-'));
  await writeFile(join(directory, 'shot.png'), '');
  const { booted, ids } = await bootTerminals(1, { screenshot_dir: directory });
  const { window: page } = booted;
  try {
    await projectsFilter(page).focus();
    await page.keyboard.press('Control+Shift+V');
    await expect
      .poll(() =>
        page.evaluate(async (sid) => (await window.condash.termAttach(sid))?.output, ids[0]),
      )
      .toContain('shot.png');
    await page.waitForTimeout(500);
    await expect(projectsFilter(page)).toBeFocused();
    await expect(projectsFilter(page)).toHaveValue('');
  } finally {
    await booted.cleanup();
    await rm(directory, { recursive: true });
  }
});

const projectCard = (page: Page) => page.locator('article.row').first();

/** Open the right-click menu of the card, and give its "Work on" entry. The click gives
 *  the focus to the card, whatever had it before. */
async function openWorkOnEntry(page: Page): Promise<Locator> {
  await projectCard(page).click({ button: 'right' });
  await expect(projectCard(page)).toBeFocused();
  return page.locator('.card-menu').getByRole('menuitem', { name: 'Work on' });
}

const workOn = async (page: Page): Promise<void> => (await openWorkOnEntry(page)).click();

const pickNewShell = async (page: Page): Promise<void> => {
  await page
    .getByRole('button', { name: 'Spawn new terminal' })
    .evaluate((button: HTMLElement) => button.click());
  await page
    .locator('.terminal-tab-dropdown-menu li', { hasText: 'New shell' })
    .first()
    .evaluate((entry: HTMLElement) => entry.click());
};

for (const clickedBetween of [false, true]) {
  const between = clickedBetween ? ', after a click in the terminal' : '';
  test(`"Work on" takes the focus from the card that kept it when a tab closed${between}`, async () => {
    const { booted, ids } = await bootTerminals(2);
    const { window: page } = booted;
    try {
      await projectCard(page).focus();
      await closeTerminal(page, ids[1]);
      await expect(tab(page, ids[1])).toHaveCount(0);
      await repaintsSettled(page);
      await expect(projectCard(page)).toBeFocused();
      if (clickedBetween) {
        await page.locator('.xterm-screen').first().click();
        await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
      }
      await workOn(page);
      await expectTypingReaches(page, ids[0], [ids[0]]);
    } finally {
      await booted.cleanup();
    }
  });
}

for (const origin of ['the terminal', 'Find'] as const) {
  test(`"Work on" takes the focus after Settings gave it back to ${origin}`, async () => {
    const { booted, ids } = await bootTerminals(1);
    const { window: page, app } = booted;
    try {
      const find = page.locator('.terminal-search-input');
      if (origin === 'Find') await page.locator('[data-label="find"]').first().click();
      else await page.locator('.xterm-screen').first().click();
      const holder = origin === 'Find' ? find : page.locator('.xterm-helper-textarea');
      await expect(holder).toBeFocused();
      const settings = page.locator('.settings-modal');
      await sendMenu(app, 'open-settings');
      await expect(settings.locator(':focus')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(settings).toHaveCount(0);
      await page.waitForTimeout(500);
      await expect(holder).toBeFocused();
      await workOn(page);
      await expectTypingReaches(page, ids[0], ids);
    } finally {
      await booted.cleanup();
    }
  });
}

test('a click on the edge of a tab being renamed gives the keys to its terminal', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await typeName(page, ids[1]);
    const box = (await tab(page, ids[1]).boundingBox())!;
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    await expect(tab(page, ids[1]).locator('.terminal-tab-label')).toHaveText('renamed');
    await expectTypingReaches(page, ids[1], ids);
  } finally {
    await booted.cleanup();
  }
});

test('Enter that ends a composition does not save the name of a tab', async () => {
  const { booted, ids } = await bootTerminals(1);
  const { window: page } = booted;
  try {
    await typeName(page, ids[0]);
    await renameField(page).evaluate((field) =>
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
      ),
    );
    await expect(renameField(page)).toBeFocused();
    expect(await savedName(page, ids[0])).toBeNull();
    await page.keyboard.press('Enter');
    await expect(tab(page, ids[0]).locator('.terminal-tab-label')).toHaveText('renamed');
  } finally {
    await booted.cleanup();
  }
});

/** Ways to ask for a terminal, from script so that the field keeps the focus until
 *  then; each answers with the one that must get the keys. */
const REQUESTS: Record<string, (page: Page, ids: string[]) => Promise<string>> = {
  'a click on a tab': async (page, [first]) => {
    await tab(page, first).evaluate((element: HTMLElement) => element.click());
    return first;
  },
  'Refresh of a tab': async (page, [, second]) => {
    await tab(page, second)
      .locator('.terminal-tab-refresh')
      .evaluate((button: HTMLElement) => button.click());
    return second;
  },
  'a new shell': async (page, ids) => {
    await pickNewShell(page);
    await expect(page.locator('.terminal-tab')).toHaveCount(ids.length + 1);
    return (await page.locator('.terminal-tab').last().getAttribute('data-sid'))!;
  },
  'a linked tab': async (page, [first]) => {
    await projectCard(page)
      .locator('.card-tab')
      .evaluate((button: HTMLElement) => button.click());
    return first;
  },
  'a tab moved to the right': async (page, [, second]) => {
    await moveToRightColumn(page, second);
    return second;
  },
};

for (const [name, request] of Object.entries(REQUESTS)) {
  test(`${name} takes the focus from a field`, async () => {
    const { booted, ids } = await bootTerminals(2);
    const { window: page } = booted;
    try {
      if (name === 'a linked tab') {
        await tab(page, ids[0]).click();
        await projectCard(page).locator('.link-button').click();
        await tab(page, ids[1]).click();
        await repaintsSettled(page);
      }
      await projectsFilter(page).focus();
      await expect(projectsFilter(page)).toBeFocused();
      const chosen = await request(page, ids);
      await expectTypingReaches(page, chosen, [...new Set([...ids, chosen])]);
      await expect(projectsFilter(page)).toHaveValue('');
    } finally {
      await booted.cleanup();
    }
  });
}

test('an action of the "+ New" menu, opened from a field, takes the focus from its button', async () => {
  const { booted, ids } = await bootTerminals(2, {
    newProjectActions: [{ label: 'Starter', template: 'start' }],
  });
  const { window: page } = booted;
  try {
    const newButton = page.locator('.new-project-button');
    await projectsFilter(page).click();
    await expect(projectsFilter(page)).toBeFocused();
    await newButton.click();
    await expect(newButton).toBeFocused();
    await page.locator('.action-dropdown-menu-item', { hasText: 'Starter' }).click();
    await expectTypingReaches(page, ids[1], ids);
    await expect(projectsFilter(page)).toHaveValue('');
  } finally {
    await booted.cleanup();
  }
});

test('the shortcut that changes tab takes the focus from a button', async () => {
  const { booted, ids } = await bootTerminals(2);
  const { window: page } = booted;
  try {
    await railButton(page).focus();
    await expect(railButton(page)).toBeFocused();
    await page.keyboard.press('Control+ArrowLeft');
    await expect(tab(page, ids[0])).toHaveClass(/active/);
    await expectTypingReaches(page, ids[0], ids);
  } finally {
    await booted.cleanup();
  }
});

test('a field entered while "Work on" opens its shell keeps the keys', async () => {
  const { booted } = await bootTerminals(0);
  const { window: page } = booted;
  try {
    const workOnEntry = await openWorkOnEntry(page);
    const field = (await projectsFilter(page).elementHandle())!;
    // In one go: between two clicks of the test, the shell may have opened already.
    await workOnEntry.evaluate((entry: HTMLElement, entered) => {
      entry.click();
      (entered as HTMLElement).focus();
    }, field);
    await expect(projectsFilter(page)).toBeFocused();
    await expect(page.locator('.terminal-tab')).toHaveCount(1);
    const id = (await page.locator('.terminal-tab').getAttribute('data-sid'))!;
    await expect
      .poll(() => page.evaluate(async (sid) => (await window.condash.termAttach(sid))?.output, id))
      .toContain('work on');
    await page.waitForTimeout(500);
    await expect(projectsFilter(page)).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});
