import { test, expect } from '@playwright/test';
import { bootApp } from './fixtures/electron-app';

test('app launches and renders the seeded project', async () => {
  const booted = await bootApp();
  try {
    // Workspace landmarks: the top bar starts with the Projects toggle, and the
    // activity rail carries the working panes.
    await expect(
      booted.window.locator('.status-bar').getByRole('button', { name: 'Projects', exact: true }),
    ).toHaveAttribute('title', 'Projects');
    await expect(booted.window.locator('.rail-item[title^="Code"]')).toBeVisible();
    await expect(booted.window.locator('.row .title-text').first()).toHaveText('Sample project');
  } finally {
    await booted.cleanup();
  }
});
