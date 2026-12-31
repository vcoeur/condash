import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TreeEvent } from '../src/shared/types';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { breakFolderWatch, countFolderWatches } from './fixtures/folder-watch';
import { holdFirstCalls } from './fixtures/ipc-hold';
import {
  barEntry,
  chooseInBar,
  modeButton,
  moreButton,
  openBarMenu,
  saveButton,
} from './fixtures/note-bar';
import { saveEnded } from './fixtures/settings-window';
import { hideFocus, leaveAndComeBack } from './fixtures/window-focus';

/** What is on screen follows the disk by itself, and the reader keeps their place. */

const projectDir = (root: string): string => join(root, 'projects', '2026-04', '2026-04-26-sample');
const otherDir = (root: string): string => join(root, 'projects', '2026-04', '2026-04-25-other');
const readmePath = (root: string): string => join(projectDir(root), 'README.md');
const notePath = (root: string): string => join(root, 'knowledge', 'long.md');

const README = (extra = '', timeline = ''): string =>
  '# Sample project\n\n**Status**: now\n**Kind**: project\n\n## Goal\n\nSample goal.\n\n' +
  '## Steps\n\n- [ ] First step\n- [ ] Second step\n\n' +
  `## Scope\n\nScope text.\n\n- [A link](https://example.com/kept)\n\n${extra}` +
  `## Timeline\n\n- 2026-04-26 — Created.\n${timeline}`;

const paragraphs = (count: number, word = 'line'): string =>
  Array.from({ length: count }, (_, index) => `${word} number ${index}.\n`).join('\n');
const LONG_NOTE = `# Long note\n\n${paragraphs(120)}`;

const DRAWN_NOTE = (item: string): string =>
  `# Drawn note\n\n\`\`\`mermaid\ngraph LR\n  A --> B\n\`\`\`\n\n- first item\n- ${item}\n- third item\n`;

/** What an agent does in one save: a change near the top, and one at the end. */
const changeBothEnds = (text: string): string =>
  text.replace('line number 3.', `line number 3.\n\n${paragraphs(10, 'added')}`) +
  '\nadded at the end\n';

function withApp(
  body: (booted: BootedApp) => Promise<void>,
  options: Parameters<typeof bootApp>[0] = {},
): () => Promise<void> {
  return async () => {
    const booted = await bootApp({
      ...options,
      globalConfig: { autoSync: { enabled: false }, ...options.globalConfig },
      prepare: async (root) => {
        await writeFile(readmePath(root), README());
        await mkdir(join(projectDir(root), 'notes'), { recursive: true });
        await writeFile(join(projectDir(root), 'notes', '01-first.md'), '# First\n\nfirst text\n');
        await mkdir(otherDir(root), { recursive: true });
        await writeFile(
          join(otherDir(root), 'README.md'),
          '# Other project\n\n**Status**: now\n**Kind**: project\n',
        );
        await writeFile(notePath(root), LONG_NOTE);
        await options.prepare?.(root);
      },
    });
    try {
      await body(booted);
    } finally {
      await booted.cleanup();
    }
  };
}

const preview = (page: Page): Locator => page.locator('.project-preview:visible');
const section = (page: Page, id: string): Locator =>
  preview(page).locator(`[data-section="${id}"]`);
const noteWindow = (page: Page): Locator => page.locator('.note-modal');
const rendered = (page: Page): Locator => noteWindow(page).locator('.md-rendered');
const body = (page: Page): Locator => noteWindow(page).locator('.modal-body');
const editor = (page: Page): Locator => noteWindow(page).locator('.cm-content');

async function openProject(page: Page, title = 'Sample project'): Promise<void> {
  await page.locator('.row .title-text', { hasText: title }).click();
  await expect(preview(page).locator('.project-title')).toHaveText(title);
}

async function openNote({ app, window: page }: BootedApp, title = 'Long note'): Promise<void> {
  await sendMenu(app, 'show-knowledge');
  await page.locator('.knowledge-card', { hasText: title }).click();
  await expect(rendered(page)).toContainText(title);
}

async function edit(page: Page): Promise<void> {
  await modeButton(noteWindow(page), 'Edit').click();
  await expect(editor(page)).toBeVisible();
}

/** Send events as the watcher does, and wait until the window has them. */
async function sendEvents(
  app: ElectronApplication,
  page: Page,
  batches: TreeEvent[][],
): Promise<void> {
  const received = page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        let left = count;
        const stop = window.condash.onTreeEvents((events) => {
          if (!events.some((event) => 'path' in event && event.path.endsWith('README.md'))) return;
          left -= 1;
          if (left > 0) return;
          stop();
          resolve();
        });
        document.documentElement.dataset.listening = 'yes';
      }),
    batches.length,
  );
  await page.locator('html[data-listening]').waitFor({ state: 'attached' });
  await app.evaluate(({ BrowserWindow }, all) => {
    for (const events of all) {
      BrowserWindow.getAllWindows()[0].webContents.send('tree-events', events);
    }
  }, batches);
  await received;
  await page.evaluate(() => delete document.documentElement.dataset.listening);
}

/** How far a text is below the top of what scrolls. */
const placeOf = (scroller: Locator, text: string): Promise<number> =>
  scroller.evaluate((element, wanted) => {
    const line = [...element.querySelectorAll('p, .cm-line')].find((other) =>
      other.textContent?.includes(wanted),
    );
    return line
      ? Math.round(line.getBoundingClientRect().top - element.getBoundingClientRect().top)
      : NaN;
  }, text);

const settled = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

test.describe('the open project', () => {
  test(
    'shows a new file',
    withApp(async ({ window: page, conceptionDir: root }) => {
      await openProject(page);
      await expect(section(page, 'files')).toContainText('01-first.md');
      await writeFile(join(projectDir(root), 'notes', '02-second.md'), '# Second\n');
      await expect(section(page, 'files')).toContainText('02-second.md');
    }),
  );

  test(
    'shows a new activity entry',
    withApp(async ({ window: page, conceptionDir: root }) => {
      await openProject(page);
      await expect(section(page, 'activity')).toContainText('Created.');
      await writeFile(readmePath(root), README('', '- 2026-04-27 — Something happened.\n'));
      await expect(section(page, 'activity')).toContainText('Something happened');
    }),
  );

  test(
    'shows a new README section',
    withApp(async ({ window: page, conceptionDir: root }) => {
      await openProject(page);
      await expect(section(page, 'readme')).toContainText('Scope text');
      await writeFile(readmePath(root), README('## Risks\n\nA new risk.\n\n'));
      await expect(section(page, 'readme')).toContainText('A new risk');
    }),
  );

  test(
    'has the address of its folder once there is one',
    withApp(
      async ({ window: page, conceptionDir: root }) => {
        await openProject(page);
        const more = preview(page).getByRole('button', { name: 'More', exact: true });
        await more.click();
        await expect(page.getByRole('menuitem', { name: 'README.md', exact: true })).toBeVisible();
        const copyLink = page.getByRole('menuitem', { name: 'Copy link', exact: true });
        await expect(copyLink).toHaveCount(0);
        execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@github.com:o/r.git']);
        await writeFile(join(projectDir(root), 'notes', '02-second.md'), '# Second\n');
        await expect(copyLink).toBeVisible();
      },
      {
        prepare: async (root) => {
          execFileSync('git', ['-C', root, 'init', '-b', 'main']);
        },
      },
    ),
  );

  test(
    'keeps a name being typed, a step being typed, an open menu and the focus on a link',
    withApp(async ({ window: page, conceptionDir: root }) => {
      await openProject(page);
      const files = section(page, 'files');
      await files.getByRole('button', { name: 'notes', exact: true }).hover();
      await files.getByRole('button', { name: 'New file in notes', exact: true }).click();
      const name = files.locator('.file-tree-input');
      await name.pressSequentially('half');
      await writeFile(join(projectDir(root), 'notes', '02-second.md'), '# Second\n');
      await expect(files).toContainText('02-second.md');
      await expect(name).toBeFocused();
      await name.pressSequentially('-typed');
      await expect(name).toHaveValue('half-typed');
      await name.press('Escape');

      const step = section(page, 'steps').locator('.step-text', { hasText: 'Second step' });
      await step.click();
      const field = section(page, 'steps').locator('li .step-edit-input');
      await field.press('End');
      await field.pressSequentially(' and more');
      await writeFile(join(projectDir(root), 'notes', '03-third.md'), '# Third\n');
      await expect(files).toContainText('03-third.md');
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('Second step and more');
      await field.press('Escape');

      await preview(page).getByRole('button', { name: 'More', exact: true }).click();
      const item = page.getByRole('menuitem', { name: 'README.md', exact: true });
      await item.focus();
      await writeFile(readmePath(root), README('## Risks\n\nA new risk.\n\n'));
      await expect(section(page, 'readme')).toContainText('A new risk');
      await expect(item).toBeFocused();
      await page.keyboard.press('Escape');

      const link = section(page, 'readme').getByRole('link', { name: 'A link' });
      await link.focus();
      await writeFile(
        readmePath(root),
        README().replace('Scope text.', 'Another scope.\n\nScope text.'),
      );
      await expect(section(page, 'readme')).toContainText('Another scope');
      await expect(link).toBeFocused();
    }),
  );

  test(
    'keeps what is read in place when something comes in above it',
    withApp(async ({ window: page, conceptionDir: root }) => {
      await writeFile(readmePath(root), README(`## Long\n\n${paragraphs(80)}\n`));
      await openProject(page);
      const content = preview(page).locator('.preview-content');
      await expect(content).toContainText('line number 79');
      await content.evaluate((element) => (element.scrollTop = 1200));
      await settled(page);
      const text = await content.evaluate((element) => {
        const top = element.getBoundingClientRect().top;
        return [...element.querySelectorAll('p')].find(
          (line) => line.getBoundingClientRect().top > top,
        )!.textContent!;
      });
      const before = await placeOf(content, text);
      for (const name of ['02-b.md', '03-c.md', '04-d.md']) {
        await writeFile(join(projectDir(root), 'notes', name), '# More\n');
      }
      await expect(section(page, 'files')).toContainText('04-d.md');
      await settled(page);
      expect(Math.abs((await placeOf(content, text)) - before)).toBeLessThanOrEqual(1);
    }),
  );

  test(
    'reads nothing while hidden, and once when it is back',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      await openProject(page);
      await expect(section(page, 'files')).toContainText('01-first.md');
      const reads = await holdFirstCalls(app, 'listProjectFiles', 0);
      const change: TreeEvent = {
        kind: 'project',
        op: 'change',
        path: readmePath(root),
        changedPath: join(projectDir(root), 'notes', '01-first.md'),
      };
      const twenty = Array.from({ length: 20 }, () => [change]);

      // Behind another project, then behind a window.
      await openProject(page, 'Other project');
      expect(await reads.count()).toBe(1);
      await sendEvents(app, page, twenty);
      expect(await reads.count()).toBe(1);
      await openProject(page);
      await expect.poll(reads.count).toBe(2);

      await files(page).getByRole('button', { name: '01-first.md', exact: true }).click();
      await expect(rendered(page)).toContainText('first text');
      await writeFile(join(projectDir(root), 'notes', '02-second.md'), '# Second\n');
      await sendEvents(app, page, twenty);
      expect(await reads.count()).toBe(2);
      await page.keyboard.press('Escape');
      await expect(section(page, 'files')).toContainText('02-second.md');

      // On screen, a burst costs the read under way and one more; another project, none.
      await reads.uninstall();
      const held = await holdFirstCalls(app, 'listProjectFiles', 1);
      await sendEvents(app, page, twenty);
      expect(await held.count()).toBe(1);
      await writeFile(join(projectDir(root), 'notes', '03-third.md'), '# Third\n');
      await expect(section(page, 'steps')).toContainText('Second step');
      await held.releaseWithValue(0, []);
      await expect(section(page, 'files')).toContainText('03-third.md');
      await sendEvents(app, page, [
        [{ kind: 'project', op: 'change', path: join(otherDir(root), 'README.md') }],
      ]);
      expect(await held.count()).toBeLessThanOrEqual(3);
    }),
  );

  const folder = (page: Page, name: string): Locator =>
    files(page).locator('.file-tree-dir .file-tree-main', { hasText: name });
  const row = (page: Page, name: string): Locator =>
    files(page).getByRole('button', { name, exact: true });
  const count = (page: Page): Locator => files(page).locator('.preview-section-count');
  /** Mark the page from now on when anything in the list of the files is drawn again. */
  const watchRedraws = (page: Page): Promise<void> =>
    files(page).evaluate((element) => {
      new MutationObserver(() => (document.documentElement.dataset.redrawn = 'yes')).observe(
        element,
        { subtree: true, childList: true, characterData: true },
      );
    });
  const withLocalFolder = {
    prepare: async (root: string): Promise<void> => {
      const local = join(projectDir(root), 'local');
      await mkdir(join(local, 'shots'), { recursive: true });
      await writeFile(join(local, 'scratch.md'), '# Scratch\n\nold scratch\n');
      await writeFile(join(local, 'shots', 'deep.md'), '# Deep\n\nold deep\n');
    },
  };

  test(
    'lists what comes and goes in local/, folded or not, at two levels, while the window keeps the focus',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const local = join(projectDir(root), 'local');
      await hideFocus(app);
      await openProject(page);
      // 01-first.md, scratch.md and deep.md: README.md is not listed.
      await expect(count(page)).toHaveText('3');

      // Folded: only the count tells.
      await writeFile(join(local, 'one.md'), '# One\n');
      await expect(count(page)).toHaveText('4');
      await writeFile(join(local, 'shots', 'two.md'), '# Two\n');
      await expect(count(page)).toHaveText('5');
      await rm(join(local, 'one.md'));
      await rm(join(local, 'shots', 'two.md'));
      await expect(count(page)).toHaveText('3');

      await folder(page, 'local').click();
      await folder(page, 'shots').click();
      await folder(page, 'notes').click();
      await expect(row(page, 'deep.md')).toBeVisible();
      for (const directory of [local, join(local, 'shots')]) {
        await writeFile(join(directory, 'new.md'), '# New\n');
        await expect(row(page, 'new.md')).toBeVisible();
        await rename(join(directory, 'new.md'), join(directory, 'named.md'));
        await expect(row(page, 'named.md')).toBeVisible();
        await expect(row(page, 'new.md')).toHaveCount(0);
        await rm(join(directory, 'named.md'));
        await expect(row(page, 'named.md')).toHaveCount(0);
      }

      // Folders come and go too, and what was folded or not stays so.
      await mkdir(join(local, 'more', 'inner'), { recursive: true });
      await folder(page, 'more').click();
      await folder(page, 'inner').click();
      await writeFile(join(local, 'more', 'inner', 'late.md'), '# Late\n');
      await expect(row(page, 'late.md')).toBeVisible();
      await rm(join(local, 'more'), { recursive: true });
      await expect(folder(page, 'more')).toHaveCount(0);
      await expect(row(page, 'deep.md')).toBeVisible();
      await expect(row(page, '01-first.md')).toHaveCount(0);
      await expect(count(page)).toHaveText('3');
    }, withLocalFolder),
  );

  test(
    'lists a local/ that comes, goes and comes back',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const local = join(projectDir(root), 'local');
      await hideFocus(app);
      await openProject(page);
      await expect(row(page, '01-first.md')).toBeVisible();
      for (const name of ['one.md', 'two.md']) {
        await mkdir(local);
        await expect(folder(page, 'local')).toBeVisible();
        await writeFile(join(local, name), '# New\n');
        await expect(count(page)).toHaveText('2');
        if (name === 'one.md') await folder(page, 'local').click();
        await expect(row(page, name)).toBeVisible();
        await rm(local, { recursive: true });
        await expect(folder(page, 'local')).toHaveCount(0);
      }
    }),
  );

  test(
    'shows a document of local/ as it is on disk, and the list that changed behind it',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const local = join(projectDir(root), 'local');
      await hideFocus(app);
      await openProject(page);
      await folder(page, 'local').click();
      await folder(page, 'shots').click();
      for (const [name, path] of [
        ['scratch.md', join(local, 'scratch.md')],
        ['deep.md', join(local, 'shots', 'deep.md')],
      ]) {
        await row(page, name).click();
        await expect(rendered(page)).toContainText('old');
        await writeFile(path, '# Text\n\nwritten\n');
        await expect(rendered(page)).toContainText('written');
        for (const text of ['put in its place', 'put there again']) {
          await writeFile(`${path}.tmp`, `# Text\n\n${text}\n`);
          await rename(`${path}.tmp`, path);
          await expect(rendered(page)).toContainText(text);
        }
        await rm(path);
        await expect(noteWindow(page).getByText('Deleted on disk')).toBeVisible();
        await writeFile(path, '# Text\n\nback again\n');
        await expect(rendered(page)).toContainText('back again');
        await writeFile(join(local, `behind-${name}`), 'new\n');
        await page.keyboard.press('Escape');
        await expect(row(page, `behind-${name}`)).toBeVisible();
      }
    }, withLocalFolder),
  );

  for (const { gone, folderOf } of [
    { gone: 'project', folderOf: projectDir },
    { gone: 'month', folderOf: (root: string) => join(projectDir(root), '..') },
  ]) {
    test(
      `follows a document of local/ after its ${gone} went and came back`,
      withApp(async ({ app, window: page, conceptionDir: root }) => {
        const scratch = join(projectDir(root), 'local', 'scratch.md');
        const away = join(root, 'away');
        await hideFocus(app);
        await openProject(page);
        await folder(page, 'local').click();
        await row(page, 'scratch.md').click();
        await expect(rendered(page)).toContainText('old scratch');
        for (const text of ['one', 'two']) {
          // Another folder in its place, as after a checkout.
          await cp(folderOf(root), away, { recursive: true });
          await rm(folderOf(root), { recursive: true });
          await expect(noteWindow(page).getByText('Deleted on disk')).toBeVisible();
          await rename(away, folderOf(root));
          await expect(noteWindow(page).getByText('Deleted on disk')).toHaveCount(0);
          await writeFile(scratch, `# Scratch\n\nwritten ${text}\n`);
          await expect(rendered(page)).toContainText(`written ${text}`);
        }
      }, withLocalFolder),
    );
  }

  test(
    'lists what comes in local/ after another month took the place of its own',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const month = join(projectDir(root), '..');
      const local = join(projectDir(root), 'local');
      await hideFocus(app);
      await openProject(page);
      await folder(page, 'local').click();
      await cp(month, join(root, 'other'), { recursive: true });
      await writeFile(join(root, 'other', '2026-04-26-sample', 'local', 'other.md'), 'other\n');
      await rename(month, join(root, 'away'));
      await rename(join(root, 'other'), month);
      await expect(row(page, 'other.md')).toBeVisible();
      for (const name of ['one.md', 'two.md']) {
        await writeFile(join(local, name), '# New\n');
        await expect(row(page, name)).toBeVisible();
      }
    }, withLocalFolder),
  );

  test(
    'shows what changed in local/ while it was hidden, follows it again, and redraws nothing for the rest',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const local = join(projectDir(root), 'local');
      await hideFocus(app);
      await openProject(page);
      await folder(page, 'local').click();
      await folder(page, 'shots').click();
      await openProject(page, 'Other project');
      await writeFile(join(local, 'hidden.md'), '# Hidden\n');
      await openProject(page);
      await expect(row(page, 'hidden.md')).toBeVisible();
      await writeFile(join(local, 'shots', 'shown.md'), '# Shown\n');
      await expect(row(page, 'shown.md')).toBeVisible();

      const reads = await holdFirstCalls(app, 'listProjectFiles', 0);
      await watchRedraws(page);
      await writeFile(join(local, 'scratch.md'), '# Scratch\n\nnew scratch\n');
      await expect.poll(reads.count).toBe(1);
      await settled(page);
      await expect(page.locator('html[data-redrawn]')).toHaveCount(0);

      // Behind another project, it is not even followed.
      await openProject(page, 'Other project');
      await page.waitForTimeout(500);
      const before = await reads.count();
      await writeFile(join(local, 'scratch.md'), '# Scratch\n\nnewer scratch\n');
      await page.waitForTimeout(1000);
      expect(await reads.count()).toBe(before);
    }, withLocalFolder),
  );

  test(
    'takes in 5,000 files written in local/ at once with a few reads of the list',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const many = join(projectDir(root), 'local', 'many');
      await hideFocus(app);
      await openProject(page);
      await expect(count(page)).toHaveText('3');
      const reads = await holdFirstCalls(app, 'listProjectFiles', 0);
      await page.evaluate(() => {
        const slot = window as unknown as { longest: number };
        slot.longest = 0;
        let last = performance.now();
        setInterval(() => {
          slot.longest = Math.max(slot.longest, performance.now() - last);
          last = performance.now();
        }, 10);
      });
      await mkdir(many);
      for (let index = 0; index < 5000; index += 100) {
        await Promise.all(
          Array.from({ length: 100 }, (_, offset) =>
            writeFile(join(many, `${index + offset}.txt`), 'x'),
          ),
        );
      }
      await expect(count(page)).toHaveText('5003');
      expect(await reads.count()).toBeLessThanOrEqual(20);
      expect(
        await page.evaluate(() => (window as unknown as { longest: number }).longest),
      ).toBeLessThan(1000);
      await writeFile(join(many, 'last.txt'), 'x');
      await expect(count(page)).toHaveText('5004');
    }, withLocalFolder),
  );

  test(
    'stops watching local/ when the project is hidden, and when the page reloads or crashes',
    withApp(async ({ app, window: page }) => {
      const watches = await countFolderWatches(app);
      await openProject(page);
      // The conception, projects, its month, itself, notes, local and shots.
      await expect.poll(watches).toBe(7);
      await page.getByRole('button', { name: 'Close Sample project', exact: true }).click();
      await expect.poll(watches).toBe(0);
      await openProject(page);
      await expect.poll(watches).toBe(7);
      await page.reload();
      await expect.poll(watches).toBe(0);
      await openProject(page);
      await expect.poll(watches).toBe(7);
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(),
      );
      await expect.poll(watches).toBe(0);
    }, withLocalFolder),
  );

  test(
    'says that local/ cannot be watched, and reads it again when the window gets the focus',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const local = join(projectDir(root), 'local');
      await breakFolderWatch(app, 'refused');
      await openProject(page);
      await expect(page.getByText('File-watch limit reached (ENOSPC)')).toBeVisible();
      await folder(page, 'local').click();
      await leaveAndComeBack(app, () => writeFile(join(local, 'new.md'), '# New\n'));
      await expect(row(page, 'new.md')).toBeVisible();
      await row(page, 'scratch.md').click();
      await expect(rendered(page)).toContainText('old scratch');
      await leaveAndComeBack(app, () =>
        writeFile(join(local, 'scratch.md'), '# Scratch\n\nnew scratch\n'),
      );
      await expect(rendered(page)).toContainText('new scratch');
    }, withLocalFolder),
  );

  /** The two ways to reload a file that could not be read. */
  const reloadFrom = (page: Page, place: 'menu' | 'body'): Promise<void> =>
    place === 'menu'
      ? chooseInBar(noteWindow(page), 'Reload')
      : body(page).getByRole('button', { name: 'Reload', exact: true }).click();
  /** Bring the project back on screen, and wait until its new list is there: only that one
   *  holds the file written just before. A row clicked next is not taken away by it. */
  const untilListedAgain = async (
    page: Page,
    root: string,
    newFile: string,
    act: () => Promise<void>,
  ): Promise<void> => {
    await writeFile(join(projectDir(root), 'local', newFile), 'new\n');
    await act();
    await expect(files(page).getByRole('button', { name: newFile, exact: true })).toBeVisible();
  };
  /** Without a word of what changes there: what these tests write is for Reload to show. */
  const openLocalFolder = async (
    app: ElectronApplication,
    page: Page,
    root: string,
  ): Promise<void> => {
    await breakFolderWatch(app, 'silent');
    await openProject(page);
    await folder(page, 'local').click();
    await openProject(page, 'Other project');
    await untilListedAgain(page, root, 'back.md', () => openProject(page));
  };
  const expectNoNotice = async (page: Page): Promise<void> => {
    await expect(body(page)).not.toContainText('Failed to read');
    await expect(noteWindow(page).locator('.modal-error, .modal-banner--warn')).toHaveCount(0);
  };

  for (const { whileGone, onceBack } of [
    { whileGone: null, onceBack: 'menu' },
    { whileGone: null, onceBack: 'body' },
    { whileGone: 'menu', onceBack: 'menu' },
    { whileGone: 'body', onceBack: 'body' },
    { whileGone: 'menu', onceBack: 'body' },
    { whileGone: 'body', onceBack: 'menu' },
  ] as const) {
    const first = whileGone === null ? '' : `the Reload of the ${whileGone}, then `;
    test(
      `a listed file that is gone says so, and opens once it is back with ${first}the Reload of the ${onceBack}`,
      withApp(
        async ({ app, window: page, conceptionDir: root }) => {
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          await openLocalFolder(app, page, root);
          for (const name of ['gone.md', 'gone.txt']) {
            const path = join(projectDir(root), 'local', name);
            const row = files(page).getByRole('button', { name, exact: true });
            await expect(row).toBeVisible();
            await unlink(path);
            await row.click();
            await expect(body(page)).toContainText('Failed to read');
            await expect(body(page)).toContainText(name);
            await expect(body(page)).not.toContainText('Loading');
            if (whileGone !== null) {
              await reloadFrom(page, whileGone);
              await settled(page);
              await expect(body(page)).not.toContainText('Loading');
              await expect(body(page)).toContainText('Failed to read');
            }

            await writeFile(path, 'back again\n');
            await reloadFrom(page, onceBack);
            await expect(rendered(page)).toContainText('back again');
            await expectNoNotice(page);

            // The other one opens read-only.
            if (name === 'gone.md') {
              await edit(page);
              await editor(page).click();
              await page.keyboard.type('x');
              await expect(saveButton(noteWindow(page))).toBeVisible();
              await expectNoNotice(page);
              await page.keyboard.press('Control+s');
              await expect(saveButton(noteWindow(page))).toHaveCount(0);
              expect(await readFile(path, 'utf8')).toContain('x');
            }
            await untilListedAgain(page, root, `closed-${name}`, () =>
              page.keyboard.press('Escape'),
            );
            await expect(noteWindow(page)).toHaveCount(0);
          }
          expect(errors).toEqual([]);
        },
        {
          prepare: async (root) => {
            const local = join(projectDir(root), 'local');
            await mkdir(local, { recursive: true });
            for (const name of ['gone.md', 'gone.txt']) await writeFile(join(local, name), 'old\n');
          },
        },
      ),
    );
  }

  test('a file that may not be read says so, and keeps no error once it may and Reload opens it', async () => {
    test.skip(
      process.platform === 'win32' || process.getuid?.() === 0,
      'the rights of a file do not stop this user',
    );
    await withApp(
      async ({ app, window: page, conceptionDir: root }) => {
        const path = join(projectDir(root), 'local', 'closed.md');
        await openLocalFolder(app, page, root);
        await files(page).getByRole('button', { name: 'closed.md', exact: true }).click();
        await expect(body(page)).toContainText('EACCES');
        await reloadFrom(page, 'menu');
        await settled(page);
        await expect(body(page)).toContainText('EACCES');

        await chmod(path, 0o644);
        await reloadFrom(page, 'body');
        await expect(rendered(page)).toContainText('the text');
        await expectNoNotice(page);
      },
      {
        prepare: async (root) => {
          const local = join(projectDir(root), 'local');
          await mkdir(local, { recursive: true });
          await writeFile(join(local, 'closed.md'), 'the text\n');
          await chmod(join(local, 'closed.md'), 0o000);
        },
      },
    )();
  });

  test(
    'Ctrl+S does nothing on a file that could not be read, and Reload then opens its editor',
    withApp(
      async ({ app, window: page, conceptionDir: root }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const path = join(projectDir(root), 'local', 'gone.md');
        await openLocalFolder(app, page, root);
        const row = files(page).getByRole('button', { name: 'gone.md', exact: true });
        await expect(row).toBeVisible();
        await unlink(path);
        await row.click();
        await expect(body(page)).toContainText('Failed to read');
        await modeButton(noteWindow(page), 'Edit').click();
        await page.keyboard.press('Control+s');
        await settled(page);
        expect(errors).toEqual([]);

        await writeFile(path, 'back again\n');
        await reloadFrom(page, 'menu');
        await expect(editor(page)).toContainText('back again');
        await expectNoNotice(page);
        expect(errors).toEqual([]);
      },
      {
        prepare: async (root) => {
          const local = join(projectDir(root), 'local');
          await mkdir(local, { recursive: true });
          await writeFile(join(local, 'gone.md'), 'old\n');
        },
      },
    ),
  );

  test(
    'does not show a first answer that comes after a newer one',
    withApp(async ({ app, window: page, conceptionDir: root }) => {
      const reads = await holdFirstCalls(app, 'listProjectFiles', 1);
      await openProject(page);
      await expect.poll(reads.count).toBe(1);
      await writeFile(join(projectDir(root), 'notes', '02-second.md'), '# Second\n');
      await expect(section(page, 'files')).toContainText('02-second.md');
      await reads.releaseWithValue(0, []);
      await settled(page);
      await expect(section(page, 'files')).toContainText('02-second.md');
    }),
  );
});

const files = (page: Page): Locator => section(page, 'files');

test.describe('a note without unsaved edits', () => {
  test(
    'updates by itself and keeps the paragraph being read and the selection',
    withApp(async (booted) => {
      const { window: page, conceptionDir: root } = booted;
      await openNote(booted);
      await body(page).evaluate((element) => (element.scrollTop = 1500));
      await settled(page);
      await rendered(page).evaluate((element) => {
        const line = [...element.querySelectorAll('p')].find((other) =>
          other.textContent!.includes('number 60.'),
        )!;
        getSelection()!.selectAllChildren(line);
      });
      const before = await placeOf(body(page), 'number 60.');
      await writeFile(
        notePath(root),
        LONG_NOTE.replace('line number 3.', `line number 3.\n\n${paragraphs(15, 'added')}`),
      );
      await expect(rendered(page)).toContainText('added number 14');
      await settled(page);
      expect(Math.abs((await placeOf(body(page), 'number 60.')) - before)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => getSelection()!.toString())).toContain('number 60.');
      await expect(noteWindow(page).getByText('Changed on disk')).toHaveCount(0);
    }),
  );

  test(
    'keeps the selection in a text file and in a list, and a diagram that is drawn',
    withApp(
      async (booted) => {
        const { app, window: page, conceptionDir: root } = booted;
        const select = (text: string): Promise<void> =>
          noteWindow(page)
            .locator('.md-rendered')
            .evaluate((article, wanted) => {
              const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
              while (!walker.nextNode()!.textContent!.includes(wanted));
              const from = walker.currentNode.textContent!.indexOf(wanted);
              getSelection()!.setBaseAndExtent(
                walker.currentNode,
                from,
                walker.currentNode,
                from + wanted.length,
              );
            }, text);
        const selected = (): Promise<string> => page.evaluate(() => getSelection()!.toString());

        await openNote(booted, 'Drawn note');
        await expect(rendered(page).locator('pre.mermaid svg')).toBeVisible();
        await rendered(page)
          .locator('pre.mermaid svg')
          .evaluate((drawing: SVGElement) => (drawing.dataset.probe = 'same'));
        await select('third item');
        await writeFile(join(root, 'knowledge', 'drawn.md'), DRAWN_NOTE('changed item'));
        await expect(rendered(page)).toContainText('changed item');
        expect(await selected()).toBe('third item');
        await expect(rendered(page).locator('pre.mermaid svg')).toHaveAttribute(
          'data-probe',
          'same',
        );
        await page.keyboard.press('Escape');

        await sendMenu(app, 'show-projects');
        await openProject(page);
        await files(page).getByRole('button', { name: 'list.txt', exact: true }).click();
        await expect(rendered(page)).toContainText('second line');
        await select('second line');
        await writeFile(
          join(projectDir(root), 'list.txt'),
          'added line\nfirst line\nsecond line\n',
        );
        await expect(rendered(page)).toContainText('added line');
        expect(await selected()).toBe('second line');
      },
      {
        prepare: async (root) => {
          await writeFile(join(root, 'knowledge', 'drawn.md'), DRAWN_NOTE('second item'));
          await writeFile(join(projectDir(root), 'list.txt'), 'first line\nsecond line\n');
        },
      },
    ),
  );

  test(
    'keeps the place, the selection, the focus and a diagram when both ends change',
    withApp(async (booted) => {
      const { window: page, conceptionDir: root } = booted;
      const text = LONG_NOTE.replace(
        'line number 60.',
        '```mermaid\ngraph LR\n  A --> B\n```\n\n[a link](https://example.com/x) line number 60.',
      );
      await writeFile(notePath(root), text);
      await openNote(booted);
      const diagram = rendered(page).locator('pre.mermaid svg');
      await expect(diagram).toBeVisible();
      await diagram.evaluate((drawing: SVGElement) => (drawing.dataset.probe = 'same'));
      await rendered(page).evaluate((element) => {
        const lineOf = (wanted: string): Element =>
          [...element.querySelectorAll('p')].find((line) => line.textContent!.includes(wanted))!;
        lineOf('number 60.').scrollIntoView({ block: 'center' });
        element.querySelector('a')!.focus({ preventScroll: true });
        getSelection()!.selectAllChildren(lineOf('number 61.'));
      });
      await settled(page);
      const before = await placeOf(body(page), 'number 60.');
      await writeFile(notePath(root), changeBothEnds(text));
      await expect(rendered(page)).toContainText('added at the end');
      await settled(page);
      expect(Math.abs((await placeOf(body(page), 'number 60.')) - before)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => getSelection()!.toString())).toContain('number 61.');
      await expect(rendered(page).getByRole('link', { name: 'a link' })).toBeFocused();
      await expect(diagram).toHaveAttribute('data-probe', 'same');
    }),
  );

  test(
    'keeps the selection in a text file when both ends change',
    withApp(
      async ({ window: page, conceptionDir: root }) => {
        await openProject(page);
        await files(page).getByRole('button', { name: 'list.txt', exact: true }).click();
        await expect(rendered(page)).toContainText('second line');
        await rendered(page).evaluate((article) => {
          const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
          while (!walker.nextNode()!.textContent!.includes('second line'));
          const from = walker.currentNode.textContent!.indexOf('second line');
          getSelection()!.setBaseAndExtent(walker.currentNode, from, walker.currentNode, from + 11);
        });
        await writeFile(
          join(projectDir(root), 'list.txt'),
          'added\nfirst line\nsecond line\nthird line\nat the end\n',
        );
        await expect(rendered(page)).toContainText('at the end');
        expect(await page.evaluate(() => getSelection()!.toString())).toBe('second line');
      },
      {
        prepare: (root) =>
          writeFile(join(projectDir(root), 'list.txt'), 'first line\nsecond line\nthird line\n'),
      },
    ),
  );

  for (const [key, typed] of [
    ['End', 'line number 4.TYPED'],
    ['Home', 'TYPEDline number 4.'],
  ]) {
    test(
      `keeps the caret on its line when both ends change, at the ${key} of the line`,
      withApp(async (booted) => {
        const { window: page, conceptionDir: root } = booted;
        await openNote(booted);
        await edit(page);
        await editor(page).locator('.cm-line', { hasText: 'number 4.' }).click();
        await page.keyboard.press(key);
        await writeFile(notePath(root), changeBothEnds(LONG_NOTE));
        await expect(editor(page)).toContainText('added number 9.');
        await page.keyboard.type('TYPED');
        await page.keyboard.press('Control+s');
        await expect
          .poll(() => readFile(notePath(root), 'utf8'))
          .toBe(changeBothEnds(LONG_NOTE).replace('line number 4.', typed));
      }),
    );
  }

  test(
    'puts a deleted line back at its place with undo after both ends changed',
    withApp(async (booted) => {
      const { window: page, conceptionDir: root } = booted;
      await openNote(booted);
      await edit(page);
      await editor(page).locator('.cm-line', { hasText: 'number 8.' }).click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Shift+End');
      await page.keyboard.press('Delete');
      await page.keyboard.press('Control+s');
      const cut = LONG_NOTE.replace('line number 8.', '');
      await expect.poll(() => readFile(notePath(root), 'utf8')).toBe(cut);
      await writeFile(notePath(root), changeBothEnds(cut));
      await expect(editor(page)).toContainText('added number 9.');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+s');
      await expect.poll(() => readFile(notePath(root), 'utf8')).toBe(changeBothEnds(LONG_NOTE));
    }),
  );

  test(
    'keeps the match a search is on',
    withApp(async (booted) => {
      const { window: page, conceptionDir: root } = booted;
      await openNote(booted);
      await page.keyboard.press('Control+f');
      await page.locator('.find-input').fill('number 5');
      const count = noteWindow(page).locator('.find-count');
      await expect(count).toHaveText('1 / 11');
      await page.locator('.find-input').press('Enter');
      await expect(count).toHaveText('2 / 11');
      await writeFile(
        notePath(root),
        LONG_NOTE.replace('# Long note', '# Long note\n\nadded number 5, number 5.'),
      );
      await expect(count).toHaveText('4 / 13');
      await expect(page.locator('.find-input')).toBeFocused();
      await expect(noteWindow(page).locator('.find-current')).toHaveCount(1);
    }),
  );

  test(
    'updates the open editor under the caret, and undo keeps to what was typed',
    withApp(async (booted) => {
      const { window: page, conceptionDir: root } = booted;
      await openNote(booted);
      await edit(page);
      await editor(page).locator('.cm-line', { hasText: 'number 2.' }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' typed');
      await page.keyboard.press('Control+s');
      await expect.poll(() => readFile(notePath(root), 'utf8')).toContain('number 2. typed');
      await body(page).evaluate((element) => (element.scrollTop = 100));
      await settled(page);

      const before = await placeOf(body(page), 'number 2. typed');
      const saved = await readFile(notePath(root), 'utf8');
      await writeFile(notePath(root), saved.replace('# Long note', '# Long note\n\nadded above'));
      await expect(editor(page)).toContainText('added above');
      await settled(page);
      expect(Math.abs((await placeOf(body(page), 'number 2. typed')) - before)).toBeLessThanOrEqual(
        1,
      );
      await page.keyboard.type('!');
      await expect(editor(page)).toContainText('number 2. typed!');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await expect(editor(page)).not.toContainText('typed');
      await expect(editor(page)).toContainText('added above');
    }),
  );

  test(
    'keeps the place in an open editor that does not have the focus',
    withApp(async (booted) => {
      const { window: page, conceptionDir: root } = booted;
      await openNote(booted);
      await edit(page);
      await moreButton(noteWindow(page)).focus();
      await body(page).evaluate((element) => (element.scrollTop = 1000));
      await settled(page);
      const text = await body(page).evaluate((element) => {
        const top = element.getBoundingClientRect().top;
        return [...element.querySelectorAll('.cm-line')].find(
          (line) => line.textContent && line.getBoundingClientRect().top > top + 40,
        )!.textContent!;
      });
      const before = await placeOf(body(page), text);
      await writeFile(
        notePath(root),
        LONG_NOTE.replace('# Long note', `# Long note\n\n${paragraphs(10, 'added')}`),
      );
      await expect
        .poll(() => body(page).evaluate((element) => element.scrollTop))
        .toBeGreaterThan(1000);
      await settled(page);
      expect(Math.abs((await placeOf(body(page), text)) - before)).toBeLessThanOrEqual(1);
    }),
  );

  test(
    'says that its file was deleted, keeps the text, and follows the file when it is back',
    withApp(async (booted) => {
      const { window: page, conceptionDir: root } = booted;
      await openNote(booted);
      await unlink(notePath(root));
      await expect(noteWindow(page).getByText('Deleted on disk')).toBeVisible();
      await expect(rendered(page)).toContainText('number 119.');
      await chooseInBar(noteWindow(page), 'Reload');
      await openBarMenu(noteWindow(page));
      await expect(barEntry(noteWindow(page), 'Reload')).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(rendered(page)).toContainText('number 119.');
      await writeFile(notePath(root), '# Long note\n\nback again\n');
      await expect(rendered(page)).toContainText('back again');
      await expect(noteWindow(page).getByText('Deleted on disk')).toHaveCount(0);
    }),
  );

  test(
    'is read again after a change that came during its first read',
    withApp(async (booted) => {
      const { app, window: page, conceptionDir: root } = booted;
      await sendMenu(app, 'show-knowledge');
      const reads = await holdFirstCalls(app, 'readNote', 1);
      await page.locator('.knowledge-card', { hasText: 'Long note' }).click();
      await expect.poll(reads.count).toBe(1);
      await page.evaluate((path) => {
        window.condash.onTreeEvents((events) => {
          if (events.some((event) => 'path' in event && event.path === path)) {
            document.documentElement.dataset.changed = 'yes';
          }
        });
      }, notePath(root));
      await writeFile(notePath(root), '# Long note\n\nthe newer text\n');
      await expect(page.locator('html[data-changed]')).toBeAttached();
      await reads.releaseWithValue(0, LONG_NOTE);
      await expect(rendered(page)).toContainText('the newer text');
    }),
  );
});

for (const path of ['README.md', 'docs/guide.md', 'tools/local/y.md', 'projects/index.md']) {
  test(
    `${path} follows its file, although no pane shows it, and reloads none`,
    withApp(
      async (booted) => {
        const { app, window: page, conceptionDir: root } = booted;
        const file = join(root, path);
        await hideFocus(app);
        await openNote(booted);
        await rendered(page).getByRole('link', { name: 'elsewhere' }).click();
        await expect(rendered(page)).toContainText('old text');
        const lists = await holdFirstCalls(app, 'listProjects', 0);
        await writeFile(file, '# Text\n\nwritten\n');
        await expect(rendered(page)).toContainText('written');
        await writeFile(`${file}.tmp`, '# Text\n\nput in its place\n');
        await rename(`${file}.tmp`, file);
        await expect(rendered(page)).toContainText('put in its place');
        await rm(file);
        await expect(noteWindow(page).getByText('Deleted on disk')).toBeVisible();
        await writeFile(file, '# Text\n\nback again\n');
        await expect(rendered(page)).toContainText('back again');
        expect(await lists.count()).toBe(0);
      },
      {
        prepare: async (root) => {
          await mkdir(join(root, path, '..'), { recursive: true });
          await writeFile(join(root, path), '# Text\n\nold text\n');
          await writeFile(notePath(root), `# Long note\n\n[elsewhere](../${path})\n`);
        },
      },
    ),
  );
}

test(
  'a note with unsaved edits is not overwritten, and updates once they are undone',
  withApp(async (booted) => {
    const { window: page, conceptionDir: root } = booted;
    await openNote(booted);
    await edit(page);
    await editor(page).click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('mine ');
    await writeFile(notePath(root), '# Long note\n\ntheirs\n');
    await expect(noteWindow(page).getByText('Changed on disk')).toBeVisible();
    await expect(editor(page)).toContainText('mine # Long note');
    await expect(editor(page)).not.toContainText('theirs');
    await page.keyboard.press('Control+z');
    await expect(editor(page)).toContainText('theirs');
    await expect(noteWindow(page).getByText('Changed on disk')).toHaveCount(0);
  }),
);

test(
  'a note deleted with unsaved edits says so plainly, and offers no Reload until it is back',
  withApp(async (booted) => {
    const { window: page, conceptionDir: root } = booted;
    const note = noteWindow(page);
    const problem = note.locator('.modal-error');
    const message = 'The file was deleted, so it cannot be saved. Copy your text first.';
    await openNote(booted);
    await edit(page);
    await editor(page).click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('mine ');

    // Deleted while Reload asks: the answer has nothing to load.
    await chooseInBar(note, 'Reload');
    const discard = page.getByRole('button', { name: /Discard/ });
    await expect(discard).toBeVisible();
    await unlink(notePath(root));
    await expect(problem).toHaveText(message);
    await discard.click();
    await expect(discard).toHaveCount(0);
    await expect(problem).toHaveText(message);
    await expect(editor(page)).toContainText('mine # Long note');
    await openBarMenu(note);
    await expect(barEntry(note, 'Reload')).toBeDisabled();
    await page.keyboard.press('Escape');

    await editor(page).click();
    const writes = await holdFirstCalls(booted.app, 'writeNote', 0);
    await page.keyboard.press('Control+s');
    await expect.poll(writes.count).toBe(1);
    await expect(saveButton(note)).toBeEnabled();
    await expect(problem).toHaveText(message);
    await expect(readFile(notePath(root), 'utf8')).rejects.toThrow('ENOENT');

    await writeFile(notePath(root), '# Long note\n\ntheirs\n');
    await expect(note.getByText('Changed on disk')).toBeVisible();
    await expect(problem).toHaveCount(0);
    await note.getByRole('button', { name: 'Reload', exact: true }).click();
    await discard.click();
    await expect(editor(page)).toContainText('theirs');
  }),
);

test(
  'a note deleted after a refused save says one thing',
  withApp(async (booted) => {
    const { window: page, conceptionDir: root } = booted;
    const note = noteWindow(page);
    await openNote(booted);
    await edit(page);
    await editor(page).click();
    await page.keyboard.type('mine ');
    await writeFile(notePath(root), '# Long note\n\ntheirs\n');
    await expect(note.getByText('Changed on disk')).toBeVisible();
    await page.keyboard.press('Control+s');
    await expect(note.locator('.modal-error')).toContainText('drifted');
    await unlink(notePath(root));
    await expect(note.getByText('Deleted on disk')).toBeVisible();
    await expect(note.locator('.modal-error')).toHaveText(
      'The file was deleted, so it cannot be saved. Copy your text first.',
    );
  }),
);

test(
  'a save made in the window neither says that the file changed nor moves the caret',
  withApp(async (booted) => {
    const { window: page, conceptionDir: root } = booted;
    await openNote(booted);
    await edit(page);
    await editor(page).evaluate((element) => (element.dataset.probe = 'same'));
    await page.evaluate(() => {
      window.condash.onTreeEvents(() => (document.documentElement.dataset.event = 'yes'));
      new MutationObserver(() => {
        if (/on disk/.test(document.querySelector('.note-modal .modal-head')?.textContent ?? '')) {
          document.documentElement.dataset.flashed = 'yes';
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await editor(page).click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('one ');
    await page.keyboard.press('Control+s');
    await expect.poll(() => readFile(notePath(root), 'utf8')).toContain('one # Long');
    // The event of the save comes while the typing goes on.
    await page.keyboard.type('two ');
    await expect(page.locator('html[data-event]')).toBeAttached();
    await page.keyboard.type('three ');
    await expect(editor(page)).toContainText('one two three # Long note');
    await expect(editor(page)).toHaveAttribute('data-probe', 'same');
    await settled(page);
    await expect(page.locator('html[data-flashed]')).toHaveCount(0);
  }),
);

test.describe('the names under Open with', () => {
  const OPEN_WITH = { main_ide: { label: 'Old name', command: 'true' } };
  const options = {
    extraConfig: { workspace_path: '/nonexistent/workspace', repositories: [{ name: 'site' }] },
    globalConfig: { open_with: OPEN_WITH },
  };

  async function expectName({ app, window: page }: BootedApp, name: string): Promise<void> {
    await sendMenu(app, 'show-code');
    await page.locator('.repo-row button[aria-label="Open with…"]').first().click();
    await expect(page.locator('.branch-action-menu')).toContainText(name);
    await page.keyboard.press('Escape');
  }

  async function saveName({ app, window: page }: BootedApp, name: string): Promise<void> {
    await sendMenu(app, 'open-settings');
    await page.getByLabel('Main editor name in the menu').fill(name);
    await page.locator('.settings-save').click();
    await saveEnded(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-modal')).toHaveCount(0);
  }

  test(
    'follow a save in Settings, and are not the old ones after a switch and back',
    withApp(async (booted) => {
      const { app, window: page, conceptionDir: root } = booted;
      await expectName(booted, 'Old name');
      await saveName(booted, 'New name');
      await expectName(booted, 'New name');

      const second = await mkdtemp(join(tmpdir(), 'condash-stale-second-'));
      try {
        await mkdir(join(second, 'projects'), { recursive: true });
        await mkdir(join(second, '.condash'));
        await writeFile(join(second, '.condash', 'settings.json'), '{}\n');
        for (const path of [second, root]) {
          await app.evaluate(({ BrowserWindow }, target) => {
            BrowserWindow.getAllWindows()[0].webContents.send('menu-open-recent', target);
          }, path);
          await expect(page.locator('.status-bar-path')).toHaveText(path);
        }
        await expectName(booted, 'New name');
      } finally {
        await rm(second, { recursive: true, force: true });
      }
    }, options),
  );

  test(
    'the terminal settings follow a save too',
    withApp(async ({ app, window: page, userDataDir }) => {
      const reads = await holdFirstCalls(app, 'termGetPrefs', 0);
      await sendMenu(app, 'open-settings');
      await page.getByLabel(/^Screenshot folder/).fill('/tmp/typed-shots');
      await page.locator('.settings-save').click();
      await expect.poll(reads.count).toBe(1);
      const saved = await readFile(join(userDataDir, 'condash', 'settings.json'), 'utf8');
      expect(JSON.parse(saved).terminal.screenshot_dir).toBe('/tmp/typed-shots');
    }, options),
  );
});
