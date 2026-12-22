import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * Card family + active-tab decoration, as the redesign renders it (note 05
 * Direction 2).
 *
 * The redesign dropped the family's directional frame edges (solid left /
 * dashed right) and the title tint: a family's presence now survives as ONE
 * quiet channel — the relations zone's hairline divider, which tints with the
 * family's stable hue on any card that is in a family (`in-family` +
 * `.proj-family-<n>`) and stays an ordinary neutral hairline on a standalone
 * card. Cards keep the semantics-only relation classes (`is-parent` /
 * `is-subproject`) with no border geometry of their own; the card's 3px left
 * edge belongs to the STATUS, never to the family.
 *
 * Projects linked to the FOCUSED terminal tab keep the Linked-tabs fold and
 * additionally wear a plain accent state on the whole card — a 1px accent
 * inset ring with the background left neutral (note 05 retired the earlier
 * tinted-background + ring double treatment) — distinct from the family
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

test('a family card keeps the semantics classes but no frame geometry of its own', async () => {
  const booted = await bootApp({ prepare: prepareHierarchy });
  try {
    const win = booted.window;
    const parent = cardTitled(win, 'Root plan');
    const child = cardTitled(win, 'Leaf impl');
    const mid = cardTitled(win, 'Mid plan');
    await expect(parent).toHaveClass(/is-parent/);
    await expect(child).toHaveClass(/is-subproject/);
    await expect(mid).toHaveClass(/is-parent/);
    await expect(mid).toHaveClass(/is-subproject/);
    // The old directional frame is gone: top/bottom hairlines are shared row
    // chrome (1px, identical on every card), and neither side carries a 3px
    // family edge. The 3px edge belongs to the status, not the family.
    for (const card of [parent, child, mid]) {
      await expect(card).toHaveCSS('border-top-width', '1px');
      await expect(card).toHaveCSS('border-bottom-width', '0px');
      await expect(card).toHaveCSS('border-right-width', '0px');
    }
  } finally {
    await booted.cleanup();
  }
});

test('the 3px left edge carries the status colour on every card, family or not', async () => {
  const booted = await bootApp({ prepare: prepareHierarchy });
  try {
    const win = booted.window;
    const sample = cardTitled(win, 'Sample project');
    const child = cardTitled(win, 'Leaf impl');
    for (const card of [sample, child]) {
      await expect(card).toHaveCSS('border-left-width', '3px');
      await expect(card).toHaveCSS('border-left-style', 'solid');
    }
    // Same hue on a standalone card and on a subproject: the edge reads the
    // status (both fixtures are `now`), never the family.
    const sampleEdge = await sample.evaluate((el) => getComputedStyle(el).borderLeftColor);
    expect(await child.evaluate((el) => getComputedStyle(el).borderLeftColor)).toBe(sampleEdge);
    expect(sampleEdge).not.toBe('rgba(0, 0, 0, 0)');
  } finally {
    await booted.cleanup();
  }
});

test('a family card tints its relations divider with the family hue; a standalone card stays neutral', async () => {
  const booted = await bootApp({ prepare: prepareHierarchy });
  try {
    const win = booted.window;
    // The relations zone renders on a card with a resolved parent…
    const child = cardTitled(win, 'Leaf impl');
    await expect(child).toHaveClass(/in-family/);
    await expect(child).toHaveClass(/proj-family-\d+/);
    const relations = child.locator('.row-relations');
    await expect(relations).toBeVisible();
    // …and the divider carries the family's stable hue — a real colour, and
    // not the neutral border token a standalone card's divider keeps.
    const familyDivider = await relations.evaluate((el) => getComputedStyle(el).borderTopColor);
    expect(familyDivider).not.toBe('rgba(0, 0, 0, 0)');
    // Match on the card's own title, not any text on the card — a child's
    // "Part of" banner carries its parent's title too.
    const sample = cardTitled(win, 'Sample project');
    await expect(sample).not.toHaveClass(/in-family/);
    const neutralDivider = await sample.evaluate((el) => {
      // A standalone card renders no relations zone; the hue to compare is
      // the resolved --row-stripe the zone WOULD have tinted with, read off
      // the card's own custom property.
      return getComputedStyle(el).getPropertyValue('--row-stripe').trim();
    });
    const familyStripe = await child.evaluate((el) =>
      getComputedStyle(el).getPropertyValue('--row-stripe').trim(),
    );
    expect(familyStripe).not.toBe(neutralDivider);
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
    // background stays exactly neutral (note 05's decision against the
    // tinted-background + ring double treatment). The unlinked sibling
    // stays bare.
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

test('the whole-card highlight coexists with the family divider on a linked mid-tree card', async () => {
  const booted = await bootApp({ prepare: prepareHierarchy });
  try {
    const win = booted.window;
    await spawnTab(win, 'printf "READY\n"; sleep 30');
    const mid = cardTitled(win, 'Mid plan');
    await mid.locator('.link-button').click();

    // The ring must not displace the family channel: the linked mid-tree
    // card keeps its in-family classes and its relations divider while the
    // plain accent hairline rings the whole card on top of them.
    await expect(mid).toHaveClass(/linked-active/);
    await expect(mid).toHaveClass(/in-family/);
    await expect(mid).toHaveClass(/proj-family-\d+/);
    await expect(mid).toHaveCSS('border-left-width', '3px');
    expect(await mid.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');
  } finally {
    await booted.cleanup();
  }
});
