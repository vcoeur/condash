import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls, type IpcGate } from './fixtures/ipc-hold';

/** The age of what comes from outside, and what is read again when the window gets the focus. */

const MINUTE = 60_000;

function withApp(
  body: (booted: BootedApp) => Promise<void>,
  options: Parameters<typeof bootApp>[0] = {},
): () => Promise<void> {
  return async () => {
    const booted = await bootApp({
      ...options,
      globalConfig: { autoSync: { enabled: false }, ...options.globalConfig },
    });
    try {
      await booted.window.setViewportSize({ width: 1280, height: 900 });
      await body(booted);
    } finally {
      await booted.cleanup();
    }
  };
}

/** Leave the window of condash for another one, and come back. */
async function leaveAndComeBack(
  app: ElectronApplication,
  whileAway: () => Promise<unknown> = async () => undefined,
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }) => {
    const [main] = BrowserWindow.getAllWindows();
    main.focus();
    const left = new Promise((resolve) => main.once('blur', () => resolve(null)));
    const other = new BrowserWindow({ width: 200, height: 200 });
    Object.assign(globalThis, { otherWindow: other });
    other.focus();
    await left;
  });
  await whileAway();
  await app.evaluate(async ({ BrowserWindow }) => {
    const { otherWindow } = globalThis as unknown as { otherWindow: Electron.BrowserWindow };
    const main = BrowserWindow.getAllWindows().find((window) => window !== otherWindow)!;
    const back = new Promise((resolve) => main.once('focus', () => resolve(null)));
    main.focus();
    await back;
    // Only now: Electron often crashes when the window that has the focus is destroyed.
    otherWindow.destroy();
  });
}

/** Answer a call of the page with a value, from now on. */
const answerWith = (app: ElectronApplication, channel: string, value: unknown): Promise<void> =>
  app.evaluate(
    ({ ipcMain }, call) => {
      ipcMain.removeHandler(call.channel);
      ipcMain.handle(call.channel, async () => call.value);
    },
    { channel, value },
  );

/** Move the clock of the page forward. */
const wait = (page: Page, minutes: number): Promise<void> =>
  page.evaluate((delay) => {
    const now = Date.now;
    Date.now = () => now() + delay;
  }, minutes * MINUTE);

/** Show the tooltip of an element, from elsewhere. */
async function pointAt(page: Page, element: Locator): Promise<void> {
  await page.mouse.move(0, 0);
  await element.hover();
}

const pullRequest = (number: number, minutes: number) => ({
  number,
  url: `https://example.invalid/pull/${number}`,
  title: 'A title',
  isDraft: false,
  headRefName: 'probe',
  checkedAt: Date.now() - minutes * MINUTE,
});

test.describe('pull requests', () => {
  test('the badge tells when it was checked, computed as its tooltip shows', async () => {
    let gate: IpcGate | undefined;
    const booted = await bootApp({
      globalConfig: { autoSync: { enabled: false } },
      prepare: (root) =>
        writeFile(
          join(root, 'projects', '2026-04', '2026-04-26-sample', 'README.md'),
          '# Sample project\n\n**Status**: now\n**Kind**: project\n**Apps**: `site`\n**Branch**: `probe`\n',
        ),
      beforeFirstWindow: async (app) => {
        gate = await holdFirstCalls(app, 'listOpenPullRequests', 1);
      },
    });
    try {
      const { window: page } = booted;
      await expect.poll(gate!.count).toBe(1);
      await gate!.releaseWithValue(0, [pullRequest(12, 4)]);
      const badge = page.locator('.pr-badge');
      await pointAt(page, badge);
      await expect(badge).toHaveAttribute('title', 'Open PR #12: A title — checked 4 min ago');
      await wait(page, 3);
      await pointAt(page, badge);
      await expect(badge).toHaveAttribute('title', 'Open PR #12: A title — checked 7 min ago');
    } finally {
      await booted.cleanup();
    }
  });

  test('the line of the menu of a branch tells it too', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'condash-stale-workspace-'));
    execFileSync('git', ['init', '-q', '-b', 'probe', join(workspace, 'site')]);
    try {
      await withApp(
        async ({ app, window: page }) => {
          await answerWith(app, 'lookupPullRequest', pullRequest(12, 4));
          await sendMenu(app, 'show-code');
          await page.locator('.repo-row button[aria-label="Open with…"]').first().click();
          const line = page.getByRole('menuitem', { name: 'Open PR #12' });
          await pointAt(page, line);
          await expect(line).toHaveAttribute('title', 'Open PR #12: A title — checked 4 min ago');
        },
        { extraConfig: { workspace_path: workspace, repositories: [{ name: 'site' }] } },
      )();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

test(
  'the sync state tells the age of the last good reading, and when reading fails',
  withApp(async ({ app, window: page }) => {
    const pill = page.locator('.status-bar .status-pill').first();
    const readAgain = (): Promise<void> =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.send('auto-sync-status', {
          phase: 'disabled',
          enabled: true,
          intervalMinutes: 10,
          lastRunAt: null,
          nextRunAt: null,
          lastResult: null,
          lastError: null,
        }),
      );
    const snapshot = { pendingCount: 3, ahead: 0, hasUpstream: false, recentCommits: [] };
    await answerWith(app, 'syncStatusSnapshot', { ...snapshot, readAt: Date.now() - 4 * MINUTE });
    await readAgain();
    await expect(pill).toHaveText('3 to sync');
    await pointAt(page, pill);
    await expect(pill).toHaveAttribute(
      'title',
      '3 uncommitted · auto-sync on — checked 4 min ago — click for recent commits',
    );

    await answerWith(app, 'syncStatusSnapshot', null);
    await readAgain();
    await wait(page, 1);
    await expect(async () => {
      await pointAt(page, pill);
      await expect(pill).toHaveAttribute(
        'title',
        'Cannot read the sync state now — 3 uncommitted · auto-sync on — checked 5 min ago — click for recent commits',
        { timeout: 500 },
      );
    }).toPass();
    await expect(pill).toHaveText('3 to sync');

    // Without a reading, no change is not known: it does not say that all is synced.
    await answerWith(app, 'syncStatusSnapshot', {
      ...snapshot,
      pendingCount: 0,
      readAt: Date.now(),
    });
    await readAgain();
    await expect(pill).toHaveText('Synced');
    await answerWith(app, 'syncStatusSnapshot', null);
    await readAgain();
    await expect(pill).toHaveText('Sync');
    await expect(pill.locator('.status-dot')).toHaveClass(/status-dot--unknown/);
    await expect(pill).toHaveAttribute('title', /^Cannot read the sync state now — 0 uncommitted/);
  }),
);

test('the skills of the user are read again on focus, and only while their pane shows', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'condash-stale-skills-'));
  const addSkill = async (name: string): Promise<void> => {
    await mkdir(join(folder, 'skills', name), { recursive: true });
    await writeFile(join(folder, 'skills', name, 'SKILL.md'), `# ${name}\n`);
  };
  await addSkill('first');
  try {
    await withApp(
      async ({ app, window: page }) => {
        const skill = (name: string): Locator =>
          page.locator('.skills-pane .tree-dir-name', { hasText: name });
        const reads = await holdFirstCalls(app, 'readSkillsTree', 0);
        await sendMenu(app, 'show-skills');
        await expect.poll(reads.count).toBe(1);
        // The skills of the conception are watched: nothing to check.
        await leaveAndComeBack(app);
        await page.locator('.skills-pane .seg-item', { hasText: 'User' }).click();
        await expect(skill('first')).toBeVisible();
        expect(await reads.count()).toBe(2);

        await leaveAndComeBack(app, () => addSkill('second'));
        await expect(skill('second')).toBeVisible();
        expect(await reads.count()).toBe(3);

        await sendMenu(app, 'show-knowledge');
        await expect(page.locator('.knowledge-pane')).toBeVisible();
        await leaveAndComeBack(app, () => addSkill('third'));
        await leaveAndComeBack(app);
        expect(await reads.count()).toBe(3);
        await sendMenu(app, 'show-skills');
        await expect(skill('third')).toBeVisible();
        expect(await reads.count()).toBe(4);
      },
      {
        env: {
          CONDASH_USER_SKILLS_ROOT: join(folder, 'skills'),
          CONDASH_USER_AGENTS_MD: join(folder, 'AGENTS.md'),
        },
      },
    )();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test.describe('Settings', () => {
  const settings = (page: Page): Locator => page.locator('.settings-modal');
  const save = (page: Page): Locator => page.locator('.settings-save');
  const workspacePath = (page: Page): Locator => page.getByLabel('Workspace path');
  const shotsPath = (page: Page): Locator => page.getByLabel(/^Screenshot directory/);
  const conceptionFile = ({ conceptionDir }: BootedApp): string =>
    join(conceptionDir, '.condash', 'settings.json');
  const globalFile = ({ userDataDir }: BootedApp): string =>
    join(userDataDir, 'condash', 'settings.json');
  const readConfig = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'));
  const change = async (path: string, keys: Record<string, unknown>): Promise<void> =>
    writeFile(path, JSON.stringify({ ...(await readConfig(path)), ...keys }, null, 2) + '\n');

  const REPOSITORIES = Array.from({ length: 12 }, (_, index) => ({ name: `repo-${index}` }));
  const options = {
    extraConfig: { workspace_path: '/tmp/old-workspace', repositories: REPOSITORIES },
    globalConfig: { terminal: { shell: '/bin/sh', screenshot_dir: '/tmp/old-shots' } },
  };

  async function openSettings({ app, window: page }: BootedApp): Promise<void> {
    await sendMenu(app, 'open-settings');
    await expect(workspacePath(page)).toHaveValue('/tmp/old-workspace');
    await expect(shotsPath(page)).toHaveValue('/tmp/old-shots');
  }

  /** Resolves once the page has the next event of the file of the conception. */
  async function nextConfigEvent(page: Page): Promise<{ arrived: () => Promise<void> }> {
    await page.evaluate(() => {
      delete document.documentElement.dataset.changed;
      const stop = window.condash.onTreeEvents((events) => {
        if (!events.some((event) => event.kind === 'config')) return;
        stop();
        document.documentElement.dataset.changed = 'yes';
      });
    });
    return { arrived: () => page.locator('html[data-changed]').waitFor({ state: 'attached' }) };
  }

  /** Once the answers that are on their way are shown. */
  const settled = (page: Page): Promise<void> =>
    page.evaluate(async () => {
      await window.condash.getGlobalSettingsRaw();
      await window.condash.getConceptionConfigPath();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });

  test(
    'shows the new content of its files',
    withApp(async (booted) => {
      const { app, window: page } = booted;
      await openSettings(booted);
      await change(conceptionFile(booted), { workspace_path: '/tmp/new-workspace' });
      await expect(workspacePath(page)).toHaveValue('/tmp/new-workspace');
      // Nothing watches the global file.
      await leaveAndComeBack(app, () =>
        change(globalFile(booted), {
          terminal: { shell: '/bin/sh', screenshot_dir: '/tmp/new-shots' },
        }),
      );
      await expect(shotsPath(page)).toHaveValue('/tmp/new-shots');
      await expect(save(page)).toBeDisabled();
    }, options),
  );

  test(
    'keeps what is staged, saves it with what changed on disk, then follows again',
    withApp(async (booted) => {
      const { window: page } = booted;
      await openSettings(booted);
      await shotsPath(page).fill('/tmp/typed-shots');
      await shotsPath(page).blur();
      const event = await nextConfigEvent(page);
      await change(conceptionFile(booted), { workspace_path: '/tmp/new-workspace' });
      await event.arrived();
      await settled(page);
      await expect(shotsPath(page)).toHaveValue('/tmp/typed-shots');
      await expect(workspacePath(page)).toHaveValue('/tmp/old-workspace');

      await save(page).click();
      await expect(workspacePath(page)).toHaveValue('/tmp/new-workspace');
      await expect(shotsPath(page)).toHaveValue('/tmp/typed-shots');
      const saved = await readConfig(globalFile(booted));
      expect(saved.terminal.screenshot_dir).toBe('/tmp/typed-shots');
      expect((await readConfig(conceptionFile(booted))).workspace_path).toBe('/tmp/new-workspace');
    }, options),
  );

  test(
    'leaves a field alone while it is typed in, even back at its saved text',
    withApp(async (booted) => {
      const { window: page } = booted;
      await openSettings(booted);
      await workspacePath(page).click();
      await page.keyboard.press('End');
      await page.keyboard.type('x');
      await page.keyboard.press('Backspace');
      const event = await nextConfigEvent(page);
      await change(conceptionFile(booted), { workspace_path: '/tmp/new-workspace' });
      await event.arrived();
      await settled(page);
      await expect(workspacePath(page)).toHaveValue('/tmp/old-workspace');
      await page.keyboard.type('-typed');
      await expect(workspacePath(page)).toHaveValue('/tmp/old-workspace-typed');
      await page.keyboard.press('Control+A');
      await page.keyboard.type('/tmp/old-workspace');
      await workspacePath(page).blur();
      await expect(workspacePath(page)).toHaveValue('/tmp/new-workspace');
    }, options),
  );

  test(
    'drops an answer that comes after an edit and its save',
    withApp(async (booted) => {
      const { app, window: page } = booted;
      await openSettings(booted);
      const reads = await holdFirstCalls(app, 'getGlobalSettingsRaw', 1);
      await leaveAndComeBack(app, () =>
        change(globalFile(booted), {
          terminal: { shell: '/bin/sh', screenshot_dir: '/tmp/new-shots' },
        }),
      );
      await expect.poll(reads.count).toBe(1);
      await shotsPath(page).fill('/tmp/typed-shots');
      await save(page).click();
      await expect(save(page)).toBeDisabled();
      await expect(shotsPath(page)).toHaveValue('/tmp/typed-shots');
      const before = await reads.count();
      await reads.releaseWithOriginal(0);
      // It is read once more, and that answer is the saved text.
      await expect.poll(reads.count).toBe(before + 1);
      await settled(page);
      await expect(shotsPath(page)).toHaveValue('/tmp/typed-shots');
    }, options),
  );

  test(
    'a save of its own redraws nothing and does not move the reader',
    withApp(async (booted) => {
      const { window: page } = booted;
      await openSettings(booted);
      const first = settings(page).locator('#settings-section-repositories input').first();
      await workspacePath(page).fill('/tmp/typed-workspace');
      await workspacePath(page).blur();
      await first.evaluate((element) => {
        element.dataset.probe = 'same';
        const scroller = document.querySelector('.settings-scroll')!;
        scroller.scrollTop -= 40;
        document.documentElement.dataset.place = String(scroller.scrollTop);
      });
      const event = await nextConfigEvent(page);
      await save(page).click();
      await expect(save(page)).toBeDisabled();
      await page.evaluate(() => {
        new MutationObserver(() => (document.documentElement.dataset.redrawn = 'yes')).observe(
          document.querySelector('.settings-scroll')!,
          { subtree: true, childList: true, characterData: true },
        );
      });
      await event.arrived();
      await settled(page);
      await expect(first).toHaveAttribute('data-probe', 'same');
      await expect(page.locator('html[data-redrawn]')).toHaveCount(0);
      const place = await page.evaluate(
        () =>
          String(document.querySelector('.settings-scroll')!.scrollTop) ===
          document.documentElement.dataset.place,
      );
      expect(place).toBe(true);
    }, options),
  );

  const rows = (page: Page): Locator =>
    page.locator('#settings-section-repositories .settings-repo-row');
  const rowNames = (page: Page): Promise<string[]> =>
    page
      .locator('#settings-section-repositories .settings-repo-name')
      .evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value));
  const drag = (page: Page, index: number, type: string): Promise<void> =>
    rows(page)
      .nth(index)
      .evaluate((row, name) => {
        const dataTransfer = new DataTransfer();
        row.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer }));
      }, type);
  const named = (names: string): { name: string }[] => [...names].map((name) => ({ name }));
  const letters = {
    ...options,
    extraConfig: { ...options.extraConfig, repositories: named('abcde') },
  };

  test(
    'a row being dragged keeps its list, and the file is followed again after',
    withApp(async (booted) => {
      const { window: page } = booted;
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await openSettings(booted);
      const changeWhileDragged = async (names: string): Promise<void> => {
        const event = await nextConfigEvent(page);
        await change(conceptionFile(booted), { repositories: named(names) });
        await event.arrived();
        await settled(page);
      };

      await drag(page, 4, 'dragstart');
      await changeWhileDragged('ab');
      expect(await rowNames(page)).toEqual([...'abcde']);
      await drag(page, 4, 'dragend');
      await expect.poll(() => rowNames(page)).toEqual([...'ab']);

      await drag(page, 1, 'dragstart');
      await changeWhileDragged('zab');
      await drag(page, 0, 'dragover');
      await drag(page, 0, 'drop');
      expect(await rowNames(page)).toEqual([...'ba']);
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect.poll(() => rowNames(page)).toEqual([...'zab']);
      expect(errors).toEqual([]);
    }, letters),
  );

  test(
    'a save that ends during a drag and brings another list ends the drag',
    withApp(async (booted) => {
      const { app, window: page } = booted;
      await openSettings(booted);
      await workspacePath(page).fill('/tmp/typed-workspace');
      await change(conceptionFile(booted), { repositories: named('zab') });
      // The save reads the file that changed, to merge with it.
      const reads = await holdFirstCalls(app, 'readNote', 1);
      await save(page).click();
      await expect.poll(reads.count).toBe(1);
      await drag(page, 1, 'dragstart');
      await reads.releaseWithOriginal(0);
      await expect.poll(() => rowNames(page)).toEqual([...'zab']);
      // No `dragend` comes from a row that is gone: the file is followed all the same.
      await change(conceptionFile(booted), { repositories: named('zabc') });
      await expect.poll(() => rowNames(page)).toEqual([...'zabc']);
      await drag(page, 0, 'drop');
      expect(await rowNames(page)).toEqual([...'zabc']);
      await expect(save(page)).toBeDisabled();
    }, letters),
  );

  test(
    'a theme changed outside stays once Settings is closed, and a preview does not',
    withApp(
      async (booted) => {
        const { app, window: page } = booted;
        const theme = page.locator('html');
        await openSettings(booted);
        await leaveAndComeBack(app, () => change(globalFile(booted), { theme: 'dark' }));
        await expect(theme).toHaveAttribute('data-theme', 'dark');
        await page.keyboard.press('Escape');
        await expect(settings(page)).toHaveCount(0);
        await expect(theme).toHaveAttribute('data-theme', 'dark');

        // Changed while Settings was closed: read when it opens.
        await change(globalFile(booted), { theme: 'light' });
        await openSettings(booted);
        await expect(theme).toHaveAttribute('data-theme', 'light');
        await settings(page).locator('.theme-card[data-theme-id="dark"]').click();
        await expect(theme).toHaveAttribute('data-theme', 'dark');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Discard and close' }).click();
        await expect(settings(page)).toHaveCount(0);
        await expect(theme).toHaveAttribute('data-theme', 'light');
      },
      { ...options, globalConfig: { ...options.globalConfig, theme: 'light' } },
    ),
  );

  for (const [name, spoil] of Object.entries({
    broken: (path: string) => writeFile(path, '{ "workspace_path": "/tmp/secret", oops'),
    deleted: (path: string) => unlink(path),
  })) {
    test(
      `a file that is ${name} keeps its last settings on screen, and says so until it is back`,
      withApp(async (booted) => {
        const { app, window: page } = booted;
        await openSettings(booted);
        const path = conceptionFile(booted);
        const before = await readFile(path, 'utf8');
        await spoil(path);
        const error = settings(page).locator('.modal-error');
        await expect(error).toContainText('as they were last read');
        await expect(error).not.toContainText('secret');
        await expect(workspacePath(page)).toHaveValue('/tmp/old-workspace');
        // Nothing is written over it, and nothing typed is lost.
        await workspacePath(page).fill('/tmp/typed-workspace');
        await save(page).click();
        await expect(error).toHaveCount(2);
        await expect(workspacePath(page)).toHaveValue('/tmp/typed-workspace');
        expect(await readFile(path, 'utf8').catch(() => '')).not.toContain('typed');
        await page.getByRole('button', { name: 'Discard', exact: true }).click();
        // The watcher does not see a deleted file come back: the focus does.
        await leaveAndComeBack(app, () =>
          writeFile(path, before.replace('old-workspace', 'new-workspace')),
        );
        await expect(workspacePath(page)).toHaveValue('/tmp/new-workspace');
        await expect(error).toHaveCount(0);
      }, options),
    );
  }
});

test(
  'the agents of the terminal follow a save in Settings',
  withApp(
    async ({ app, window: page }) => {
      const names = async (): Promise<string[]> => {
        await page.getByRole('button', { name: 'Spawn new terminal' }).first().click();
        const all = await page.locator('.terminal-tab-dropdown-menu li').allTextContents();
        await page.keyboard.press('Escape');
        return all;
      };
      await expect.poll(names).toEqual(['New shell', 'Old agent']);
      await sendMenu(app, 'open-settings');
      const field = page.locator('#settings-section-agents input[type="text"]').first();
      await expect(field).toHaveValue('Old agent');
      await field.fill('New agent');
      await page.locator('.settings-save').click();
      await expect(page.locator('.settings-save')).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(page.locator('.settings-modal')).toHaveCount(0);
      await expect.poll(names).toEqual(['New shell', 'New agent']);
    },
    {
      globalConfig: {
        layout: { projects: true, working: 'code', terminal: true },
        agents: [{ id: 'one', label: 'Old agent', command: 'true' }],
      },
    },
  ),
);

test(
  'a missing screenshot folder and a missing project are answers, not errors',
  withApp(
    async ({ app, window: page, conceptionDir: root }) => {
      let log = '';
      app.process().stderr?.on('data', (chunk) => (log += chunk));
      app.process().stdout?.on('data', (chunk) => (log += chunk));
      const gone = join(root, 'projects', '2026-04', '2026-04-01-gone', 'README.md');
      const answers = await page.evaluate(
        (path) =>
          Promise.all([
            window.condash.termLatestScreenshot('/nonexistent/shots'),
            window.condash.getProject(path),
          ]),
        gone,
      );
      expect(answers).toEqual([null, null]);
      // Another folder than the one of the settings stays refused.
      await expect(
        page.evaluate((path) => window.condash.termLatestScreenshot(path), root),
      ).rejects.toThrow(/does not match/);
      await expect.poll(() => log).toContain("handler for 'termLatestScreenshot'");
      expect(log.match(/Error occurred in handler/g)).toHaveLength(1);
    },
    { globalConfig: { terminal: { shell: '/bin/sh', screenshot_dir: '/nonexistent/shots' } } },
  ),
);
