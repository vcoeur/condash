import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * Manual card ↔ terminal-tab links, end to end through the real UI.
 *
 * What warrants an app-level spec: the link is a renderer-only feature, but
 * its wiring crosses surfaces — the controller's focus mirror (a createEffect
 * over controller signals feeding a module store), the card's Link button
 * (disabled/enabled by that mirror), the "Linked tabs" fold in the card's
 * relations zone (caret + count + per-tab focus/unlink rows, collapsed by
 * default and persisted per card), the decoration classes, the Active-tab
 * filter, the tab hover popover, the context menu, and the prune/re-point
 * lifecycle hooks. Unit tests pin the store and the controller pieces; these
 * tests drive the real gestures against the built app.
 *
 * The card-side surface was reworked per the user's v2 review of the built
 * render: the meta-row chip + portaled popover are gone, replaced by the
 * relations-zone fold; the left-edge accent strips are gone too, so the
 * decoration classes key the fold's subtle/strong accent — and, since the
 * 2026-08-24 hierarchy-highlight project, `linked-active` additionally wears
 * the plain accent state on the whole card (see card-decoration.spec.ts).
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

test('linking adds one relation — the card gains the fold header, its row, and the decoration', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');

    await sampleCard(win).locator('.link-button').click();

    // The focused tab is the linked one → the strong state immediately.
    const card = sampleCard(win);
    await expect(card).toHaveClass(/linked-active/);
    await expect(card).toHaveClass(/linked-any/);

    // The Linked-tabs fold lives in the relations zone — collapsed by
    // default: the header carries the count, no rows are mounted yet.
    const toggle = card.locator('button.linked-tabs-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle.locator('.linked-tabs-toggle-count')).toHaveText('1');
    await expect(card.locator('.link-row')).toHaveCount(0);

    // Expanding opens the per-tab rows. A plain spawned shell carries no
    // OSC 7 / repo, so the label captured at link time is the generic 'shell'.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(card.locator('.link-row')).toHaveCount(1);
    await expect(card.locator('.link-row-label')).toHaveText('shell');
    await expect
      .poll(() => linksOnDisk(win), { timeout: 5000 })
      .toMatchObject({ '2026-04-26-sample': { [tab]: { label: 'shell' } } });

    // The focused tab is already linked → the Link button is gone; the fold
    // (visible by construction in this state) is where unlinking lives.
    await expect(sampleCard(win).locator('.link-button')).toHaveCount(0);
    await expect(card.locator('.link-row')).toHaveCount(1);
    await expect(toggle.locator('.linked-tabs-toggle-count')).toHaveText('1');
    await expect
      .poll(() => linksOnDisk(win), { timeout: 5000 })
      .toMatchObject({ '2026-04-26-sample': { [tab]: { label: 'shell' } } });
  } finally {
    await booted.cleanup();
  }
});

test('the Linked tabs fold is collapsed by default, expands on click, and persists per card', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    await spawnTab(win, 'printf "READY\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();

    const toggle = sampleCard(win).locator('button.linked-tabs-toggle');
    // A real button carrying the disclosure state; collapsed → no rows.
    expect(await toggle.evaluate((el) => el.tagName)).toBe('BUTTON');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sampleCard(win).locator('.link-row')).toHaveCount(0);

    // The toggle is in the card's click-exclusion set: expanding must not
    // also open the card's own preview.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(sampleCard(win).locator('.link-row')).toHaveCount(1);
    await win.waitForTimeout(300);
    await expect(win.locator('.project-preview')).toHaveCount(0);

    // The row's dead area (the label/glyph, not the focus/unlink buttons) is
    // excluded too: clicking it must not open the card's preview, nor would
    // a press there start a card drag.
    await sampleCard(win).locator('.link-row-label').click();
    await win.waitForTimeout(300);
    await expect(win.locator('.project-preview')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');

    // The expanded state is persisted in the same localStorage collapse map
    // the Subprojects fold uses, under `links.<slug>`.
    await expect
      .poll(
        () =>
          win.evaluate(() => {
            const raw = localStorage.getItem('condash:projects:section-collapse');
            return raw ? JSON.parse(raw)['links.2026-04-26-sample'] : undefined;
          }),
        { timeout: 5000 },
      )
      .toBe(true);

    // A renderer reload remounts the card — the fold must come back open, not
    // snap shut (the link itself survives too: both maps live in localStorage,
    // and the pty outlives the reload in the main process).
    await win.reload();
    await win.waitForLoadState('domcontentloaded');
    const toggleAfterReload = sampleCard(win).locator('button.linked-tabs-toggle');
    await expect(toggleAfterReload).toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 });
    await expect(sampleCard(win).locator('.link-row')).toHaveCount(1);

    // And it folds back — the stored value flips to false.
    await toggleAfterReload.click();
    await expect(toggleAfterReload).toHaveAttribute('aria-expanded', 'false');
    await expect
      .poll(
        () =>
          win.evaluate(() => {
            const raw = localStorage.getItem('condash:projects:section-collapse');
            return raw ? JSON.parse(raw)['links.2026-04-26-sample'] : undefined;
          }),
        { timeout: 5000 },
      )
      .toBe(false);
  } finally {
    await booted.cleanup();
  }
});

test('many-to-many — one project links two tabs; both rows survive, decoration drops to subtle', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const a = await spawnTab(win, 'printf "A\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    // Spawning a second tab moves the focus off the first — the card drops
    // from the strong to the subtle strength.
    await spawnTab(win, 'printf "B\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    // A THIRD, unlinked tab: now neither linked tab is focused, so the card
    // reads in the subtle strength (any-live) rather than strong (focused).
    await spawnTab(win, 'printf "C\n"; sleep 30');

    const card = sampleCard(win);
    const toggle = card.locator('button.linked-tabs-toggle');
    await expect(toggle.locator('.linked-tabs-toggle-count')).toHaveText('2');
    // Open the fold: both rows, in link order.
    await toggle.click();
    await expect(card.locator('.link-row')).toHaveCount(2);
    await expect(card.locator('.link-row-label')).toHaveText(['shell', 'shell']);
    await expect(card).toHaveClass(/linked-any/);
    await expect(card).not.toHaveClass(/linked-active/);

    // Focus the first linked tab again → strong state returns.
    await win.locator(`[data-sid="${a}"]`).click();
    await expect(card).toHaveClass(/linked-active/);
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

test('the focus arrow activates the linked tab', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const a = await spawnTab(win, 'printf "A\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    const b = await spawnTab(win, 'printf "B\n"; sleep 30');
    await expect(win.locator(`[data-sid="${b}"]`)).toHaveClass(/active/);

    // The focus arrow lives in the fold now — expand it first.
    await sampleCard(win).locator('button.linked-tabs-toggle').click();
    await sampleCard(win).locator('.link-row-focus').first().click();

    await expect(win.locator(`[data-sid="${a}"]`)).toHaveClass(/active/);
    await expect(win.locator(`[data-sid="${b}"]`)).not.toHaveClass(/active/);
  } finally {
    await booted.cleanup();
  }
});

test('unlink one from the fold clears exactly that relation; the last row removes the fold', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    await spawnTab(win, 'printf "A\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    const b = await spawnTab(win, 'printf "B\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    // Unlink lives in the fold — expand it and remove the first row.
    const toggle = sampleCard(win).locator('button.linked-tabs-toggle');
    await toggle.click();
    await expect(sampleCard(win).locator('.link-row')).toHaveCount(2);
    await sampleCard(win).locator('.link-row-unlink').first().click();

    // One row left → the fold stays open; the header drops to "1".
    await expect(sampleCard(win).locator('.link-row')).toHaveCount(1);
    await expect(toggle.locator('.linked-tabs-toggle-count')).toHaveText('1');
    await expect
      .poll(() => linksOnDisk(win), { timeout: 5000 })
      .toMatchObject({ '2026-04-26-sample': { [b]: { label: 'shell' } } });

    // Unlink the last tab → the whole fold disappears (no links, no fold —
    // no popover-style close logic needed), and the decoration with it.
    await sampleCard(win).locator('.link-row-unlink').click();
    await expect(sampleCard(win).locator('button.linked-tabs-toggle')).toHaveCount(0);
    await expect(sampleCard(win)).not.toHaveClass(/linked-any/);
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

    // Unlink ALL — both cards lose their link surface in one write. The fold
    // toggle is the card's only signal now, so its disappearance is the "no
    // rows" assertion.
    await menu
      .locator('.terminal-tab-context-menu-item', { hasText: 'Unlink all projects (2)' })
      .click();
    await expect(sampleCard(win).locator('button.linked-tabs-toggle')).toHaveCount(0);
    await expect(
      win.locator('article.row', { hasText: 'Alpha project' }).locator('button.linked-tabs-toggle'),
    ).toHaveCount(0);
    await expect(sampleCard(win)).not.toHaveClass(/linked-any/);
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
    await expect(sampleCard(win).locator('button.linked-tabs-toggle')).toHaveCount(0);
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

test('hovering a linked tab lists its projects in the popover (no Dashboard needed)', async () => {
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

test('closing a tab clears every relation of it — the fold and decoration go away', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');
    await sampleCard(win).locator('.link-button').click();
    const toggle = sampleCard(win).locator('button.linked-tabs-toggle');
    await expect(toggle.locator('.linked-tabs-toggle-count')).toHaveText('1');

    await win.evaluate((sid) => window.condash.termClose(sid), tab);

    // The fold is the card's only link surface — its disappearance is the
    // "rows gone" signal, and with it the decoration.
    await expect(sampleCard(win).locator('button.linked-tabs-toggle')).toHaveCount(0);
    await expect(sampleCard(win)).not.toHaveClass(/linked-any/);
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
    await expect(
      sampleCard(win).locator('button.linked-tabs-toggle .linked-tabs-toggle-count'),
    ).toHaveText('1');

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
    // The fold opens to the re-pointed relation: one row, and the label
    // captured at link time ('shell') rides the re-point untouched.
    await sampleCard(win).locator('button.linked-tabs-toggle').click();
    await expect(sampleCard(win).locator('.link-row')).toHaveCount(1);
    await expect(sampleCard(win).locator('.link-row-label')).toHaveText('shell');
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
    await card.locator('.action-dropdown-button').click();
    const menu = win.locator('.action-dropdown-menu');
    await menu.waitFor({ state: 'visible' });
    await menu.locator('.action-dropdown-menu-item').filter({ hasText: 'Work on' }).click();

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
    const menu = win.locator('.action-dropdown-menu');
    const alphaCard = win.locator('article.row', { hasText: 'Alpha project' });

    const fire = async (card: ReturnType<typeof sampleCard>, label: string): Promise<void> => {
      await card.locator('.action-dropdown-button').click();
      await menu.waitFor({ state: 'visible' });
      await menu.locator('.action-dropdown-menu-item').filter({ hasText: label }).click();
    };

    // Two different cards, so the flagless assertion is not vacuous: firing the
    // flagged one on the OTHER card gives a positive signal that the pipeline
    // ran, and only then is the first card's absence from the map evidence.
    await fire(sampleCard(win), 'Plain review');
    await fire(alphaCard, 'Linking review');

    await expect(alphaCard).toHaveClass(/linked-active/);
    await expect
      .poll(() => linksOnDisk(win), { timeout: 5000 })
      .toEqual({ '2026-04-20-alpha': { [tab]: { label: 'shell', linkedAt: expect.any(String) } } });
    await expect(sampleCard(win)).not.toHaveClass(/linked-any/);
  } finally {
    await booted.cleanup();
  }
});
