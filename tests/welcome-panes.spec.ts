import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootApp, sendMenu } from './fixtures/electron-app';

/** Leave neither projects nor knowledge, which is what brings Welcome up. */
async function emptyTree(root: string): Promise<void> {
  await rm(join(root, 'projects'), { recursive: true, force: true });
  await rm(join(root, 'knowledge'), { recursive: true, force: true });
  await mkdir(join(root, 'projects'), { recursive: true });
  await mkdir(join(root, '.condash'), { recursive: true });
}

async function seedLog(root: string): Promise<void> {
  const now = new Date();
  const day = join(
    root,
    '.condash',
    'logs',
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  );
  await mkdir(day, { recursive: true });
  const meta = { sid: 't-welcome', side: 'my', cmd: 'welcome', started: now.toISOString() };
  await writeFile(
    join(day, '091203-t-welcome.txt'),
    `# condash: ${JSON.stringify({ ...meta, kind: 'transcript' })}\nsearchable transcript\n`,
  );
}

function railButton(page: Page, name: string): Locator {
  return page.locator('.rail').getByRole('button', { name, exact: true });
}

const PANES: [string, string][] = [
  ['Code (Ctrl+Shift+C)', '.pane-working .empty-cta'],
  ['Automations', '.pane-working .tasks-pane'],
];

async function switchConception(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, path) =>
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu-open-recent', path),
    path,
  );
}

test('choosing a pane in the right bar puts Welcome away until a restart', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({ prepare: emptyTree });
  const other = await mkdtemp(join(tmpdir(), 'condash-welcome-other-'));
  try {
    await emptyTree(other);
    await writeFile(join(other, '.condash', 'settings.json'), '{}');
    let { app, window } = booted;
    for (const [name, content] of PANES) {
      const welcome = window.locator('.welcome-screen');
      await expect(welcome).toBeVisible();
      await expect(window.locator('.rail-item[aria-pressed="true"]')).toHaveCount(0);

      await railButton(window, name).click();
      await expect(welcome).toHaveCount(0);
      await expect(window.locator(content)).toBeVisible();
      await expect(railButton(window, name)).toHaveAttribute('aria-pressed', 'true');
      // From here on the button is the usual toggle.
      await railButton(window, name).click();
      await expect(window.locator('.pane-working')).toHaveCount(0);
      await expect(welcome).toHaveCount(0);
      await railButton(window, name).click();
      await expect(window.locator(content)).toBeVisible();

      ({ app, window } = await booted.restart());
    }

    // Nothing was saved, and the pane restored at boot does not hide Welcome.
    await expect(window.locator('.welcome-screen')).toBeVisible();
    const saved = await readFile(join(booted.userDataDir, 'condash', 'settings.json'), 'utf8');
    expect(JSON.parse(saved).layout.working).toBe('automations');
    expect(JSON.parse(saved).welcome?.dismissed).toBeUndefined();

    // The choice holds for another empty conception opened in this session.
    await railButton(window, 'Diagnostics').click();
    await expect(window.locator('.perf-view')).toBeVisible();
    await switchConception(app, other);
    await expect(window.locator('.status-bar-path')).toHaveText(other);
    await expect(window.locator('.perf-view')).toBeVisible();
    await expect(window.locator('.welcome-screen')).toHaveCount(0);
  } finally {
    await booted.cleanup();
    await rm(other, { recursive: true, force: true });
  }
});

test('a pane chosen while the projects load keeps Welcome away, the saved one does not', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({
    prepare: emptyTree,
    globalConfig: { layout: { working: 'automations' } },
  });
  const { app, window } = booted;
  const welcome = window.locator('.welcome-screen');
  try {
    await expect(welcome).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('listProjects');
      ipcMain.handle(
        'listProjects',
        () =>
          new Promise((resolve) => {
            (globalThis as any).releaseProjects = () => resolve([]);
          }),
      );
    });
    for (const choose of [false, true]) {
      await app.evaluate(() => void delete (globalThis as any).releaseProjects);
      await window.reload();
      await expect(window.locator('.pane-working .tasks-pane')).toBeVisible();
      await expect
        .poll(() => app.evaluate(() => typeof (globalThis as any).releaseProjects))
        .toBe('function');
      if (choose) await railButton(window, 'Diagnostics').click();
      await app.evaluate(() => (globalThis as any).releaseProjects());
      if (!choose) {
        await expect(welcome).toBeVisible();
        continue;
      }
      await window.waitForTimeout(500);
      await expect(window.locator('.perf-view')).toBeVisible();
      await expect(welcome).toHaveCount(0);
    }
  } finally {
    await booted.cleanup();
  }
});

test('the View menu and a log found by Search put Welcome away too', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({
    prepare: async (root) => {
      await emptyTree(root);
      await seedLog(root);
    },
    globalConfig: { terminal: { logging: { retentionDays: 0 } } },
  });
  try {
    let { app, window } = booted;
    await expect(window.locator('.welcome-screen')).toBeVisible();
    await sendMenu(app, 'show-code');
    await expect(window.locator('.pane-working .empty-cta')).toBeVisible();
    await expect(window.locator('.welcome-screen')).toHaveCount(0);

    ({ app, window } = await booted.restart());
    await expect(window.locator('.welcome-screen')).toBeVisible();
    await sendMenu(app, 'search');
    await window.locator('.search-modal-input').fill('searchable');
    await window.getByRole('radio', { name: 'Logs' }).click();
    await window.locator('.search-row').first().click();
    const viewer = window.locator('.logs-modal');
    await expect(viewer).toBeVisible();
    await expect(window.locator('.welcome-screen')).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);

    // The request was used up: coming back to Logs opens nothing.
    await railButton(window, 'Resources').click();
    await railButton(window, 'Logs').click();
    await expect(window.locator('.logs-session-card').first()).toBeVisible();
    await expect(viewer).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a template init later in the session still shows its one Welcome', async () => {
  test.setTimeout(60_000);
  const bare = await mkdtemp(join(tmpdir(), 'condash-welcome-init-'));
  const booted = await bootApp({
    prepare: emptyTree,
    globalConfig: { welcome: { initShown: true } },
  });
  const { app, window } = booted;
  try {
    await railButton(window, 'Logs').click();
    await expect(window.locator('.logs-pane')).toBeVisible();
    await app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
    }, bare);
    await sendMenu(app, 'open-folder');
    await expect(window.getByRole('button', { name: 'Initialise', exact: true })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(window.locator('.welcome-screen')).toBeVisible({ timeout: 15_000 });
    await window.reload();
    await expect(window.locator('.status-bar')).toBeVisible({ timeout: 15_000 });
    await expect(window.locator('.logs-pane')).toBeVisible();
    await expect(window.locator('.welcome-screen')).toHaveCount(0);
  } finally {
    await booted.cleanup();
    await rm(bare, { recursive: true, force: true });
  }
});
