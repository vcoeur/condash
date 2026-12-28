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

async function seedResource(root: string, title: string) {
  await mkdir(join(root, 'resources'), { recursive: true });
  await writeFile(join(root, 'resources', 'note.md'), `# ${title}\n`);
}

/** A second tree here holds no project: its Welcome screen would hide the pane. */
const WELCOME_SEEN = { welcome: { dismissed: true } };

test('review: an in-flight conception switch cannot show the hidden next tree', async () => {
  const second = await mkdtemp(join(tmpdir(), 'condash-review-next-'));
  await mkdir(join(second, '.condash'), { recursive: true });
  await writeFile(join(second, '.condash', 'settings.json'), '{}');
  await seedResource(second, 'hidden-second-tree');
  const booted = await bootApp({
    prepare: (root) => seedResource(root, 'visible-first-tree'),
    globalConfig: WELCOME_SEEN,
  });
  try {
    const { window: page, app } = booted;
    await page.getByRole('button', { name: 'Resources', exact: true }).click();
    await expect(page.locator('.resources-card')).toContainText('visible-first-tree');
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
      .getByRole('button', { name: 'Resources', exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());
    // Long enough for the next tree to arrive, if anything asked for it.
    await page.waitForTimeout(700);
    await expect(page.locator('.resources-card')).toContainText('visible-first-tree');
    const switchCalls = await app.evaluate(
      () => (globalThis as unknown as { reviewProbe: ReviewProbe }).reviewProbe.calls,
    );
    expect(switchCalls.openConception).toBe(1);
    await releaseResult(app);
    await expect(page.locator('.status-bar-path')).toHaveText(second);
    // The refused click did not hide the pane either.
    await expect(page.locator('.resources-card')).toContainText('hidden-second-tree');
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
      .getByRole('button', { name: 'Diagnostics', exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.locator('.perf-view')).toHaveCount(0);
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
      const booted = await bootApp({ globalConfig: WELCOME_SEEN });
      try {
        const { window: page, app } = booted;
        const button = page.getByRole('button', { name: 'Diagnostics', exact: true });
        await button.click();
        await page
          .locator('.perf-view')
          .evaluate((pane: HTMLElement) => (pane.dataset.firstTree = ''));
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
        await expect(page.locator('.perf-view')).toBeVisible();
        await expect(page.locator('.perf-view[data-first-tree]')).toHaveCount(0);
        await expect(button).not.toHaveAttribute('aria-disabled', 'true');
        await expect(button).toHaveAttribute('aria-pressed', 'true');
      } finally {
        await booted.cleanup();
        await rm(second, { recursive: true, force: true });
      }
    });
  }
}
