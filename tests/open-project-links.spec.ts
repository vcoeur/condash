import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { bootApp } from './fixtures/electron-app';

/**
 * What the rest of the window shows of the open project: its card, the mark of
 * its terminal, its name in the terminal bar, and its place in the Code pane.
 */

const execFileAsync = promisify(execFile);
const BRANCH = 'alpha-work';
const OTHER_BRANCH = 'charlie-work';
const LONG_TITLE = 'Bravo with a title much longer than the terminal bar has room for';

const git = (path: string, ...args: string[]) =>
  execFileAsync('git', [
    '-C',
    path,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.com',
    ...args,
  ]);

async function seed(root: string): Promise<void> {
  const projects: Record<string, { title: string; extra: string }> = {
    alpha: { title: 'Alpha', extra: `apps: ['#cedar/api']\nbranch: ${BRANCH}\n` },
    bravo: { title: LONG_TITLE, extra: `apps: ['#elm']\n` },
    // The same repository as Alpha, on another branch.
    charlie: { title: 'Charlie', extra: `apps: ['#cedar']\nbranch: ${OTHER_BRANCH}\n` },
  };
  for (const [name, { title, extra }] of Object.entries(projects)) {
    const dir = join(root, 'projects', '2026-05', `2026-05-01-${name}`);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: 2026-05-01\nkind: project\nstatus: now\n${extra}---\n\n# ${title}\n\n## Goal\n\nGoal.\n`,
    );
  }
  for (const name of ['amber', 'cedar', 'elm']) {
    const path = join(root, 'workspace', name);
    await mkdir(path, { recursive: true });
    await execFileAsync('git', ['init', '-b', 'main', path]);
    await writeFile(join(path, 'run.sh'), 'seq 1 200; exec sleep 120\n');
    await git(path, 'add', '.');
    await git(path, 'commit', '-m', 'Fixture');
  }
  for (const branch of [BRANCH, OTHER_BRANCH]) {
    const path = join(root, 'worktrees', branch, 'cedar');
    await git(join(root, 'workspace', 'cedar'), 'worktree', 'add', '-b', branch, path);
  }
  await writeFile(
    join(root, '.condash', 'settings.json'),
    JSON.stringify({
      workspace_path: join(root, 'workspace'),
      worktrees_path: join(root, 'worktrees'),
      repositories: ['amber', 'cedar', 'elm'].map((name) => ({
        name,
        run: '/bin/bash ./run.sh',
      })),
    }),
  );
}

const boot = (layout: Record<string, unknown> = {}) =>
  bootApp({
    prepare: seed,
    globalConfig: {
      selectedBranches: ['another-branch'],
      layout: { working: 'code', projects: true, terminal: false, ...layout },
      terminal: { shell: '/bin/bash', memory: { enabled: false, appScope: { enabled: false } } },
    },
  });

const card = (page: Page, title: string): Locator =>
  page.locator('article.row', { has: page.locator('.title-text', { hasText: title }) });
const tab = (page: Page, title: string): Locator =>
  page.locator('.project-tab-open', { hasText: title });
const back = (page: Page) => page.getByRole('button', { name: /^Back to/ }).click();
const linkedName = (page: Page): Locator => page.locator('.terminal-linked-project');

async function spawnTab(page: Page): Promise<string> {
  const { id } = await page.evaluate(() =>
    window.condash.termSpawn({ side: 'my', command: 'sleep 120' }),
  );
  await expect(page.locator(`.terminal-tabs [data-sid="${id}"]`)).toBeVisible();
  // Not its focus: opened from script, it leaves that on the control that has it.
  await expect(page.locator(`.terminal-tabs [data-sid="${id}"]`)).toHaveClass(/active/);
  return id;
}

/** Link a card to the active terminal tab. */
async function link(page: Page, title: string): Promise<void> {
  await card(page, title).hover();
  await card(page, title).locator('.link-button').click();
  await expect(card(page, title)).toHaveClass(/linked-active/);
}

test('the card on screen joins the right side, and keeps an outline behind a pane', async () => {
  const booted = await boot();
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1600, height: 900 });
    const join = page.locator('.open-card-join');
    const box = async (locator: Locator) => (await locator.boundingBox())!;
    const paint = (title: string) =>
      card(page, title).evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, border: style.borderTopColor };
      });
    const atRest = { box: await box(card(page, 'Alpha')), paint: await paint('Alpha') };

    await card(page, 'Alpha').click();
    await page.mouse.move(0, 0);
    await expect(card(page, 'Alpha')).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => paint('Alpha')).not.toEqual(atRest.paint);
    expect(await box(card(page, 'Alpha'))).toEqual(atRest.box);
    // The join spans from the card to the edge of the pane, at the card's height.
    const joined = await box(join);
    const list = await box(page.locator('.projects-list'));
    expect(joined.x).toBeLessThan(atRest.box.x + atRest.box.width);
    expect(joined.x + joined.width).toBeCloseTo(list.x + list.width, 0);
    expect(joined.y).toBeCloseTo(atRest.box.y, 0);
    expect(joined.height).toBeCloseTo(atRest.box.height, 0);
    expect(await join.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      (await paint('Alpha')).background,
    );

    // Nothing of it covers the section header.
    const header = page.locator('.group-block[data-status="now"] > .group-header');
    expect(
      await header.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    ).toBe(true);

    await back(page);
    await page.mouse.move(0, 0);
    await expect(card(page, 'Alpha')).toHaveClass(/behind-pane/);
    await expect.poll(async () => (await paint('Alpha')).background).toBe(atRest.paint.background);
    expect((await paint('Alpha')).border).not.toBe(atRest.paint.border);
    expect(await box(card(page, 'Alpha'))).toEqual(atRest.box);
    const joinHeight = () => join.evaluate((element) => element.getBoundingClientRect().height);
    expect(await joinHeight()).toBe(0);

    // In a folded section the card is gone, and nothing else changes.
    await tab(page, 'Alpha').click();
    await expect.poll(joinHeight).toBeGreaterThan(0);
    await header.click();
    await expect(card(page, 'Alpha')).toHaveCount(0);
    expect(await joinHeight()).toBe(0);
    await expect(page.locator('.project-title:visible')).toHaveText('Alpha');
  } finally {
    await booted.cleanup();
  }
});

test('a linked project is marked, and its name in the terminal bar opens it', async () => {
  const booted = await boot({ terminal: true });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1000, height: 900 });
    const first = await spawnTab(page);
    await expect(linkedName(page)).toHaveCount(0);
    await link(page, 'Alpha');
    await expect(linkedName(page)).toHaveText('Alpha');
    await expect(card(page, 'Alpha').locator('.linked-tabs-toggle svg')).toHaveCount(2);

    // The latest link gives the name.
    await link(page, 'Bravo');
    await expect(linkedName(page)).toHaveText(LONG_TITLE);
    const height = () =>
      page.locator('.terminal-header').evaluate((element) => element.clientHeight);
    const before = await height();
    expect(
      await linkedName(page)
        .locator('span')
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(true);

    await linkedName(page).click();
    await expect(page.locator('.project-title:visible')).toHaveText(LONG_TITLE);
    await expect(tab(page, 'Bravo')).toBeFocused();
    await expect(page.locator('.project-tab-terminal')).toHaveCount(1);
    await expect(linkedName(page)).toBeHidden();
    expect(await height()).toBe(before);

    // Another project on screen brings the name back.
    await card(page, 'Alpha').click();
    await expect(page.locator('.project-tab-terminal')).toHaveCount(2);
    await expect(linkedName(page)).toBeVisible();

    // A tab without a project has no name, and the bar keeps its tabs usable.
    await spawnTab(page);
    await expect(linkedName(page)).toHaveCount(0);
    await page.locator(`.terminal-tabs [data-sid="${first}"]`).click();
    await expect(linkedName(page)).toHaveText(LONG_TITLE);
  } finally {
    await booted.cleanup();
  }
});

test('the Code pane leads with the last project, and a running app survives the change', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  try {
    const page = booted.window;
    const names = page.locator('.repo-row .repo-name');
    const branches = page.locator('.for-project .branch-name');
    await expect(names).toHaveText([/amber/, /cedar/, /elm/]);
    await expect(page.locator('.branch-name', { hasText: BRANCH })).toHaveCount(0);

    await card(page, 'Bravo').click();
    await card(page, 'Alpha').click();
    await back(page);
    await expect(names).toHaveText([/cedar/, /amber/, /elm/]);
    await expect(page.locator('.repos-group-title')).toHaveText([
      'For this project',
      'Other repositories',
    ]);
    // Its branch shows although the filter leaves it out.
    await expect(branches).toHaveText(['main', BRANCH]);

    for (const name of ['amber', 'cedar', 'elm']) {
      await page
        .locator('.repo-row', { hasText: name })
        .getByRole('button', { name: 'Run', exact: true })
        .first()
        .click();
    }
    await page.getByRole('tab', { name: /^Active runs 3/ }).click();
    const runs = page.locator('.code-run-head .repo');
    await expect(runs).toHaveText([/cedar/, /amber/, /elm/]);
    const amber = page.locator('.code-run-row', { hasText: 'amber' });
    await amber.locator('.code-run-head').click();
    await expect(amber.locator('.xterm')).toBeVisible();
    await amber.locator('.xterm').evaluate((element) => element.setAttribute('data-kept', ''));

    // Closing its tab makes the other project the last one.
    await page.getByRole('button', { name: 'Close Alpha', exact: true }).click();
    await expect(runs).toHaveText([/elm/, /amber/, /cedar/]);
    await expect(amber.locator('.xterm[data-kept]')).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Active runs 3/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  } finally {
    await booted.cleanup();
  }
});

test('a card of the last project follows its branch, and keeps its running app', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  try {
    const page = booted.window;
    const cedar = page.locator('.for-project .repo-row', { hasText: 'cedar' });
    const branches = cedar.locator('.branch-name');
    await card(page, 'Charlie').click();
    await card(page, 'Alpha').click();
    await back(page);
    await expect(branches).toHaveText(['main', BRANCH]);
    await expect(cedar.locator('.project-branch')).toContainText(BRANCH);
    await cedar.evaluate((element) => element.setAttribute('data-kept', ''));

    await cedar.getByRole('button', { name: 'Run', exact: true }).first().click();
    await page.getByRole('tab', { name: /^Active runs 1/ }).click();
    const run = page.locator('.code-run-row', { hasText: 'cedar' });
    await run.locator('.code-run-head').click();
    await expect(run.locator('.xterm')).toBeVisible();
    await run.locator('.xterm').evaluate((element) => element.setAttribute('data-kept', ''));

    // Charlie becomes the last project, on the same repository.
    await page.getByRole('button', { name: 'Close Alpha', exact: true }).click();
    await expect(run.locator('.xterm[data-kept]')).toBeVisible();
    await page.getByRole('tab', { name: 'Code', exact: true }).click();
    await expect(branches).toHaveText(['main', OTHER_BRANCH]);
    await expect(cedar.locator('.project-branch')).toContainText(OTHER_BRANCH);
    await expect(page.locator('.for-project .repo-row[data-kept]')).toHaveCount(1);
  } finally {
    await booted.cleanup();
  }
});

test('the name in the terminal bar never changes the size of the terminal', async () => {
  test.setTimeout(120_000);
  const booted = await boot({ terminal: true });
  try {
    const page = booted.window;
    const ids: string[] = [];
    for (let index = 0; index < 10; index += 1) ids.push(await spawnTab(page));
    const select = (id: string) => page.locator(`.terminal-tabs [data-sid="${id}"]`).click();
    const sizes = () =>
      page
        .locator('.terminal-header, .terminal-host')
        .evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().height),
        );
    // At one of these widths at least, the name decides whether the tabs wrap.
    const sweep = async () => {
      const measured: number[][] = [];
      for (let width = 700; width <= 1500; width += 50) {
        await page.setViewportSize({ width, height: 900 });
        measured.push(await sizes());
      }
      return measured;
    };
    const tabWidths = () =>
      page
        .locator('.terminal-tabs .terminal-tab')
        .evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().width),
        );
    const unlinked = await sweep();
    const widths = await tabWidths();
    expect(new Set(unlinked.map(String)).size).toBeGreaterThan(1);

    await link(page, 'Alpha');
    await expect(linkedName(page)).toHaveText('Alpha');
    expect(await sweep()).toEqual(unlinked);
    await link(page, 'Bravo');
    await expect(linkedName(page)).toHaveText(LONG_TITLE);
    await expect(linkedName(page)).toHaveAttribute('title', new RegExp(LONG_TITLE));
    expect(await sweep()).toEqual(unlinked);
    // Another tab is selected too, which must not change where the tabs wrap.
    await select(ids[0]);
    await expect(linkedName(page)).toHaveCount(0);
    expect(await tabWidths()).toEqual(widths);
    expect(await sweep()).toEqual(unlinked);

    // Two columns: the name shows in the active one only.
    await page.evaluate((right) => {
      const key = 'condash:term:meta:v1';
      const meta = JSON.parse(localStorage.getItem(key) ?? '{}');
      for (const id of right) meta[id] = { ...meta[id], column: 'right' };
      localStorage.setItem(key, JSON.stringify(meta));
    }, ids.slice(5));
    await page.reload();
    await expect(page.locator('.terminal-column')).toHaveCount(2);
    await select(ids[9]);
    await expect(linkedName(page)).toHaveText(LONG_TITLE);
    const linkedActive = await sweep();
    await select(ids[0]);
    await expect(linkedName(page)).toHaveCount(0);
    expect(await sweep()).toEqual(linkedActive);
  } finally {
    await booted.cleanup();
  }
});

test('the terminal bar names the latest linked project that still exists', async () => {
  const booted = await boot({ terminal: true });
  try {
    const page = booted.window;
    await spawnTab(page);
    await link(page, 'Alpha');
    await link(page, 'Charlie');
    await expect(linkedName(page)).toHaveText('Charlie');
    await rm(join(booted.conceptionDir, 'projects', '2026-05', '2026-05-01-charlie'), {
      recursive: true,
    });
    await expect(linkedName(page)).toHaveText('Alpha');
  } finally {
    await booted.cleanup();
  }
});
