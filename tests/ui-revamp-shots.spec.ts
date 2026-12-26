/**
 * Theme-system live screenshots.
 *
 * Same launch pattern as screenshots.spec.ts, but pointed at a REAL conception
 * tree (set CONDASH_SHOTS_CONCEPTION) so each theme is judged against real data
 * rather than a fixture. Skipped when that is unset. Boots once per preset and
 * captures the dashboard in it, then captures the Settings → Appearance theme
 * picker. Read-only towards the conception *tree*: render + screenshot only, no
 * mutating clicks (no sync-now, no new-project, no stop/run, and the settings
 * modal is opened but never saved). One exception, and it is the app's doing
 * rather than this spec's: booting loads the project list, and the pane then
 * prunes any done item out of the target tree's `starredProjects` (see
 * `reconcileStarred`). No README is touched and `.condash/` is gitignored.
 *
 * These are visual captures only — the picker's behavioural contract lives in
 * theme-picker.spec.ts, which runs against the standard fixture every time.
 *
 * Run as `CONDASH_SHOTS_CONCEPTION=<tree> npm run test -- ui-revamp-shots.spec.ts`. Output
 * lands in `tests/screenshots-out/ui-revamp/<name>.png` at
 * `VIEWPORT × DEVICE_SCALE`, the constants screenshots.spec.ts shares —
 * including the two-part scaling that spec documents: Electron's
 * `--force-device-scale-factor=2` alone leaves the page at `devicePixelRatio` 1
 * and the capture at the logical size, so the CDP device-metrics override below is what
 * actually makes the shots 2×.
 */

import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { THEME_PRESETS } from '../src/shared/themes';
import { SOFTWARE_WEBGL_SWITCHES } from './fixtures/electron-app';
import { makeEvaluateReliable } from './fixtures/reliable-evaluate';
import { VIEWPORT, DEVICE_SCALE } from './viewport';

const repoRoot = resolve(__dirname, '..');
const outRoot = resolve(__dirname, 'screenshots-out', 'ui-revamp');

/**
 * The real tree — never copied, never deleted, never mutated by this spec.
 *
 * Overridable so this isn't pinned to one machine, and the whole file skips
 * when the path is absent. That matters beyond developer convenience: the full
 * Playwright suite runs on CI **at tag time**, where no conception tree exists,
 * and a failing leg there cascades to a skipped `publish` — an orphan tag with
 * no Release. These are local visual captures; they must never gate a release.
 */
const REAL_CONCEPTION = process.env.CONDASH_SHOTS_CONCEPTION ?? '';

/** Every preset id paired with the `data-theme-kind` it must resolve to, read
 *  straight out of the registry. Derived rather than re-typed so neither a NEW
 *  preset nor a `kind` change on an existing one can leave this spec asserting
 *  something the app no longer does — hardcoding "light is light, everything
 *  else is dark" went stale the moment Mist shipped as a second light preset,
 *  and a hand-maintained map would go stale the same way on a re-classification. */
const THEME_KINDS = THEME_PRESETS.map((preset) => [preset.id, preset.kind] as const);

test.skip(
  !REAL_CONCEPTION || !existsSync(REAL_CONCEPTION),
  'set CONDASH_SHOTS_CONCEPTION to an existing conception tree to capture theme shots',
);

interface Booted {
  app: ElectronApplication;
  page: Page;
  userDataDir: string;
}

async function boot(theme: string): Promise<Booted> {
  const userDataDir = await mkdtemp(join(tmpdir(), 'condash-ui-revamp-userdata-'));

  await mkdir(join(userDataDir, 'condash'), { recursive: true });
  // Same 50/50 projects+code layout seed as screenshots.spec.ts so the shots
  // are comparable to the docs captures. Terminal off by default.
  await writeFile(
    join(userDataDir, 'condash', 'settings.json'),
    JSON.stringify(
      {
        lastConceptionPath: REAL_CONCEPTION,
        recentConceptionPaths: [REAL_CONCEPTION],
        theme,
        layout: {
          projects: true,
          working: 'code',
          terminal: false,
          projectsSplit: 0.5,
        },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--force-device-scale-factor=2', ...SOFTWARE_WEBGL_SWITCHES],
    cwd: repoRoot,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: userDataDir,
      CONDASH_FORCE_PROD: '1',
    },
  });
  makeEvaluateReliable(app);
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // Pin the logical viewport AND the scale factor so the captured PNG is
  // exactly `VIEWPORT × DEVICE_SCALE`. `page.setViewportSize` cannot carry the
  // scale factor — it pins the page to dpr 1 — so the override goes through CDP.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    deviceScaleFactor: DEVICE_SCALE,
    mobile: false,
  });
  // Collapse animations/transitions (same trick as tests/fixtures/electron-app.ts):
  // under xvfb the settings-revamp transitions can keep elements "unstable"
  // for Playwright's actionability checks. Final rendered pixels are unaffected.
  await page
    .addStyleTag({
      content: `*, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        scroll-behavior: auto !important;
      }`,
    })
    .catch(() => undefined);
  // Wait for the activity rail so we know the renderer mounted.
  await page.locator('.rail').first().waitFor({ state: 'visible', timeout: 15_000 });
  // The persisted theme is applied by use-theme once the bootstrap IPC lands,
  // so wait for the attribute rather than forcing it — that way the shot also
  // proves the real hydration path set it.
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    theme,
    { timeout: 10_000 },
  );
  return { app, page, userDataDir };
}

async function shutdown(b: Booted): Promise<void> {
  await b.app.close().catch(() => undefined);
  // Only the temp XDG dir is removed — the real conception is untouched.
  await rm(b.userDataDir, { recursive: true, force: true });
}

async function settle(page: Page, ms = 400): Promise<void> {
  await page.waitForTimeout(ms);
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(outRoot, { recursive: true });
  try {
    await page.screenshot({
      path: join(outRoot, `${name}.png`),
      fullPage: false,
      timeout: 8_000,
    });
  } catch (err) {
    console.error(`[shoot] ui-revamp/${name} failed: ${(err as Error).message}`);
  }
}

/** Send a menu-command IPC to the renderer, same as screenshots.spec.ts. */
async function sendMenu(app: ElectronApplication, command: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, cmd) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.webContents.send('menu-command', cmd);
  }, command);
}

for (const [theme, expectedKind] of THEME_KINDS) {
  test(`capture the ${theme} theme against the real conception`, async () => {
    test.setTimeout(180_000);
    const b = await boot(theme);
    const { page } = b;
    try {
      await page.locator('.rail').first().waitFor({ state: 'visible' });
      // The real tree is larger than the demo fixture, so give the first tree
      // read a little longer before capturing.
      await settle(page, 1500);
      await shoot(page, `theme-${theme}-dashboard`);

      // Every preset must resolve to its registry `kind` — that is what every
      // hljs / app-pill / dashboard dark rule keys on.
      const kind = await page.evaluate(() => document.documentElement.dataset.themeKind);
      expect(kind).toBe(expectedKind);
    } finally {
      await shutdown(b);
    }
  });
}

test('capture the Settings theme picker and its selection preview', async () => {
  test.setTimeout(180_000);
  // Boot on warm-gallery so the preview has something to change *to*.
  const b = await boot('dark');
  const { page } = b;
  try {
    await settle(page, 1500);
    await sendMenu(b.app, 'open-settings');
    await settle(page, 600);

    const picker = page.locator('.theme-picker');
    await picker.waitFor({ state: 'visible', timeout: 10_000 });
    await picker.scrollIntoViewIfNeeded();
    await settle(page, 300);
    await shoot(page, 'theme-picker');
    // The swatch is absolutely-positioned inside, so a layout regression would
    // collapse it to zero width and still screenshot as a plausible-looking
    // card. Assert it actually has area.
    const swatchWidth = await page
      .locator('.theme-card-swatch')
      .first()
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(swatchWidth).toBeGreaterThan(40);

    // Select the light card: the whole modal (and the app behind it) should
    // repaint in Paper without anything being saved.
    const lightCard = page.locator('.theme-card[data-theme-id="light"]');
    await lightCard.click();
    await settle(page, 300);
    const previewed = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(previewed).toBe('light');
    await shoot(page, 'theme-picker-preview-light');

    // The pointer is inert — only the selection previews. Moving away holds
    // Paper, and it is still unsaved until Save.
    await page.locator('.settings-field-label').first().hover();
    await settle(page, 300);
    const held = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(held).toBe('light');
  } finally {
    await shutdown(b);
  }
});
