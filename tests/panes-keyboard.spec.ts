import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

/** The panes without a mouse: what takes the focus, what a key does there, and where the
 *  focus goes afterwards. Real key presses only. */

const run = promisify(execFile);
const PROJECT = '2026-05-02-orchard';
const BRANCHES = ['graft-pears', 'prune-roses'];
/** Set it to a folder to get a picture of each focused control in both themes. */
const picturesDir = process.env.CONDASH_PANES_PICTURES;

async function seed(root: string): Promise<void> {
  const files: Record<string, string> = {
    [`projects/2026-05/${PROJECT}/README.md`]:
      '---\ndate: 2026-05-02\nkind: project\nstatus: now\n---\n\n# Orchard plan\n\n## Steps\n\n- [ ] Draw the rows\n- [~] Order the trees\n- [x] Measure the field\n',
    'projects/2026-05/2026-05-01-hedge/README.md':
      '---\ndate: 2026-05-01\nkind: project\nstatus: review\n---\n\n# Hedge\n',
    'knowledge/compost.md':
      '# Compost\n\n**Verified:** 2026-05-01 by a test.\n\nTurn the zebrawood heap twice a month.\n',
    'knowledge/topics/index.md': '# Topics\n\nEvery topic.\n',
    'knowledge/topics/pruning.md': '# Pruning\n\nCut above an outer bud.\n',
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

/** Two repositories that run for ever, one with two more branches. */
async function seedRepos(root: string): Promise<void> {
  await seed(root);
  for (const name of ['cedar', 'maple']) {
    const repo = join(root, 'workspace', name);
    const git = (...args: string[]) =>
      run('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', ...args]);
    await mkdir(repo, { recursive: true });
    await writeFile(join(repo, 'run.sh'), 'while :; do sleep 1; done\n');
    await git('init', '-b', 'main');
    await git('add', '.');
    await git('-c', 'commit.gpgsign=false', 'commit', '-m', 'Start');
    if (name === 'maple') continue;
    for (const branch of BRANCHES)
      await git('worktree', 'add', '-b', branch, join(root, 'worktrees', branch, name));
  }
  await writeFile(
    join(root, '.condash', 'settings.json'),
    JSON.stringify({
      workspace_path: join(root, 'workspace'),
      worktrees_path: join(root, 'worktrees'),
      repositories: ['cedar', 'maple'].map((name) => ({ name, run: '/bin/bash ./run.sh' })),
    }),
  );
}

const boot = (working: string, theme = 'light', prepare = seed): Promise<BootedApp> =>
  bootApp({
    prepare,
    globalConfig: {
      theme,
      layout: { projects: true, working, terminal: false },
      treeExpansion: { knowledge: ['topics'] },
      terminal: { shell: '/bin/bash', memory: { enabled: false, appScope: { enabled: false } } },
    },
  });

/** The control has the focus, with the ring of the cards. */
async function expectRing(control: Locator, drawnOn = control): Promise<void> {
  await expect(control).toBeFocused();
  await expect(drawnOn).toHaveCSS('outline-style', 'solid');
  await expect(drawnOn).toHaveCSS('outline-width', '2px');
}

/** Hold a key down: the first press, then the repeats that a keyboard sends. */
async function hold(page: Page, key: string): Promise<void> {
  for (let presses = 0; presses < 4; presses++) await page.keyboard.down(key);
  await page.keyboard.up(key);
}

const section = (page: Page, status: string) =>
  page.locator(`.group-block[data-status="${status}"]`);
const knowledgeCard = (page: Page, title: string) =>
  page.locator('.knowledge-card', { hasText: title });
const note = (page: Page) => page.locator('.note-modal');

test('the text of a step is edited with Enter, and takes the focus back', async () => {
  const booted = await boot('code');
  try {
    const page = booted.window;
    await page.locator('article.row', { hasText: 'Orchard plan' }).focus();
    await page.keyboard.press('Enter');
    const step = page.locator('.step:visible').first();
    const text = step.locator('.step-text');
    const field = step.locator('input');
    const steps = async () =>
      (
        await readFile(
          join(booted.conceptionDir, 'projects', '2026-05', PROJECT, 'README.md'),
          'utf8',
        )
      )
        .split('\n')
        .filter((line) => line.startsWith('- ['));

    await step.locator('.step-toggle').focus();
    await page.keyboard.press('Tab');
    await expectRing(text);
    await hold(page, 'Enter');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Draw the rows');
    await page.keyboard.press('End');
    await page.keyboard.type(' twice');
    await page.keyboard.press('Escape');
    await expectRing(text);
    await expect(text).toHaveText('Draw the rows');

    await page.keyboard.press('Space');
    await expect(field).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' again');
    // Still down once it has saved, it does not open the field again.
    await page.keyboard.down('Enter');
    await expect(text).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expectRing(text);
    await expect(text).toHaveText('Draw the rows again');
    await expect.poll(async () => (await steps())[0]).toBe('- [ ] Draw the rows again');

    // A marker held down moves on by one state.
    await page.keyboard.press('Shift+Tab');
    const marker = step.getByRole('button', { name: 'Draw the rows again: todo' });
    await expect(marker).toBeFocused();
    await hold(page, 'Enter');
    await expect(step.locator('.step-toggle')).toBeFocused();
    await expect(step.locator('.step-toggle')).toHaveAttribute(
      'aria-label',
      'Draw the rows again: doing',
    );
    await expect.poll(async () => (await steps())[0]).toBe('- [~] Draw the rows again');
  } finally {
    await booted.cleanup();
  }
});

/** Drag the mouse, and return the text that it selects. */
async function drag(page: Page, from: [number, number], to: [number, number]): Promise<string> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
  return page.evaluate(() => getSelection()!.toString());
}

test('a drag over several steps selects their text', async () => {
  const booted = await boot('code');
  try {
    const page = booted.window;
    await page.locator('article.row', { hasText: 'Orchard plan' }).click();
    const texts = page.locator('.step-text:visible');
    const field = page.locator('.step input:visible');
    await expect(texts).toHaveCount(3);
    const first = (await texts.first().boundingBox())!;
    const last = (await texts.last().boundingBox())!;
    const selected = await drag(
      page,
      [first.x + 5, first.y + first.height / 2],
      [last.x + last.width - 5, last.y + last.height / 2],
    );
    expect(selected).toContain('Order the trees');
    expect(selected).toContain('Measure the');
    await expect(field).toHaveCount(0);

    // Inside one step, a drag ends as a click there: it edits the step.
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await drag(
      page,
      [first.x + 5, first.y + first.height / 2],
      [first.x + first.width - 5, first.y + first.height / 2],
    );
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Draw the rows');
  } finally {
    await booted.cleanup();
  }
});

test('a Knowledge card opens with Enter and Space, and takes the focus back', async () => {
  const booted = await boot('knowledge');
  try {
    const page = booted.window;
    const compost = knowledgeCard(page, 'Compost');
    const pruning = knowledgeCard(page, 'Pruning');
    await page.locator('.tree-dir-header[data-root="false"] .tree-dir-action').last().focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('.knowledge-special-file').last()).toBeFocused();
    await page.keyboard.press('Tab');
    await expectRing(pruning);
    await page.keyboard.press('Tab');
    await expectRing(compost);
    await expect(compost).toHaveAccessibleName(/Compost.*2026-05-01.*zebrawood/);
    for (const key of ['Enter', 'Space']) {
      await hold(page, key);
      await expect(note(page)).toContainText('zebrawood');
      await page.keyboard.press('Escape');
      await expect(note(page)).toHaveCount(0);
      await expectRing(compost);
    }
    await pruning.click();
    await expect(note(page)).toContainText('outer bud');
    await page.keyboard.press('Escape');
    await expect(note(page)).toHaveCount(0);
    await expect(pruning).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the arrow of a Knowledge folder names it, says its state and keeps the focus', async () => {
  const booted = await boot('knowledge');
  try {
    const page = booted.window;
    const arrow = page.getByRole('button', { name: 'topics', exact: true });
    await arrow.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expectRing(arrow);
    await expect(arrow).toHaveAttribute('aria-expanded', 'true');
    await hold(page, 'Enter');
    await expect(arrow).toHaveAttribute('aria-expanded', 'false');
    await expect(knowledgeCard(page, 'Pruning')).toHaveCount(0);
    await expectRing(arrow);
  } finally {
    await booted.cleanup();
  }
});

test('a section of the Projects pane folds with Enter and Space', async () => {
  const booted = await boot('code');
  try {
    const page = booted.window;
    const review = section(page, 'review');
    const header = review.locator('.group-header');
    const button = review.getByRole('button', { name: 'Section review, 1 item' });
    const card = review.locator('article.row');
    await card.focus();
    await page.keyboard.press('Shift+Tab');
    await expectRing(button, header);
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    for (const key of ['Enter', 'Space']) {
      await hold(page, key);
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await expect(card).toHaveCount(0);
      await page.keyboard.press(key);
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await expect(card).toHaveCount(1);
      await expectRing(button, header);
    }

    // An empty section has nothing to fold: Tab goes past it.
    await card.focus();
    const stops: string[] = [];
    for (let presses = 0; presses < 8; presses++) {
      await page.keyboard.press('Tab');
      stops.push(
        await page.evaluate(
          () => document.activeElement!.closest<HTMLElement>('.group-block')?.dataset.status ?? '',
        ),
      );
    }
    expect(stops).not.toContain('later');

    // Its last card gone, the section keeps the focus, and its button nothing to do.
    await card.focus();
    await page.keyboard.press('Control+5');
    await expect(card).toHaveCount(0);
    const empty = review.locator('.group-toggle');
    await expectRing(empty, header);
    await expect(empty).not.toHaveAttribute('aria-expanded');
    await page.keyboard.press('Enter');
    await expect(empty).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(section(page, 'now').locator(':focus')).toHaveCount(1);
  } finally {
    await booted.cleanup();
  }
});

test('a click anywhere on the header of a section folds it once and focuses it', async () => {
  const booted = await boot('code');
  try {
    const page = booted.window;
    const review = section(page, 'review');
    const button = review.locator('.group-toggle');
    let isOpen = true;
    // Its name, its empty part, then two corners: its padding and its bottom line.
    for (const [across, down] of [
      [0.1, 0.5],
      [0.95, 0.5],
      [0.002, 0.05],
      [0.998, 0.98],
    ]) {
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      // It moves as it folds.
      const box = (await review.locator('.group-header').boundingBox())!;
      await page.mouse.click(box.x + box.width * across, box.y + box.height * down);
      isOpen = !isOpen;
      await expect(button).toHaveAttribute('aria-expanded', String(isOpen));
      await expect(button).toBeFocused();
    }
    // Unlike other buttons, it does not change under the pointer.
    await button.hover();
    await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  } finally {
    await booted.cleanup();
  }
});

test('Run and Stop keep the focus, and a closed run gives it to the next one', async () => {
  test.setTimeout(60_000);
  const booted = await boot('code', 'light', seedRepos);
  try {
    const page = booted.window;
    const button = (verb: string, name: string) =>
      page.locator('.repo-row').getByRole('button', { name: `${verb} ${name} on main` });
    await expect(page.locator('.repo-row')).toHaveCount(2);

    await button('Run', 'cedar').focus();
    await hold(page, 'Enter');
    await expectRing(button('Stop', 'cedar'));
    await page.keyboard.press('Space');
    await expectRing(button('Run', 'cedar'));

    for (const name of ['cedar', 'maple']) {
      await button('Run', name).focus();
      await page.keyboard.press('Enter');
      await expectRing(button('Stop', name));
    }
    const runsTab = page.getByRole('tab', { name: 'Active runs 2' });
    await page.getByRole('tab', { name: 'Code', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(runsTab).toBeFocused();
    const rows = page.locator('.code-run-row');
    await rows.first().getByRole('button', { name: 'Stop cedar on main', exact: true }).focus();
    // Held down, it does not stop the next one too.
    await hold(page, 'Enter');
    await expect(rows).toHaveCount(1);
    await expectRing(rows.locator('.code-run-head'));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(rows).toHaveCount(0);
    await expectRing(page.getByRole('tab', { name: 'Active runs 0' }));
  } finally {
    await booted.cleanup();
  }
});

test('the branch filter has the keys of the other menus and stays open on a choice', async () => {
  const booted = await boot('code', 'light', seedRepos);
  try {
    const page = booted.window;
    const trigger = page.locator('.branch-filter-trigger');
    const menu = page.locator('.branch-filter-menu');
    const entries = menu.locator('button, input');
    await expect(trigger).toBeEnabled();
    await trigger.focus();
    await hold(page, 'Enter');
    await expect(menu).toBeVisible();
    await expect(entries).toHaveCount(2 + BRANCHES.length);
    await expectRing(entries.first());
    await page.keyboard.press('ArrowUp');
    await expectRing(entries.last());
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await expect(entries.nth(1)).toHaveText('None');
    await page.keyboard.press('Enter');
    await expect(menu).toBeVisible();
    await expect(page.locator('.branch-name', { hasText: BRANCHES[1] })).toHaveCount(0);

    await page.keyboard.press('End');
    await page.keyboard.press('Space');
    await expect(entries.last()).toBeChecked();
    await expectRing(entries.last());
    await expect(page.locator('.branch-name', { hasText: BRANCHES[1] })).toBeVisible();
    await expect(trigger).toHaveAccessibleName('Branches (1 pinned)');

    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expectRing(trigger);
    await page.keyboard.press('Space');
    await expect(entries.first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(menu).toHaveCount(0);
    await expectRing(trigger);
  } finally {
    await booted.cleanup();
  }
});

/** Open the note that has the word, from Search and with the keyboard. */
async function openFromSearch(booted: BootedApp, word: string): Promise<void> {
  const page = booted.window;
  await sendMenu(booted.app, 'search');
  await expect(page.getByRole('searchbox', { name: 'Search' })).toBeFocused();
  await page.keyboard.type(word);
  await expect(page.locator('.search-row')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await hold(page, 'Enter');
  await expect(page.locator('.search-modal')).toHaveCount(0);
  await expect(note(page)).toContainText(word);
  await expect(note(page).locator(':focus')).toHaveCount(1);
}

test('a Knowledge note opened from Search gives the focus to its card', async () => {
  const booted = await boot('knowledge');
  try {
    const page = booted.window;
    await expect(knowledgeCard(page, 'Compost')).toBeVisible();
    await openFromSearch(booted, 'zebrawood');
    await page.keyboard.press('Escape');
    await expect(note(page)).toHaveCount(0);
    await expectRing(knowledgeCard(page, 'Compost'));

    // Its folder closed, there is no card: the pane takes the focus, with its name.
    await page.getByRole('button', { name: 'topics', exact: true }).focus();
    await page.keyboard.press('Enter');
    await openFromSearch(booted, 'outer');
    await page.keyboard.press('Escape');
    await expect(note(page)).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Knowledge', exact: true })).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the status of an open project says whose it is', async () => {
  const booted = await boot('code');
  try {
    const page = booted.window;
    await page.locator('article.row', { hasText: 'Orchard plan' }).focus();
    await page.keyboard.press('Enter');
    const status = page.getByRole('button', { name: 'Status of Orchard plan: now' });
    await status.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expectRing(status);
  } finally {
    await booted.cleanup();
  }
});

for (const theme of ['light', 'dark']) {
  test(`pictures of the focused controls, ${theme}`, async () => {
    test.skip(!picturesDir, 'only with CONDASH_PANES_PICTURES');
    test.setTimeout(90_000);
    const booted = await boot('code', theme, seedRepos);
    try {
      const page = booted.window;
      await page.setViewportSize({ width: 1300, height: 760 });
      await mkdir(picturesDir!, { recursive: true });
      const shoot = async (name: string, control: Locator, area: Locator) => {
        await control.focus();
        // The ring shows after a key only.
        await page.keyboard.press('Shift');
        await expect(control).toBeFocused();
        await area.screenshot({ path: join(picturesDir!, `${name}-${theme}.png`) });
      };
      const right = page.locator('.right-side');
      await expect(page.locator('.branch-row')).toHaveCount(4);
      await shoot(
        'section',
        section(page, 'review').locator('.group-toggle'),
        page.locator('.projects-pane'),
      );
      await shoot('branches', page.locator('.branch-filter-trigger'), right);
      await page.keyboard.press('Enter');
      await expect(page.locator('.branch-filter-menu button').first()).toBeFocused();
      await shoot('branch-menu', page.locator('.branch-filter-menu input').first(), right);
      await shoot('branch-all', page.locator('.branch-filter-menu button').first(), right);
      await page.keyboard.press('Escape');
      const cedar = page.locator('.repo-row').first();
      await shoot('run', cedar.locator('.repo-action.run').first(), right);
      await page.keyboard.press('Enter');
      await shoot('stop', cedar.locator('.repo-action.stop'), right);
      await page.getByRole('tab', { name: 'Active runs 1' }).click();
      await shoot('run-row', page.locator('.code-run-head'), right);
      await shoot('run-row-stop', page.locator('.code-run-head .stop'), right);
      await sendMenu(booted.app, 'show-knowledge');
      await shoot('knowledge', knowledgeCard(page, 'Compost'), right);
      await shoot('folder', page.locator('.tree-dir-twisty:enabled').first(), right);
      await page.locator('article.row', { hasText: 'Orchard plan' }).click();
      await shoot('step', page.locator('.step-text:visible').nth(1), right);
      await shoot('step-marker', page.locator('.step-toggle:visible').nth(1), right);
      await shoot('status', page.locator('.status-select:visible'), right);
    } finally {
      await booted.cleanup();
    }
  });
}
