import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/**
 * Card frame + active-tab decoration.
 *
 * Every card has the same even neutral frame, whatever its status and its family:
 * the section header shows the first, the tree the second. A project linked to
 * the FOCUSED terminal tab wears a 1px accent inset ring, its background left
 * neutral.
 *
 * The assertions read computed styles as well as classes, since a class alone
 * does not prove that anything is drawn.
 */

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

test('parents, children and standalone cards share one neutral frame', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const items = [
        ['2026-04-20-plan', 'status: now', 'Plan'],
        ['2026-04-21-child', 'status: now\nparent: 2026-04-20-plan', 'Child'],
        ['2026-04-24-later-item', 'status: later', 'Later item'],
      ];
      for (const [slug, header, title] of items) {
        const dir = join(conceptionDir, 'projects', '2026-04', slug);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, 'README.md'),
          `---\ndate: ${slug.slice(0, 10)}\nkind: project\n${header}\n---\n\n# ${title}\n`,
          'utf8',
        );
      }
    },
  });
  try {
    const win = booted.window;
    await expect(cardTitled(win, 'Child')).toBeVisible();
    const frameOf = (title: string) =>
      cardTitled(win, title).evaluate((element) => {
        const { borderWidth, borderStyle, borderColor, padding } = getComputedStyle(element);
        return { borderWidth, borderStyle, borderColor, padding };
      });
    const standalone = await frameOf('Sample project');
    expect(standalone).toMatchObject({ borderWidth: '1px', borderStyle: 'solid' });
    for (const title of ['Plan', 'Child', 'Later item']) {
      expect(await frameOf(title)).toEqual(standalone);
    }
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
