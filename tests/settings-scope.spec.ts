import { test, expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, type BootedApp } from './fixtures/electron-app';
import { openGroup, settingLine } from './fixtures/settings-window';

/**
 * Scope-partitioned Settings modal (project 2026-06-27-settings-scope-revamp).
 *
 * The old two-tab + inheritance-badge UI is gone. Every setting now has exactly
 * one home file and the modal renders one scrolling surface, with the rail
 * grouped under two scope headers (This machine → settings.json;
 * This conception → .condash/settings.json) and each setting carrying a scope
 * chip that tells its file. This replaces tests/settings-tabs.spec.ts.
 */

/** Open Settings the same way the File menu does — fire the `open-settings`
 *  menu command into the renderer via the channel the production menu uses. */
async function openSettings(booted: BootedApp): Promise<Locator> {
  await booted.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.send('menu-command', 'open-settings');
  });
  const modal = booted.window.locator('.settings-modal');
  await expect(modal).toBeVisible();
  return modal;
}

/** Read + parse a settings file, treating a missing/empty file as `{}`. */
async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(path, 'utf8');
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
}

const ALL_SECTIONS = [
  'recents',
  'appearance',
  'terminal',
  'agents',
  'open-with',
  'auto-sync',
  'workspace',
  'repositories',
  'retired',
] as const;

test('settings modal: scope-grouped rail, no tabs, scope chips', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ extraConfig: {} });
  try {
    const modal = await openSettings(booted);

    // The old tab + panel machinery is gone entirely.
    await expect(modal.locator('[role="tablist"]')).toHaveCount(0);
    await expect(modal.locator('[role="tab"]')).toHaveCount(0);
    await expect(modal.locator('#settings-panel-global')).toHaveCount(0);
    await expect(modal.locator('#settings-panel-conception')).toHaveCount(0);
    await expect(modal.locator('.settings-tabpanel')).toHaveCount(0);

    // The rail shows two scope groups with their heads.
    const groups = modal.locator('nav.settings-rail .settings-rail-group');
    await expect(groups).toHaveCount(2);
    await expect(
      modal.locator('.settings-rail-group[data-scope="global"] .settings-rail-group-head'),
    ).toContainText('● This machine');
    await expect(
      modal.locator('.settings-rail-group[data-scope="conception"] .settings-rail-group-head'),
    ).toContainText('◆ This conception');
    await expect(modal).not.toContainText('Personal');

    // Every section renders at once on the single scrolling surface — no
    // section is hidden behind a tab.
    for (const id of ALL_SECTIONS) {
      await expect(modal.locator(`section#settings-section-${id}`)).toHaveCount(1);
    }

    // Each setting carries a scope chip, that of the file of its section.
    for (const [scope, others] of [
      ['global', 'conception'],
      ['conception', 'global'],
    ]) {
      const sections = modal.locator(`.settings-section[data-scope="${scope}"]`);
      const count = await sections.locator('.settings-line').count();
      expect(count).toBeGreaterThan(0);
      await expect(sections.locator(`.settings-scope-chip--${scope}`)).toHaveCount(count);
      await expect(sections.locator(`.settings-scope-chip--${others}`)).toHaveCount(0);
    }
  } finally {
    await booted.cleanup();
  }
});

test('settings modal: conception + global fields round-trip to their own files', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ extraConfig: {} });
  const conceptionPath = join(booted.conceptionDir, '.condash', 'settings.json');
  // The fixture isolates the per-machine settings.json under
  // <userDataDir>/condash/ (XDG_CONFIG_HOME → app.getPath('userData')).
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  try {
    const modal = await openSettings(booted);

    // CONCEPTION field — the Repositories folder writes .condash/settings.json.
    const workspaceSection = modal.locator('#settings-section-workspace');
    await workspaceSection.scrollIntoViewIfNeeded();
    const workspaceInput = workspaceSection.locator('input[type="text"]').first();
    await workspaceInput.fill('/tmp/scope-workspace');
    await workspaceInput.blur();

    // GLOBAL field — picking the Warm Gallery theme card writes the per-machine
    // settings.json. Theme is global-only: there is no per-conception override.
    await modal.locator('#settings-section-appearance .theme-card[data-theme-id="dark"]').click();

    // Nothing reaches disk until Save — one click flushes both drafts, each
    // through its own file's CAS write.
    await modal.locator('button.settings-save').click();

    // The conception file received workspace_path and never the global theme.
    await expect
      .poll(async () => (await readJson(conceptionPath)).workspace_path)
      .toBe('/tmp/scope-workspace');
    expect(Object.prototype.hasOwnProperty.call(await readJson(conceptionPath), 'theme')).toBe(
      false,
    );

    // The global file received the theme and never the conception-scoped
    // workspace_path.
    await expect.poll(async () => (await readJson(globalPath)).theme).toBe('dark');
    expect(Object.prototype.hasOwnProperty.call(await readJson(globalPath), 'workspace_path')).toBe(
      false,
    );
  } finally {
    await booted.cleanup();
  }
});

test('safe-merge is opt-in and round-trips only to personal settings', async ({}, testInfo) => {
  const booted = await bootApp();
  try {
    const modal = await openSettings(booted);
    const section = modal.locator('#settings-section-auto-sync');
    await section.scrollIntoViewIfNeeded();
    const integration = section.getByLabel('When the remote has new commits');
    await expect(integration).toHaveValue('ff-only');
    await integration.selectOption('safe-merge');
    await settingLine(booted.window, 'autoSync.integration')
      .getByRole('button', { name: 'More' })
      .click();
    await expect(section).toContainText('Safe merge keeps both histories');
    await modal.locator('button.settings-save').click();
    await expect
      .poll(
        async () => (await readJson(join(booted.userDataDir, 'condash', 'settings.json'))).autoSync,
      )
      .toEqual({ integration: 'safe-merge' });
    expect(
      (await readJson(join(booted.conceptionDir, '.condash', 'settings.json'))).autoSync,
    ).toBeUndefined();
    await section.screenshot({ path: testInfo.outputPath('safe-merge-setting.png') });
    await booted.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('auto-sync-status', {
        phase: 'idle',
        enabled: true,
        intervalMinutes: 10,
        lastRunAt: null,
        nextRunAt: null,
        lastResult: null,
        lastError: null,
        blockedEpisode: { since: 1_700_000_000_000, waitingCommits: 8 },
      });
    });
    await expect(section).toContainText('8 waiting commits');
    await expect(section).toContainText('first detected');
    await section.screenshot({ path: testInfo.outputPath('safe-merge-blocked-setting.png') });
  } finally {
    await booted.cleanup();
  }
});

test('settings modal: a UI-font category applies live and round-trips to settings.json', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ extraConfig: {} });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  try {
    const modal = await openSettings(booted);

    // Pick a Monospace family and Bold weight for the Card and list titles
    // category from that category's family/weight <select>s.
    await openGroup(booted.window, 'Interface fonts');
    const cardTitleField = settingLine(booted.window, 'uiFonts.cardTitle');
    await cardTitleField.scrollIntoViewIfNeeded();
    await cardTitleField
      .locator('[aria-label="Card and list titles font family"]')
      .selectOption('mono');
    await cardTitleField.locator('[aria-label="Card and list titles weight"]').selectOption('bold');

    await modal.locator('button.settings-save').click();

    // Round-trips to the per-machine file under uiFonts.cardTitle as a
    // {family, weight} object.
    await expect
      .poll(async () => (await readJson(globalPath)).uiFonts)
      .toEqual({ cardTitle: { family: 'mono', weight: 'bold' } });

    // Applied live: the hook sets the family + weight CSS variables and data
    // attributes on :root (no reload), so card titles restyle immediately. The
    // family variable resolves to the monospace brand base; weight is 700.
    await expect(booted.window.locator(':root')).toHaveAttribute('data-ui-font-card-title', 'mono');
    await expect(booted.window.locator(':root')).toHaveAttribute(
      'data-ui-weight-card-title',
      'bold',
    );
    const [cardTitleFace, monoBase, cardTitleWeight] = await booted.window.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return [
        cs.getPropertyValue('--ui-font-card-title').trim(),
        cs.getPropertyValue('--font-mono-base').trim(),
        cs.getPropertyValue('--ui-weight-card-title').trim(),
      ];
    });
    expect(cardTitleFace).toBe(monoBase);
    expect(cardTitleFace).toContain('monospace');
    expect(cardTitleWeight).toBe('700');
  } finally {
    await booted.cleanup();
  }
});

test('card titles default to the sans face, and only a picked serif gets the stroke', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ extraConfig: {} });
  try {
    const win = booted.window;
    const modal = await openSettings(booted);
    await openGroup(win, 'Interface fonts');
    const family = modal.locator('[aria-label="Card and list titles font family"]');
    await family.scrollIntoViewIfNeeded();
    const styleOf = (selector: string) =>
      win
        .locator(selector)
        .first()
        .evaluate((el) => {
          const style = getComputedStyle(el);
          return {
            face: style.fontFamily.split(',')[0].replace(/["']/g, ''),
            weight: style.fontWeight,
            stroke: style.getPropertyValue('-webkit-text-stroke-width'),
          };
        });
    const sans = { face: 'Figtree Variable', weight: '600', stroke: '0px' };
    expect(await styleOf('.row .title')).toEqual(sans);
    expect(await styleOf('.settings-fonts-preview-title')).toEqual(sans);

    await family.selectOption('serif');
    await modal.locator('button.settings-save').click();
    await expect(win.locator(':root')).toHaveAttribute('data-ui-font-card-title', 'serif');
    expect(await styleOf('.row .title')).toEqual({
      face: 'Cormorant',
      weight: '700',
      stroke: '0.45px',
    });
    expect((await styleOf('.row .kind-glyph')).stroke).toBe('0px');

    // An explicit weight replaces the serif's own, stroke included.
    await modal.locator('[aria-label="Card and list titles weight"]').selectOption('regular');
    await modal.locator('button.settings-save').click();
    await expect(win.locator(':root')).toHaveAttribute('data-ui-weight-card-title', 'regular');
    const regular = { face: 'Cormorant', weight: '400', stroke: '0px' };
    expect(await styleOf('.row .title')).toEqual(regular);
    expect(await styleOf('.settings-fonts-preview-title')).toEqual(regular);
  } finally {
    await booted.cleanup();
  }
});

test('settings modal: the UI-font sizes scale each surface from its own default size', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ extraConfig: {} });
  try {
    const win = booted.window;
    const modal = await openSettings(booted);
    await openGroup(win, 'Interface fonts');
    const size = modal.locator('[aria-label="Card and list titles size"]');
    await size.scrollIntoViewIfNeeded();
    const cardTitle = win.locator('.row .title').first();
    const sizeAfter = async (choice: 'default' | 'sm' | 'lg'): Promise<number> => {
      if ((await size.inputValue()) !== choice) {
        await size.selectOption(choice);
        await modal.locator('button.settings-save').click();
      }
      const root = win.locator(':root');
      if (choice === 'default') await expect(root).not.toHaveAttribute('data-ui-size-card-title');
      else await expect(root).toHaveAttribute('data-ui-size-card-title', choice);
      return cardTitle.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    };
    const standard = await sizeAfter('default');
    expect(await sizeAfter('sm')).toBeLessThan(standard);
    expect(await sizeAfter('lg')).toBeGreaterThan(standard);
    await sizeAfter('default');

    // A scale of 1 must change nothing: a rule that names another base than its
    // element's stylesheet does shows up here.
    const drifted = await win.evaluate(() => {
      const surfaces: Array<[category: string, html: string]> = [
        ['card-title', '<div class="row"><h3 class="title" data-probe></h3></div>'],
        ['card-title', '<h2 class="project-title" data-probe></h2>'],
        ['card-title', '<h3 class="knowledge-card-title" data-probe></h3>'],
        ['heading', '<h2 class="about-app-name" data-probe></h2>'],
        ['heading', '<section class="settings-section"><h2 data-probe></h2></section>'],
        ['code', '<span class="repo-name app-pill" data-probe></span>'],
        ['code', '<span class="repo-dirname" data-probe></span>'],
        ['terminal', '<input class="terminal-tab-rename" data-probe>'],
      ];
      const root = document.documentElement;
      return surfaces.flatMap(([category, html]) => {
        const host = document.createElement('div');
        host.innerHTML = html;
        document.body.append(host);
        const probe = host.querySelector('[data-probe]')!;
        const base = getComputedStyle(probe).fontSize;
        root.style.setProperty(`--ui-size-${category}`, '1');
        root.setAttribute(`data-ui-size-${category}`, 'probe');
        const scaled = getComputedStyle(probe).fontSize;
        root.style.removeProperty(`--ui-size-${category}`);
        root.removeAttribute(`data-ui-size-${category}`);
        host.remove();
        return base === scaled ? [] : [`${html}: ${base} became ${scaled}`];
      });
    });
    expect(drifted).toEqual([]);
  } finally {
    await booted.cleanup();
  }
});
