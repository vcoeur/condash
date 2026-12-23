import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

const PROJECT_ACTIONS = [
  { label: 'Claude review', template: 'claude "review project {shortSlug}"', submit: true },
];

const NEW_PROJECT_ACTIONS = [
  { label: 'Spec starter', template: 'start project for {today}:', submit: false },
];

test('project action menu opens and shows configured items', async () => {
  const booted = await bootApp({
    extraConfig: {
      terminal: {
        projectActions: PROJECT_ACTIONS,
        newProjectActions: NEW_PROJECT_ACTIONS,
      },
    },
  });

  try {
    const card = booted.window.locator('.row', { hasText: 'Sample project' }).first();
    await card.waitFor({ state: 'visible' });
    const trigger = card.locator('.action-dropdown-button');
    await expect(trigger).toBeVisible();
    await trigger.click();

    const menu = booted.window.locator('.action-dropdown-menu');
    await menu.waitFor({ state: 'visible' });
    const items = menu.locator('.action-dropdown-menu-item');
    await expect(items).toHaveCount(2);

    // Verify the custom entry label is present.
    await expect(items.filter({ hasText: 'Claude review' })).toBeVisible();
    // Verify the default row is present.
    await expect(items.filter({ hasText: 'Work on' })).toBeVisible();

    // Close menu by pressing Escape.
    await booted.window.keyboard.press('Escape');
    await expect(menu).not.toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('new project action menu opens and shows configured items', async () => {
  const booted = await bootApp({
    extraConfig: {
      terminal: {
        projectActions: PROJECT_ACTIONS,
        newProjectActions: NEW_PROJECT_ACTIONS,
      },
    },
  });

  try {
    const trigger = booted.window.locator('.projects-toolbar .new-project-button');
    await expect(trigger).toBeVisible();
    await trigger.click();

    const menu = booted.window.locator('.action-dropdown-menu');
    await menu.waitFor({ state: 'visible' });
    const items = menu.locator('.action-dropdown-menu-item');
    await expect(items).toHaveCount(2);

    await expect(items.filter({ hasText: 'Spec starter' })).toBeVisible();
    await expect(items.filter({ hasText: 'New project' })).toBeVisible();

    // Portalled out of the pane and actually painted, not clipped by it.
    const paint = await menu.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const probe = document.elementFromPoint(rect.left + 10, rect.bottom - 8);
      return { escaped: !el.closest('.projects-pane'), hit: el.contains(probe) };
    });
    expect(paint).toEqual({ escaped: true, hit: true });

    await booted.window.keyboard.press('Escape');
    await expect(menu).not.toBeVisible();

    // The default row opens the create modal.
    await trigger.click();
    await items.filter({ hasText: 'New project (modal)' }).click();
    await expect(booted.window.locator('.new-project-modal')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('the create control does not depend on the NOW section', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const readme = join(conceptionDir, 'projects', '2026-04', '2026-04-26-sample', 'README.md');
      const content = await readFile(readme, 'utf8');
      await writeFile(readme, content.replace('**Status**: now', '**Status**: later'), 'utf8');
    },
  });
  try {
    const win = booted.window;
    await expect(win.locator('.group-block[data-status="now"]')).toHaveAttribute(
      'data-empty',
      'true',
    );
    await expect(win.locator('.new-project-button')).toHaveCount(1);
    await expect(win.locator('.projects-toolbar .new-project-button')).toBeEnabled();
    await expect(win.locator('.projects-stack .new-project-button')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});
