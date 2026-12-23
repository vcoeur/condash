import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * Card family + active-tab decoration.
 *
 * The card's frame carries the hierarchy and nothing else: a solid 3px LEFT
 * edge means "has subprojects", a dashed 3px RIGHT edge means "has a parent", a
 * mid-tree card wears both, all in the family's shared hue. A standalone card
 * keeps its even neutral hairline, whatever its status — the status is the
 * section header's to show.
 *
 * Projects linked to the FOCUSED terminal tab keep the Linked-tabs fold and
 * additionally wear a plain accent state on the whole card — a 1px accent
 * inset ring with the background left neutral — distinct from the family
 * hue, hover, focus and star states.
 *
 * These specs assert the classes AND the computed geometry, so a regression
 * that keeps the class but drops the geometry (or vice versa) still fails.
 * The border assertions are computed styles from getComputedStyle, not the
 * class list, because the classes only drive the CSS — the geometry is the
 * contract the design pins.
 */

// A three-level family: root-plan (parent-only), leaf-impl (child-only),
// mid-plan (both — root-plan's child AND mid-child's parent) and mid-child
// (child-only). The built-in `2026-04-26-sample` fixture stays standalone.
const prepareHierarchy = async (conceptionDir: string): Promise<void> => {
  const month = join(conceptionDir, 'projects', '2026-04');
  await mkdir(join(month, '2026-04-20-root-plan'), { recursive: true });
  await writeFile(
    join(month, '2026-04-20-root-plan', 'README.md'),
    `---\ndate: 2026-04-20\nkind: project\nstatus: now\n---\n\n# Root plan\n\n## Goal\n\nParent-only fixture.\n`,
    'utf8',
  );
  await mkdir(join(month, '2026-04-21-leaf-impl'), { recursive: true });
  await writeFile(
    join(month, '2026-04-21-leaf-impl', 'README.md'),
    `---\ndate: 2026-04-21\nkind: project\nstatus: now\nparent: 2026-04-20-root-plan\n---\n\n# Leaf impl\n\n## Goal\n\nChild-only fixture.\n`,
    'utf8',
  );
  await mkdir(join(month, '2026-04-22-mid-plan'), { recursive: true });
  await writeFile(
    join(month, '2026-04-22-mid-plan', 'README.md'),
    `---\ndate: 2026-04-22\nkind: project\nstatus: now\nparent: 2026-04-20-root-plan\n---\n\n# Mid plan\n\n## Goal\n\nMid-tree fixture.\n`,
    'utf8',
  );
  await mkdir(join(month, '2026-04-23-mid-child'), { recursive: true });
  await writeFile(
    join(month, '2026-04-23-mid-child', 'README.md'),
    `---\ndate: 2026-04-23\nkind: project\nstatus: now\nparent: 2026-04-22-mid-plan\n---\n\n# Mid child\n\n## Goal\n\nMid-tree leaf fixture.\n`,
    'utf8',
  );
};

// A standalone sibling of the sample card, for "the highlight is off the
// neutral cards" comparisons.
const prepareSibling = async (conceptionDir: string): Promise<void> => {
  const dir = join(conceptionDir, 'projects', '2026-04', '2026-04-20-alpha');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'README.md'),
    `---\ndate: 2026-04-20\nkind: project\nstatus: now\n---\n\n# Alpha project\n\n## Goal\n\nStandalone sibling fixture.\n`,
    'utf8',
  );
};

// A long-running `my`-side shell tab, so the pointer is parked away from the
// cards while computed styles are read.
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

const cardTitled = (window: Page, title: string) =>
  window.locator('article.row', { has: window.locator('.title-text', { hasText: title }) });

/** The card's rendered frame: per-side width and style, plus the edge colours. */
const frameOf = (card: Locator) =>
  card.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      left: `${style.borderLeftWidth} ${style.borderLeftStyle}`,
      right: `${style.borderRightWidth} ${style.borderRightStyle}`,
      top: `${style.borderTopWidth} ${style.borderTopStyle}`,
      leftColor: style.borderLeftColor,
      rightColor: style.borderRightColor,
      topColor: style.borderTopColor,
    };
  });

test('the frame edges encode the hierarchy: solid left = parent, dashed right = child, both = mid-tree', async () => {
  const booted = await bootApp({ prepare: prepareHierarchy });
  try {
    const win = booted.window;
    await expect(cardTitled(win, 'Mid plan')).toHaveClass(/is-parent/);
    const parent = await frameOf(cardTitled(win, 'Root plan'));
    const child = await frameOf(cardTitled(win, 'Leaf impl'));
    const mid = await frameOf(cardTitled(win, 'Mid plan'));
    const standalone = await frameOf(cardTitled(win, 'Sample project'));

    expect(parent).toMatchObject({ left: '3px solid', right: '1px solid', top: '1px solid' });
    expect(child).toMatchObject({ left: '1px solid', right: '3px dashed', top: '1px solid' });
    expect(mid).toMatchObject({ left: '3px solid', right: '3px dashed', top: '1px solid' });
    expect(standalone).toMatchObject({ left: '1px solid', right: '1px solid', top: '1px solid' });

    // One hue for the whole family, on the directional edges only.
    expect(parent.leftColor).not.toBe(standalone.leftColor);
    expect(child.rightColor).toBe(parent.leftColor);
    expect(mid.leftColor).toBe(parent.leftColor);
    expect(mid.rightColor).toBe(parent.leftColor);
    for (const frame of [parent, child, mid]) expect(frame.topColor).toBe(standalone.topColor);

    // The relations divider stays neutral: the hue has a single channel.
    expect(
      await cardTitled(win, 'Leaf impl')
        .locator('.row-relations')
        .evaluate((el) => getComputedStyle(el).borderTopColor),
    ).toBe(standalone.topColor);
  } finally {
    await booted.cleanup();
  }
});

test('the frame never carries the status, and a dangling parent keeps a neutral dashed edge', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      await prepareHierarchy(conceptionDir);
      const month = join(conceptionDir, 'projects', '2026-04');
      await mkdir(join(month, '2026-04-24-later-item'), { recursive: true });
      await writeFile(
        join(month, '2026-04-24-later-item', 'README.md'),
        `---\ndate: 2026-04-24\nkind: project\nstatus: later\n---\n\n# Later item\n`,
        'utf8',
      );
      await mkdir(join(month, '2026-04-25-orphan'), { recursive: true });
      await writeFile(
        join(month, '2026-04-25-orphan', 'README.md'),
        `---\ndate: 2026-04-25\nkind: project\nstatus: now\nparent: 2026-01-01-never-existed\n---\n\n# Orphan\n`,
        'utf8',
      );
    },
  });
  try {
    const win = booted.window;
    await expect(cardTitled(win, 'Orphan')).toHaveClass(/is-subproject/);
    const nowCard = await frameOf(cardTitled(win, 'Sample project'));
    expect(await frameOf(cardTitled(win, 'Later item'))).toEqual(nowCard);

    const orphan = await frameOf(cardTitled(win, 'Orphan'));
    expect(orphan.right).toBe('3px dashed');
    const neutral = await win.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.color = 'var(--border-strong)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(orphan.rightColor).toBe(neutral);
  } finally {
    await booted.cleanup();
  }
});

test('a card linked to the focused tab wears the whole-card highlight, and it clears when focus leaves', async () => {
  const booted = await bootApp({ prepare: prepareSibling });
  try {
    const win = booted.window;
    const tab = await spawnTab(win, 'printf "READY\n"; sleep 30');
    const sample = cardTitled(win, 'Sample project');
    const sibling = cardTitled(win, 'Alpha project');

    // Pointer at the window corner so :hover never skews a computed style —
    // the card under the pointer matches .row:hover / .row.linked-active:hover.
    await win.mouse.move(0, 0);
    const neutralBg = await sample.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(neutralBg).not.toBe('');
    expect(await sibling.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(neutralBg);

    // Link the focused tab → the strong state AND the plain accent state on
    // the whole card: a 1px accent inset ring around the card while the
    // background stays exactly neutral. The unlinked sibling stays bare.
    await sample.locator('.link-button').click();
    await expect(sample).toHaveClass(/linked-any/);
    await expect(sample).toHaveClass(/linked-active/);
    await win.mouse.move(0, 0);
    expect(await sample.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(neutralBg);
    expect(await sample.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');
    expect(await sibling.evaluate((el) => getComputedStyle(el).boxShadow)).not.toContain('inset');

    // Focus moves to a NEW, unlinked tab → the ring clears and the background
    // stays neutral; the card keeps only the subtle fold accent.
    await spawnTab(win, 'printf "B\n"; sleep 30');
    await win.mouse.move(0, 0);
    await expect(sample).not.toHaveClass(/linked-active/);
    expect(await sample.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(neutralBg);
    expect(await sample.evaluate((el) => getComputedStyle(el).boxShadow)).not.toContain('inset');
    void tab;
  } finally {
    await booted.cleanup();
  }
});

test('the whole-card highlight coexists with the family edges on a linked mid-tree card', async () => {
  const booted = await bootApp({ prepare: prepareHierarchy });
  try {
    const win = booted.window;
    await spawnTab(win, 'printf "READY\n"; sleep 30');
    const mid = cardTitled(win, 'Mid plan');
    await mid.locator('.link-button').click();

    // The ring must not displace the family channel: the linked mid-tree
    // card keeps both directional edges while the plain accent hairline rings
    // the whole card inside them.
    await expect(mid).toHaveClass(/linked-active/);
    await expect(mid).toHaveClass(/in-family/);
    await expect(mid).toHaveClass(/proj-family-\d+/);
    expect(await frameOf(mid)).toMatchObject({ left: '3px solid', right: '3px dashed' });
    expect(await mid.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');
  } finally {
    await booted.cleanup();
  }
});
