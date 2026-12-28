/**
 * Settings → Appearance theme picker: selection, preview, and keyboard; and the
 * theme menu of the top bar.
 *
 * Runs against the standard fixture conception (not a personal tree), so these
 * assertions execute in every suite run — including the tag-time release run.
 * The visual captures in `ui-revamp-shots.spec.ts` are opt-in and skipped by
 * default; the behavioural contract lives here.
 *
 * The picker previews the **staged selection**, not whatever the pointer is
 * over. Four attempts at a hover preview each shipped a new stranded-overlay
 * bug, because pointer position and focus position are independent inputs with
 * no correct precedence — see the note on ThemePicker.
 */

import { test, expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { THEME_PRESETS } from '../src/shared/themes';
import { bootApp, type BootedApp } from './fixtures/electron-app';

async function openSettings(booted: BootedApp): Promise<Locator> {
  await booted.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.send('menu-command', 'open-settings');
  });
  const modal = booted.window.locator('.settings-modal');
  await expect(modal).toBeVisible();
  await modal.locator('.theme-picker').scrollIntoViewIfNeeded();
  return modal;
}

/** The two attributes `use-theme` stamps on `<html>`. */
async function activeTheme(booted: BootedApp): Promise<{ id?: string; kind?: string }> {
  return booted.window.evaluate(() => ({
    id: document.documentElement.dataset.theme,
    kind: document.documentElement.dataset.themeKind,
  }));
}

test('selecting a card previews it across the app without persisting', async () => {
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  const readTheme = async (): Promise<unknown> =>
    JSON.parse(await readFile(globalPath, 'utf8')).theme;
  try {
    const modal = await openSettings(booted);
    expect(await activeTheme(booted)).toEqual({ id: 'light', kind: 'light' });

    await modal.locator('.theme-card[data-theme-id="dark"]').click();
    expect(await activeTheme(booted)).toEqual({ id: 'dark', kind: 'dark' });

    // Negative assertion, so it needs a settling window to have any force: a
    // regression that persisted the selection would do so across the IPC
    // boundary and behind the main-process settings queue, landing a few ms
    // later. An immediate read would miss it and report success while the app
    // was in fact writing every click to disk, defeating the whole
    // cancel-restores-the-committed-theme contract.
    //
    // A settle, not `expect.poll` — poll returns on its first passing sample,
    // and the file already reads 'light', so it would exit instantly and wait
    // for nothing.
    await booted.window.waitForTimeout(750);
    expect(await readTheme()).toBe('light');
  } finally {
    await booted.cleanup();
  }
});

test('the preview follows every selection, including after the first one', async () => {
  // Regression guard: with the preview driven by (focus ?? hover), the first
  // click pinned focus on that card and every later hover was outranked, so
  // the picker stopped previewing entirely after one selection.
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  try {
    const modal = await openSettings(booted);
    await modal.locator('.theme-card[data-theme-id="dark"]').click();
    expect((await activeTheme(booted)).id).toBe('dark');

    await modal.locator('.theme-card[data-theme-id="light"]').click();
    expect((await activeTheme(booted)).id).toBe('light');

    await modal.locator('.theme-card[data-theme-id="dark"]').click();
    expect((await activeTheme(booted)).id).toBe('dark');
  } finally {
    await booted.cleanup();
  }
});

test('re-selecting the active card does not make the modal dirty', async () => {
  // Regression guard: `<input type="radio">` never fired onChange for the
  // already-checked option, but a `<button>`'s onClick always fires. Without an
  // equality guard, clicking the active card — to confirm it, or arrowing away
  // and back — staged a draft and made Escape raise the "Discard and close"
  // gate for a change that does not exist.
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  try {
    const modal = await openSettings(booted);
    await modal.locator('.theme-card[data-theme-id="light"]').click();
    // Save stays disabled — nothing was staged.
    await expect(modal.locator('button.settings-save')).toBeDisabled();

    // And Escape closes straight out rather than gating on unsaved edits.
    await booted.window.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(booted.window.locator('.settings-confirm')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('the pointer alone never changes the theme', async () => {
  // The whole class of stranded-overlay bugs came from the pointer owning the
  // preview. Hovering must now be inert.
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  try {
    const modal = await openSettings(booted);
    await modal.locator('.theme-card[data-theme-id="dark"]').hover();
    expect((await activeTheme(booted)).id).toBe('light');
    // Including the gutter between cards, which fires no card-level event.
    await modal.locator('.theme-picker').hover({ position: { x: 2, y: 2 } });
    expect((await activeTheme(booted)).id).toBe('light');
  } finally {
    await booted.cleanup();
  }
});

test('closing without saving restores the committed theme', async () => {
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  try {
    const modal = await openSettings(booted);
    await modal.locator('.theme-card[data-theme-id="dark"]').click();
    expect((await activeTheme(booted)).id).toBe('dark');

    // Esc with a staged edit raises the unsaved-edits gate; discard through it.
    await booted.window.keyboard.press('Escape');
    const gate = booted.window.locator('.settings-confirm');
    await expect(gate).toBeVisible();
    await gate.locator('button', { hasText: 'Discard and close' }).click();
    await expect(modal).toBeHidden();
    expect(await activeTheme(booted)).toEqual({ id: 'light', kind: 'light' });
  } finally {
    await booted.cleanup();
  }
});

test('a selection persists on Save and stays in force after the modal closes', async () => {
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  try {
    const modal = await openSettings(booted);
    await modal.locator('.theme-card[data-theme-id="dark"]').click();
    await modal.locator('button.settings-save').click();
    await expect
      .poll(async () => JSON.parse(await readFile(globalPath, 'utf8')).theme)
      .toBe('dark');

    await booted.window.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    // The overlay dropped on unmount; the committed theme underneath is the one
    // just saved, so nothing visibly changes.
    expect(await activeTheme(booted)).toEqual({ id: 'dark', kind: 'dark' });
  } finally {
    await booted.cleanup();
  }
});

test('arrow keys move the selection, the preview, and the tab stop together', async () => {
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  try {
    const modal = await openSettings(booted);
    await modal.locator('.theme-card[data-theme-id="light"]').focus();

    // The arrows go through every card, across the Light and Dark groups.
    const next = [...THEME_PRESETS.slice(1), { id: 'system', kind: undefined }, THEME_PRESETS[0]];
    for (const { id, kind } of next) {
      await booted.window.keyboard.press('ArrowRight');
      const card = modal.locator(`.theme-card[data-theme-id="${id}"]`);
      await expect(card).toBeFocused();
      await expect(card).toHaveAttribute('aria-checked', 'true');
      await expect(card).toHaveAttribute('tabindex', '0');
      await expect(modal.locator('.theme-card[tabindex="0"]')).toHaveCount(1);
      if (kind) expect(await activeTheme(booted)).toEqual({ id, kind });
    }
  } finally {
    await booted.cleanup();
  }
});

test('the theme menu: groups, keyboard, and a choice saved at once', async () => {
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  const globalPath = join(booted.userDataDir, 'condash', 'settings.json');
  const page = booted.window;
  const savedTheme = async (): Promise<unknown> =>
    JSON.parse(await readFile(globalPath, 'utf8')).theme;
  try {
    const button = page.getByRole('button', { name: 'Theme', exact: true });
    const menu = page.getByRole('menu', { name: 'Theme' });
    const entries = menu.getByRole('menuitemradio');
    await expect(button).toHaveAttribute('title', 'Theme: Paper');

    await button.focus();
    await page.keyboard.press('Enter');
    await expect(entries.first()).toBeFocused();
    await expect(entries.locator('.action-dropdown-menu-label')).toHaveText([
      'System',
      ...THEME_PRESETS.map((preset) => preset.label),
    ]);
    for (const [name, kind] of [
      ['Light', 'light'],
      ['Dark', 'dark'],
    ]) {
      await expect(menu.getByRole('group', { name }).getByRole('menuitemradio')).toHaveCount(
        THEME_PRESETS.filter((preset) => preset.kind === kind).length,
      );
    }
    await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveText(/Paper/);

    // Moving through the entries changes nothing.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(entries.nth(2)).toBeFocused();
    expect((await activeTheme(booted)).id).toBe('light');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await savedTheme()).toBe('light');

    await page.keyboard.press('Enter');
    await expect(entries.first()).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await activeTheme(booted)).toEqual({ id: 'catppuccin-mocha', kind: 'dark' });
    await expect.poll(savedTheme).toBe('catppuccin-mocha');

    await button.click();
    await menu.getByRole('menuitemradio', { name: 'System' }).click();
    await expect.poll(savedTheme).toBe('system');
    await expect(button).toHaveAttribute('title', 'Theme: System');
  } finally {
    await booted.cleanup();
  }
});

test('the picker groups its cards by light and dark', async () => {
  const booted = await bootApp({ globalConfig: { theme: 'light' } });
  try {
    const modal = await openSettings(booted);
    for (const [name, kind] of [
      ['Light', 'light'],
      ['Dark', 'dark'],
    ]) {
      const cards = modal.getByRole('group', { name, exact: true }).getByRole('radio');
      const ids = await cards.evaluateAll((all) => all.map((card) => card.dataset.themeId));
      expect(ids).toEqual(
        THEME_PRESETS.filter((preset) => preset.kind === kind).map((preset) => preset.id),
      );
    }
  } finally {
    await booted.cleanup();
  }
});

test('an unrecognised stored theme still leaves the picker keyboard-reachable', async () => {
  // A hand-edited or newer-build theme id matches no card; without a fallback
  // every card would render tabindex="-1" and the picker would be unreachable
  // by keyboard — exactly the state you need to get to in order to fix it.
  const booted = await bootApp({ globalConfig: { theme: 'solarized' } });
  try {
    const modal = await openSettings(booted);
    const tabStops = modal.locator('.theme-card[tabindex="0"]');
    await expect(tabStops).toHaveCount(1);
    await expect(tabStops).toHaveAttribute('data-theme-id', 'system');
  } finally {
    await booted.cleanup();
  }
});
