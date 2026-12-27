import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * Manual card ↔ terminal-tab links, end to end through the real UI.
 *
 * What warrants an app-level spec: the link is a renderer-only feature, but
 * its wiring crosses surfaces — the controller's focus mirror (a createEffect
 * over controller signals feeding a module store), the card's Link button
 * (disabled/enabled by that mirror), the line of linked tabs on the card, its
 * right-click menu, the Active-tab filter, the tab hover popover, the tab's own
 * menu, and the prune/re-point lifecycle hooks. Unit tests pin the store and the
 * controller pieces; these tests drive the real gestures against the built app.
 *
 * The fixture ships `2026-04-26-sample` in `now`; `prepare` adds an older
 * sibling so "one tab links two projects" has a second card.
 */
const prepareSibling = async (conceptionDir: string): Promise<void> => {
  const dir = join(conceptionDir, 'projects', '2026-04', '2026-04-20-alpha');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'README.md'),
    `---\ndate: 2026-04-20\nkind: project\nstatus: now\n---\n\n# Alpha project\n\n## Goal\n\nOlder sibling fixture.\n`,
    'utf8',
  );
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Spawn a long-running `my`-side shell tab and wait for its tab row. */
async function spawnTab(window: Page, command: string): Promise<string> {
  const session = await window.evaluate(
    (cmd) => window.condash.termSpawn({ side: 'my', command: cmd }),
    command,
  );
  await window.waitForSelector(`[data-sid="${session.id}"]`, {
    state: 'attached',
    timeout: 10_000,
  });
  // Let reconcile mount the tab and the focus mirror publish.
  await wait(600);
  return session.id;
}

/** The persisted link map, as localStorage holds it. */
async function linksOnDisk(
  window: Page,
): Promise<Record<string, Record<string, { label: string }>>> {
  return window.evaluate(() => {
    const raw = localStorage.getItem('condash:term:links:v1');
    return raw ? (JSON.parse(raw) as Record<string, Record<string, { label: string }>>) : {};
  });
}

const sampleCard = (window: Page) => window.locator('article.row', { hasText: 'Sample project' });
const tabsOf = (window: Page) => sampleCard(window).locator('.card-tab:not(.card-tabs-more)');

/** Pick an entry of the card's right-click menu. */
async function chooseInMenu(window: Page, card: Locator, name: string | RegExp): Promise<void> {
  await card.click({ button: 'right' });
  await window.locator('.card-menu').getByRole('menuitem', { name }).first().click();
}

test('the Link button is disabled with no focused tab and enabled once a tab is open', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    await expect(sampleCard(win).locator('.link-button')).toBeDisabled();

    await spawnTab(win, 'printf "READY\n"; sleep 30');
    await expect(sampleCard(win).locator('.link-button')).toBeEnabled();
  } finally {
    await booted.cleanup();
  }
});

test('linking adds the tab to the card, focused and marked', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');
    const card = sampleCard(win);
    await card.locator('.link-button').click();

    await expect(card).toHaveClass(/linked-active/);
    // A plain spawned shell carries no OSC 7 / repo: its label is the generic one.
    await expect(tabsOf(win)).toHaveText(['shell']);
    await expect(tabsOf(win)).toHaveAttribute('aria-current', 'true');
    // The Link button is gone with the click: the focus goes to what it added.
    await expect(card.locator('.link-button')).toHaveCount(0);
    await expect(tabsOf(win)).toBeFocused();
    await expect
      .poll(() => linksOnDisk(win), { timeout: 5000 })
      .toMatchObject({ '2026-04-26-sample': { [tab]: { label: 'shell' } } });
    await expect(win.locator('.project-preview')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a card shows three linked tabs, then the others behind a count', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const card = sampleCard(win);
    const more = card.locator('.card-tabs-more');
    const sids: string[] = [];
    for (let index = 0; index < 5; index++) {
      sids.push(await spawnTab(win, 'sleep 60'));
      await card.locator('.link-button').click();
      await expect(more).toHaveCount(index < 3 ? 0 : 1);
    }
    await expect(tabsOf(win)).toHaveCount(3);
    await expect(more).toHaveText('+2');
    await expect(more).toHaveAccessibleName('Show 2 more linked tabs, the focused one among them');
    // The focused tab is behind it, and the focus went there.
    await expect(more).toHaveClass(/focused/);
    await expect(more).toBeFocused();
    const line = card.locator('.card-tabs');
    const oneLine = (await line.boundingBox())!.height;
    expect(await line.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

    await win.keyboard.press('Enter');
    await expect(tabsOf(win)).toHaveCount(5);
    await expect(more).toHaveText('less');
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(more).not.toHaveClass(/focused/);
    await expect(more).toBeFocused();
    await expect(tabsOf(win).nth(4)).toHaveAttribute('aria-current', 'true');
    await expect(win.locator('.project-preview')).toHaveCount(0);

    // Another tab in front: the count is not marked any more once closed again.
    await tabsOf(win).first().click();
    await expect(win.locator(`[data-sid="${sids[0]}"]`)).toHaveClass(/active/);
    await expect(tabsOf(win).first()).toHaveClass(/focused/);
    await more.click();
    await expect(more).toHaveText('+2');
    await expect(more).not.toHaveClass(/focused/);
    expect((await line.boundingBox())!.height).toBe(oneLine);
  } finally {
    await booted.cleanup();
  }
});

test('a click on a linked tab brings it to the front, and the mark follows', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const card = sampleCard(win);
    const a = await spawnTab(win, 'printf "A\n"; sleep 30');
    await card.locator('.link-button').click();
    const b = await spawnTab(win, 'printf "B\n"; sleep 30');
    await card.locator('.link-button').click();
    // A third, unlinked tab: none of the two is marked.
    const c = await spawnTab(win, 'printf "C\n"; sleep 30');
    await expect(tabsOf(win)).toHaveCount(2);
    await expect(card.locator('.card-tab.focused')).toHaveCount(0);
    await expect(card).not.toHaveClass(/linked-active/);

    await tabsOf(win).first().click();
    await expect(win.locator(`[data-sid="${a}"]`)).toHaveClass(/active/);
    for (const sid of [b, c]) {
      await expect(win.locator(`[data-sid="${sid}"]`)).not.toHaveClass(/active/);
    }
    await expect(card).toHaveClass(/linked-active/);
    await expect(tabsOf(win).first()).toHaveClass(/focused/);
    await expect(tabsOf(win).nth(1)).not.toHaveClass(/focused/);
    await expect(win.locator('.project-preview')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a dragged card leaves its line of tabs behind', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const card = sampleCard(win);
    const plain = (await card.boundingBox())!;
    await spawnTab(win, 'sleep 30');
    await card.locator('.link-button').click();
    await expect.poll(async () => (await card.boundingBox())!.height).toBeGreaterThan(plain.height);
    const { x, y } = (await card.boundingBox())!;
    await win.mouse.move(x + 150, y + 15);
    await win.mouse.down();
    await win.mouse.move(x + 150, y + 45, { steps: 4 });
    const ghost = win.locator('body > article.row[aria-hidden="true"]');
    await expect(ghost).toHaveCount(1);
    await expect(ghost.locator('.card-tabs')).toHaveCount(0);
    expect((await ghost.boundingBox())!.height).toBeCloseTo(plain.height, 0);
    await win.mouse.up();
    await expect(ghost).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('the open project’s Terminal button goes to the tab linked last', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    await sampleCard(win).click();
    const view = win.locator('.project-preview');
    await expect(view.getByRole('button', { name: 'Work on', exact: true })).toBeVisible();

    await spawnTab(win, 'printf "A\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    const last = await spawnTab(win, 'printf "B\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    const other = await spawnTab(win, 'printf "C\n"; sleep 30');
    await expect(win.locator(`[data-sid="${other}"]`)).toHaveClass(/active/);

    await view.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(win.locator(`[data-sid="${last}"]`)).toHaveClass(/active/);
  } finally {
    await booted.cleanup();
  }
});

test('the menu of the card unlinks exactly one tab; the last one takes the line away', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const card = sampleCard(win);
    await spawnTab(win, 'printf "A\n"; sleep 30');
    await card.locator('.link-button').click();
    const b = await spawnTab(win, 'printf "B\n"; sleep 30');
    await card.locator('.link-button').click();
    await expect(tabsOf(win)).toHaveCount(2);

    await chooseInMenu(win, card, 'Unlink “shell”');
    await expect(tabsOf(win)).toHaveCount(1);
    await expect
      .poll(async () => Object.keys((await linksOnDisk(win))['2026-04-26-sample'] ?? {}))
      .toEqual([b]);

    await chooseInMenu(win, card, 'Unlink “shell”');
    await expect(card.locator('.card-tabs')).toHaveCount(0);
    await expect(card).not.toHaveClass(/linked-active/);
    await expect.poll(() => linksOnDisk(win), { timeout: 5000 }).toEqual({});
  } finally {
    await booted.cleanup();
  }
});

test('the tab context menu unlinks one project, and unlink-all clears every relation', async () => {
  const booted = await bootApp({ prepare: prepareSibling });
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    await win.locator('article.row', { hasText: 'Alpha project' }).locator('.link-button').click();
    await expect(win.locator('article.row')).toHaveCount(2);

    // Right-click the linked tab: one danger item per project + unlink-all.
    await win.locator(`[data-sid="${tab}"]`).click({ button: 'right' });
    const menu = win.locator('.terminal-tab-context-menu.portal');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.terminal-tab-context-menu-label')).toHaveText('Linked projects');
    await expect(
      menu.locator('.terminal-tab-context-menu-item', { hasText: 'Unlink from' }),
    ).toHaveCount(2);
    await expect(
      menu.locator('.terminal-tab-context-menu-item', { hasText: 'Unlink all projects (2)' }),
    ).toHaveCount(1);

    // Unlink ALL — both cards lose their line of tabs in one write.
    await menu
      .locator('.terminal-tab-context-menu-item', { hasText: 'Unlink all projects (2)' })
      .click();
    await expect(win.locator('.card-tabs')).toHaveCount(0);
    await expect.poll(() => linksOnDisk(win), { timeout: 5000 }).toEqual({});

    // Unlink ONE from the menu — re-link just the sample card first. With a
    // single project left, unlink-one and unlink-all coincide: the menu shows
    // only the item, never an "Unlink all projects (1)".
    await sampleCard(win).locator('.link-button').click();
    await win.locator(`[data-sid="${tab}"]`).click({ button: 'right' });
    const menu2 = win.locator('.terminal-tab-context-menu.portal');
    await expect(menu2).toBeVisible();
    await expect(
      menu2.locator('.terminal-tab-context-menu-item', {
        hasText: 'Unlink from 2026-04-26-sample',
      }),
    ).toHaveCount(1);
    await expect(
      menu2.locator('.terminal-tab-context-menu-item', { hasText: 'Unlink all' }),
    ).toHaveCount(0);
    await menu2
      .locator('.terminal-tab-context-menu-item', { hasText: 'Unlink from 2026-04-26-sample' })
      .click();
    await expect(sampleCard(win).locator('.card-tabs')).toHaveCount(0);
    await expect.poll(() => linksOnDisk(win), { timeout: 5000 }).toEqual({});
  } finally {
    await booted.cleanup();
  }
});

test('the Active-tab filter keeps only projects linked to the focused tab and ANDs with other filters', async () => {
  const booted = await bootApp({ prepare: prepareSibling });
  try {
    const win = booted.window;
    // No focused tab → the toggle is disabled.
    await expect(win.locator('.projects-filter-active-tab')).toBeDisabled();

    const a = await spawnTab(win, 'printf "A\n"; sleep 30');
    await expect(win.locator('.projects-filter-active-tab')).toBeEnabled();
    await sampleCard(win).locator('.link-button').click();

    // Filter on: only the linked sample card stays, N of M shows the count.
    await win.locator('.projects-filter-active-tab').click();
    await expect(win.locator('.projects-filter-active-tab')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(win.locator('article.row')).toHaveCount(1);
    await expect(sampleCard(win)).toBeVisible();
    await expect(win.locator('.projects-filter-count')).toHaveText('1 of 2');

    // Focus a DIFFERENT, unlinked tab: everything hides — 0 of N is a true result.
    const b = await spawnTab(win, 'printf "B\n"; sleep 30');
    await expect(win.locator('article.row')).toHaveCount(0);
    await expect(win.locator('.projects-filter-count')).toHaveText('0 of 2');
    await expect(win.locator('.projects-filter-empty')).toContainText(
      'No item matches the current filters',
    );

    // Focus the linked tab again → the sample card returns.
    await win.locator(`[data-sid="${a}"]`).click();
    await expect(win.locator('article.row')).toHaveCount(1);

    // ANDs with the starred filter: sample isn't starred → nothing shows.
    await win.locator('.projects-filter-starred').click();
    await expect(win.locator('article.row')).toHaveCount(0);

    // Clear filters → both cards back.
    await win.locator('.projects-filter-reset').click();
    await expect(win.locator('article.row')).toHaveCount(2);
  } finally {
    await booted.cleanup();
  }
});

test('hovering a linked tab lists its projects in the popover', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();

    await win.locator(`[data-sid="${tab}"]`).hover();
    const popover = win.locator('.terminal-tab-popover.portal');
    await expect(popover).toBeVisible();
    await expect(popover.locator('.terminal-tab-popover-links-head')).toHaveText('Linked projects');
    await expect(popover.locator('.terminal-tab-popover-links-list')).toContainText(
      '2026-04-26-sample',
    );
  } finally {
    await booted.cleanup();
  }
});

test('closing a tab clears every relation of it — its place on the card goes away', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    await expect(tabsOf(win)).toHaveCount(1);

    await win.evaluate((sid) => window.condash.termClose(sid), tab);

    await expect(sampleCard(win).locator('.card-tabs')).toHaveCount(0);
    await expect(sampleCard(win)).not.toHaveClass(/linked-active/);
    await expect.poll(() => linksOnDisk(win), { timeout: 5000 }).toEqual({});
  } finally {
    await booted.cleanup();
  }
});

test('a Restart re-points the links onto the new session id', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    // A non-zero exit is an abnormal death: main keeps the dead row (with its
    // Restart button) instead of auto-closing the tab.
    const session = await win.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: "sh -c 'exit 7'" }),
    );
    await win.waitForSelector(`[data-sid="${session.id}"] .terminal-tab-restart`, {
      state: 'attached',
      timeout: 15_000,
    });
    await sampleCard(win).locator('.link-button').click();
    await expect(tabsOf(win)).toHaveCount(1);

    await win.locator(`[data-sid="${session.id}"] .terminal-tab-restart`).click();

    // The restarted tab appears under a NEW sid — the old row is retired. The
    // card keeps exactly one row and the persisted map has moved to the new id.
    await expect
      .poll(
        async () =>
          win.evaluate(() => {
            const raw = localStorage.getItem('condash:term:links:v1');
            return raw ? Object.keys(JSON.parse(raw)['2026-04-26-sample'] ?? {}) : [];
          }),
        { timeout: 15_000 },
      )
      .toHaveLength(1);
    const sids = await win.evaluate(() => {
      const raw = localStorage.getItem('condash:term:links:v1');
      return raw ? Object.keys(JSON.parse(raw)['2026-04-26-sample'] ?? {}) : [];
    });
    expect(sids[0]).not.toBe(session.id);
    // One tab, whose label captured at link time rides the re-point untouched.
    await expect(tabsOf(win)).toHaveText(['shell']);
  } finally {
    await booted.cleanup();
  }
});

test('firing Work on links the focused tab — no Link click involved', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');

    const card = sampleCard(win);
    await chooseInMenu(win, card, 'Work on');

    await expect(card).toHaveClass(/linked-active/);
    await expect
      .poll(() => linksOnDisk(win), { timeout: 5000 })
      .toMatchObject({ '2026-04-26-sample': { [tab]: { label: 'shell' } } });
  } finally {
    await booted.cleanup();
  }
});

test('a configured action links only when it sets the link flag', async () => {
  const booted = await bootApp({
    prepare: prepareSibling,
    extraConfig: {
      terminal: {
        projectActions: [
          { label: 'Plain review', template: 'echo review {shortSlug}' },
          { label: 'Linking review', template: 'echo review {shortSlug}', link: true },
        ],
      },
    },
  });
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');
    const alphaCard = win.locator('article.row', { hasText: 'Alpha project' });

    // Two different cards, so the flagless assertion is not vacuous: firing the
    // flagged one on the OTHER card gives a positive signal that the pipeline
    // ran, and only then is the first card's absence from the map evidence.
    await chooseInMenu(win, sampleCard(win), 'Plain review');
    await chooseInMenu(win, alphaCard, 'Linking review');

    await expect(alphaCard).toHaveClass(/linked-active/);
    await expect
      .poll(() => linksOnDisk(win), { timeout: 5000 })
      .toEqual({ '2026-04-20-alpha': { [tab]: { label: 'shell', linkedAt: expect.any(String) } } });
    await expect(sampleCard(win).locator('.card-tabs')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});
