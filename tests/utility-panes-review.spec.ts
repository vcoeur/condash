import { expect, test, type ElectronApplication } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootApp, sendMenu } from './fixtures/electron-app';

type ReviewProbe = {
  calls: Record<string, number>;
  release?: () => void;
};

async function holdResult(app: ElectronApplication, held: string, counted: string[]) {
  await app.evaluate(
    ({ ipcMain }, { held, counted }) => {
      const probe: ReviewProbe = { calls: {} };
      (globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe = probe;
      const handlers = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
      )._invokeHandlers;
      for (const channel of [held, ...counted]) {
        const original = handlers.get(channel)!;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (event, ...args) => {
          probe.calls[channel] = (probe.calls[channel] ?? 0) + 1;
          const result = await original(event, ...args);
          if (channel === held) {
            await new Promise<void>((resolve) => {
              probe.release = resolve;
            });
          }
          return result;
        });
      }
    },
    { held, counted },
  );
}

async function releaseResult(app: ElectronApplication) {
  await app.evaluate(() => {
    (globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.release?.();
  });
}

async function failAfterMainSwitch(app: ElectronApplication, channel: string) {
  await app.evaluate(({ ipcMain }, channel) => {
    const handlers = (
      ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
    )._invokeHandlers;
    const original = handlers.get(channel)!;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      await original(event, ...args);
      throw new Error('injected response failure after main switch');
    });
  }, channel);
}

async function seedLog(root: string, archived = false, cmd = 'review') {
  const now = new Date();
  const day = archived
    ? ['2024', '01', '02']
    : [
        String(now.getFullYear()),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
      ];
  const dir = join(root, '.condash', 'logs', ...day);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, '091203-t-review.txt'),
    '# condash: ' +
      JSON.stringify({ sid: 't-review', cmd, started: now.toISOString() }) +
      '\nreview transcript\n',
  );
}

/** A second tree here holds no project: its Welcome screen would hide the pane. */
const WELCOME_SEEN = { welcome: { dismissed: true } };

test('review: keyboard-only Logs can reach an archive when no recent sessions exist', async () => {
  const booted = await bootApp({
    globalConfig: { terminal: { logging: { retentionDays: 0 } } },
    prepare: (root) => seedLog(root, true),
  });
  try {
    const page = booted.window;
    await page.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(page.locator('.logs-month-header')).toHaveCount(1);
    await expect(page.locator('.logs-session-card')).toHaveCount(0);
    await page.locator('.logs-pane').getByRole('button', { name: 'Refresh' }).focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('.logs-month-header')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.logs-session-card')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(page.locator('.logs-session-card')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('review: a completed delete must not refetch Logs after its pane is disposed', async () => {
  const second = await mkdtemp(join(tmpdir(), 'condash-review-logs-next-'));
  await mkdir(join(second, '.condash'), { recursive: true });
  await writeFile(join(second, '.condash', 'settings.json'), '{}');
  const booted = await bootApp({
    prepare: (root) => seedLog(root),
    globalConfig: WELCOME_SEEN,
  });
  try {
    const { window: page, app } = booted;
    await page.getByRole('button', { name: 'Logs', exact: true }).click();
    await page.locator('.logs-session-card').click();
    await expect(page.locator('.logs-line')).toContainText(['review transcript']);
    await holdResult(app, 'logsDeleteSession', ['logsListDays', 'logsListSessions']);
    await page.getByRole('button', { name: 'Delete this session', exact: true }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect
      .poll(() =>
        app.evaluate(() =>
          Boolean((globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.release),
        ),
      )
      .toBe(true);
    await app.evaluate(({ BrowserWindow }, path) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu-open-recent', path);
    }, second);
    await expect(page.locator('.status-bar-path')).toHaveText(second);
    await expect(page.locator('.logs-pane')).toBeVisible();
    const before = await app.evaluate(
      () => (globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.calls,
    );
    await releaseResult(app);
    // A real main round-trip is a barrier behind delivery of the held result.
    await page.evaluate(() => window.condash.getConceptionPath());
    const counts = await app.evaluate(
      () => (globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.calls,
    );
    expect(counts).toEqual(before);
    expect(counts.logsDeleteSession).toBe(1);
  } finally {
    await releaseResult(booted.app);
    await booted.cleanup();
    await rm(second, { recursive: true, force: true });
  }
});

test('review: an in-flight conception switch cannot show the hidden next tree', async () => {
  const second = await mkdtemp(join(tmpdir(), 'condash-review-next-'));
  await mkdir(join(second, '.condash'), { recursive: true });
  await writeFile(join(second, '.condash', 'settings.json'), '{}');
  await seedLog(second, false, 'hidden-second-tree');
  const booted = await bootApp({
    prepare: (root) => seedLog(root, false, 'visible-first-tree'),
    globalConfig: WELCOME_SEEN,
  });
  try {
    const { window: page, app } = booted;
    await page.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(page.locator('.logs-session-card')).toContainText('visible-first-tree');
    await holdResult(app, 'openConception', []);
    await app.evaluate(({ BrowserWindow }, path) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu-open-recent', path);
    }, second);
    await expect
      .poll(() =>
        app.evaluate(() =>
          Boolean((globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.release),
        ),
      )
      .toBe(true);
    await expect(page.locator('.status-bar-path')).toHaveText(booted.conceptionDir);
    expect(await page.evaluate(() => window.condash.getConceptionPath())).toBe(second);
    await app.evaluate(({ BrowserWindow }, path) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu-open-recent', path);
    }, booted.conceptionDir);
    await page
      .getByRole('button', { name: 'Logs', exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.locator('.logs-pane')).toHaveCount(0);
    const switchCalls = await app.evaluate(
      () => (globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.calls,
    );
    expect(switchCalls.openConception).toBe(1);
    await releaseResult(app);
    await expect(page.locator('.status-bar-path')).toHaveText(second);
    // The refused click did not hide the pane either.
    await expect(page.locator('.logs-session-card')).toContainText('hidden-second-tree');
  } finally {
    await releaseResult(booted.app);
    await booted.cleanup();
    await rm(second, { recursive: true, force: true });
  }
});

test('review: picker transition owns the root until renderer commit and rejects overlap', async () => {
  const second = await mkdtemp(join(tmpdir(), 'condash-review-picker-'));
  await mkdir(join(second, '.condash'), { recursive: true });
  await writeFile(join(second, '.condash', 'settings.json'), '{}');
  const booted = await bootApp();
  try {
    const { window: page, app } = booted;
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, second);
    await holdResult(app, 'pickConceptionPath', ['openConception']);
    await sendMenu(app, 'open-folder');
    await expect
      .poll(() =>
        app.evaluate(() =>
          Boolean((globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.release),
        ),
      )
      .toBe(true);
    await expect(page.locator('.status-bar-path')).toHaveText(booted.conceptionDir);
    expect(await page.evaluate(() => window.condash.getConceptionPath())).toBe(second);
    await sendMenu(app, 'open-folder');
    await page
      .getByRole('button', { name: 'Logs', exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.locator('.logs-pane')).toHaveCount(0);
    const calls = await app.evaluate(
      () => (globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.calls,
    );
    expect(calls.pickConceptionPath).toBe(1);
    expect(calls.openConception ?? 0).toBe(0);
    await releaseResult(app);
    await expect(page.locator('.status-bar-path')).toHaveText(second);
  } finally {
    await releaseResult(booted.app);
    await booted.cleanup();
    await rm(second, { recursive: true, force: true });
  }
});

for (const entry of ['menu', 'picker'] as const) {
  for (const outcome of ['success', 'failure'] as const) {
    test(`review: ${entry} conception ${outcome} remounts the open pane and frees the bar`, async () => {
      const second = await mkdtemp(join(tmpdir(), 'condash-review-switch-next-'));
      await mkdir(join(second, '.condash'), { recursive: true });
      await writeFile(join(second, '.condash', 'settings.json'), '{}');
      const booted = await bootApp({
        prepare: (root) => seedLog(root),
        globalConfig: WELCOME_SEEN,
      });
      try {
        const { window: page, app } = booted;
        const button = page.getByRole('button', { name: 'Logs', exact: true });
        await button.click();
        await page.locator('.logs-session-card').click();
        await expect(page.locator('.logs-modal')).toBeVisible();
        if (entry === 'picker') {
          await app.evaluate(({ dialog }, path) => {
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
          }, second);
        }
        if (outcome === 'failure') {
          await failAfterMainSwitch(
            app,
            entry === 'menu' ? 'openConception' : 'pickConceptionPath',
          );
        }
        if (entry === 'menu') {
          await app.evaluate(({ BrowserWindow }, path) => {
            BrowserWindow.getAllWindows()[0]?.webContents.send('menu-open-recent', path);
          }, second);
        } else {
          await sendMenu(app, 'open-folder');
        }
        await expect(page.locator('.status-bar-path')).toHaveText(second);
        await expect(page.locator('.logs-pane')).toBeVisible();
        await expect(page.locator('.logs-session-card, .logs-modal')).toHaveCount(0);
        await expect(button).not.toHaveAttribute('aria-disabled', 'true');
        await expect(button).toHaveAttribute('aria-pressed', 'true');
      } finally {
        await booted.cleanup();
        await rm(second, { recursive: true, force: true });
      }
    });
  }
}
