import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootApp, sendMenu } from './fixtures/electron-app';

type Box = { x: number; y: number; width: number; height: number };

async function seedNavigationFixture(conceptionDir: string): Promise<void> {
  await writeFile(
    join(conceptionDir, 'projects', '2026-04', '2026-04-26-sample', 'README.md'),
    '# Sample project\n\n**Status**: now\n**Kind**: project\n\n## Goal\n\nGoal.\n\n## Deliverables\n\n- [[fixture-knowledge|Fixture deliverable]]\n',
  );
  await writeFile(
    join(conceptionDir, 'knowledge', 'fixture-knowledge.md'),
    '# Fixture knowledge\n',
  );
  await mkdir(join(conceptionDir, 'resources'), { recursive: true });
  await writeFile(join(conceptionDir, 'resources', 'fixture-resource.md'), '# Fixture resource\n');
  await mkdir(join(conceptionDir, '.agents', 'skills', 'fixture-skill'), { recursive: true });
  await writeFile(
    join(conceptionDir, '.agents', 'skills', 'fixture-skill', 'SKILL.md'),
    '# Fixture skill\n',
  );
}

const PANE_LABELS = ['Code', 'Knowledge', 'Resources', 'Skills'];
const WINDOW_LABELS = ['Automations', 'Logs', 'Diagnostics', 'Settings'];
const TOGGLE_LABELS = ['Projects', ...PANE_LABELS, 'Terminal'];

/** A navigation button, looked up only in the place it belongs. */
function navButton(window: Page, label: string): Locator {
  const place =
    label === 'Projects' ? '.status-bar' : label === 'Terminal' ? '.terminal-header' : '.rail';
  const name = label === 'Code' ? 'Code (Ctrl+Shift+C)' : label;
  return window.locator(place).getByRole('button', { name, exact: true });
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element has no box');
  return box;
}

/** The element painted at the button's centre is the button or its icon. */
async function expectHittable(button: Locator): Promise<void> {
  expect(
    await button.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return el === hit || el.contains(hit);
    }),
  ).toBe(true);
}

/** Drag the terminal's top edge so the pane asks for `height` pixels. */
async function dragTerminalTo(window: Page, height: number): Promise<void> {
  const pane = await boxOf(window.locator('.terminal-pane'));
  const startY = pane.y + 3;
  await window.mouse.move(400, startY);
  await window.mouse.down();
  await window.mouse.move(400, startY + pane.height - height);
  await window.mouse.up();
}

test('the three button groups toggle independently and preserve hidden layouts on reload', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({ prepare: seedNavigationFixture });
  try {
    let { window, app } = booted;
    await expect(window.locator('.rail-divider')).toHaveCount(1);
    expect(
      await window
        .locator('.rail')
        .evaluate((rail) =>
          Array.from(rail.children).map((child) =>
            child.classList.contains('rail-divider')
              ? 'separator'
              : child.getAttribute('title')?.split(' (')[0],
          ),
        ),
    ).toEqual([...PANE_LABELS, 'separator', ...WINDOW_LABELS]);
    await navButton(window, 'Projects').click();
    await expect(navButton(window, 'Projects')).toHaveAttribute('aria-pressed', 'false');
    for (const label of ['Code', 'Knowledge', 'Resources', 'Skills']) {
      await sendMenu(app, `show-${label.toLowerCase()}` as 'show-code');
      await expect(navButton(window, label)).toHaveAttribute('aria-pressed', 'true');
      await sendMenu(app, `show-${label.toLowerCase()}` as 'show-code');
      await expect(navButton(window, label)).toHaveAttribute('aria-pressed', 'true');
      await expect(navButton(window, 'Projects')).toHaveAttribute('aria-pressed', 'false');
      const band = await window.locator('.top-band').boundingBox();
      const workingPane = await window.locator('.pane-working').boundingBox();
      expect(workingPane?.width).toBe(band?.width);
      await navButton(window, label).click();
      await expect(navButton(window, label)).toHaveAttribute('aria-pressed', 'false');
      await expect(window.locator('.top-band')).toBeHidden();
      await navButton(window, label).click();
      await expect(navButton(window, label)).toHaveAttribute('aria-pressed', 'true');
    }
    await navButton(window, 'Skills').click();
    await expect(window.locator('.top-band')).toBeHidden();
    await expect(window.locator('.terminal-pane')).not.toHaveClass(/closed/);
    ({ window, app } = await booted.restart());
    await expect(navButton(window, 'Projects')).toHaveAttribute('aria-pressed', 'false');
    await expect(window.locator('.top-band')).toBeHidden();
    await navButton(window, 'Terminal').click();
    await expect(window.locator('.terminal-pane')).toHaveClass(/closed/);
    ({ window, app } = await booted.restart());
    await expect(window.locator('.top-band')).toBeHidden();
    await expect(window.locator('.terminal-pane')).toHaveClass(/closed/);
    await navButton(window, 'Projects').click();
    await expect(window.locator('.pane-projects')).toBeVisible();
    await expect(window.locator('.top-band-splitter')).toBeHidden();
    const projectsBand = await window.locator('.top-band').boundingBox();
    const projectsPane = await window.locator('.pane-projects').boundingBox();
    expect(projectsPane?.width).toBe(projectsBand?.width);
    await navButton(window, 'Knowledge').click();
    await expect(window.locator('.top-band-splitter')).toBeVisible();
    await navButton(window, 'Resources').click();
    await expect(navButton(window, 'Knowledge')).toHaveAttribute('aria-pressed', 'false');
    await expect(navButton(window, 'Projects')).toHaveAttribute('aria-pressed', 'true');
    await navButton(window, 'Terminal').click();
    await sendMenu(app, 'search');
    await window.locator('.search-modal-input').fill('Fixture resource');
    await window.locator('.search-row').filter({ hasText: 'Fixture resource' }).first().click();
    await expect(window.locator('.modal.note-modal')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(navButton(window, 'Resources')).toHaveAttribute('aria-pressed', 'true');
    await window.mouse.move(1200, 20);
    await window.screenshot({ path: 'test-results/button-groups-and-toggles.png' });
  } finally {
    await booted.cleanup();
  }
});

test('one click swaps any working pane, and windows open over the unchanged layout', async () => {
  // Four Electron boots (initial + three restarts) plus the in-page waits
  // overrun the 30 s default; repo convention for boot-heavy specs is 90 s.
  test.setTimeout(90_000);
  const booted = await bootApp({
    prepare: seedNavigationFixture,
    extraConfig: { repositories: ['fixture-repo'] },
  });
  try {
    const { app, window } = booted;

    // Each button exists once in the whole window, in its own place.
    const items = window.locator('.rail-item');
    await expect(items).toHaveCount(8);
    for (const label of [...TOGGLE_LABELS, ...WINDOW_LABELS]) {
      await expect(navButton(window, label)).toBeVisible({ timeout: 10_000 });
      const name = label === 'Code' ? 'Code (Ctrl+Shift+C)' : label;
      await expect(window.getByRole('button', { name, exact: true })).toHaveCount(1);
      await expect(navButton(window, label)).toHaveAttribute('title', name);
    }
    for (const label of WINDOW_LABELS) {
      await expect(navButton(window, label)).not.toHaveAttribute('aria-pressed');
    }
    const viewLabels = await app.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu()?.items.find((item) => item.label === 'View');
      return view?.submenu?.items.flatMap((item) => [
        item.label,
        ...(item.submenu?.items.map((child) => child.label) ?? []),
      ]);
    });
    expect(viewLabels).not.toEqual(expect.arrayContaining(['Show Automations']));
    expect(viewLabels).not.toEqual(expect.arrayContaining(['Show Logs']));
    expect(viewLabels).not.toEqual(expect.arrayContaining(['Terminal diagnostics']));

    // The default layout shows Code and Projects.
    await expect(navButton(window, 'Projects')).toHaveAttribute('aria-pressed', 'true');
    await expect(navButton(window, 'Code')).toHaveAttribute('aria-pressed', 'true');
    await expect(window.locator('.repos-pane')).toBeVisible();
    await expect(window.locator('.projects-pane')).toBeVisible();

    // Direct one-click switch Code → Knowledge and back: no close-first
    // step, replacing the previously visible working pane.
    await navButton(window, 'Knowledge').click();
    await expect(window.getByText('Fixture knowledge')).toBeVisible();
    await expect(window.locator('.repos-pane')).toHaveCount(0);
    await expect(navButton(window, 'Knowledge')).toHaveAttribute('aria-pressed', 'true');
    await expect(navButton(window, 'Code')).toHaveAttribute('aria-pressed', 'false');
    await navButton(window, 'Code').click();
    await expect(window.locator('.repos-pane')).toBeVisible();
    await expect(window.getByText('Fixture knowledge')).toHaveCount(0);

    // Automations and Logs open overlays without replacing the working pane.
    await navButton(window, 'Resources').click();
    await expect(window.getByText('Fixture resource')).toBeVisible();
    await navButton(window, 'Skills').click();
    await expect(window.getByText('fixture-skill')).toBeVisible();
    await window.getByRole('button', { name: 'Automations', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Automations' })).toBeVisible();
    await window.locator('.surface-back').click();
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.logs-pane')).toBeVisible();
    // Closing the utility overlay leaves the right bar available to select Code.
    await window.locator('.surface-back').click();
    await navButton(window, 'Code').click();
    await expect(window.locator('.repos-pane')).toBeVisible();

    // View → Working pane shows/selects rather than toggling active panes.
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.logs-pane')).toBeVisible();
    await window.keyboard.press('Escape');
    await window.getByRole('button', { name: 'Automations', exact: true }).click();
    await expect(window.getByRole('heading', { name: 'Automations' })).toBeVisible();
    await window.keyboard.press('Escape');
    await sendMenu(app, 'show-knowledge');
    await expect(window.getByText('Fixture knowledge')).toBeVisible();

    // Working-pane selection persists; utility overlays do not reopen on restart.
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.logs-pane')).toBeVisible();
    const restartedOnLogs = await booted.restart();
    await expect(restartedOnLogs.window.locator('.logs-pane')).toHaveCount(0);
    await expect(restartedOnLogs.window.getByText('Fixture knowledge')).toBeVisible();
    await restartedOnLogs.window.getByRole('button', { name: 'Automations', exact: true }).click();
    await expect(
      restartedOnLogs.window.getByRole('heading', { name: 'Automations' }),
    ).toBeVisible();
    const restartedOnAutomations = await booted.restart();
    await expect(restartedOnAutomations.window.locator('.surface-overlay')).toHaveCount(0);
    await expect(restartedOnAutomations.window.locator('.logs-pane')).toHaveCount(0);

    // Terminal is a bottom-band toggle, not another right-pane surface.
    const terminalButton = navButton(restartedOnAutomations.window, 'Terminal');
    const terminalPane = restartedOnAutomations.window.locator('.terminal-pane');
    await terminalButton.click();
    await expect(terminalPane).toHaveClass(/closed/);
    await expect(terminalButton).toHaveAttribute('aria-pressed', 'false');
    await expect(restartedOnAutomations.window.getByText('Fixture knowledge')).toBeVisible();
    await terminalButton.click();
    await expect(terminalPane).not.toHaveClass(/closed/);
    await expect(terminalButton).toHaveAttribute('aria-pressed', 'true');
    // Invoke the native View item itself, not merely the same IPC command.
    await restartedOnAutomations.app.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu()?.items.find((item) => item.label === 'View');
      const toggle = view?.submenu?.items.find((item) => item.label === 'Show Terminal');
      if (!toggle?.click) throw new Error('View → Show Terminal is missing');
      toggle.click(toggle, undefined, undefined);
    });
    await expect(terminalPane).toHaveClass(/closed/);
    await expect(terminalButton).toHaveAttribute('aria-pressed', 'false');
    await restartedOnAutomations.app.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu()?.items.find((item) => item.label === 'View');
      const toggle = view?.submenu?.items.find((item) => item.label === 'Show Terminal');
      if (!toggle?.click) throw new Error('View → Show Terminal is missing');
      toggle.click(toggle, undefined, undefined);
    });
    await expect(terminalPane).not.toHaveClass(/closed/);

    // Diagnostics is a session-only full-window overlay, not a terminal body.
    await restartedOnAutomations.window
      .getByRole('button', { name: 'Diagnostics', exact: true })
      .click();
    await expect(restartedOnAutomations.window.getByText('Terminal diagnostics')).toBeVisible();
    await expect(restartedOnAutomations.window.locator('.surface-overlay')).toHaveAttribute(
      'aria-label',
      'Diagnostics',
    );
    await expect(restartedOnAutomations.window.locator('.terminal-pane .perf-pane')).toHaveCount(0);
    const afterDiagnostics = await booted.restart();
    await expect(afterDiagnostics.window.locator('.terminal-pane.diagnostics-active')).toHaveCount(
      0,
    );

    // Item deliverables still render in the project preview, and a
    // deliverable wikilink resolves lazily against the Knowledge tree even
    // though it was never loaded at boot.
    await sendMenu(afterDiagnostics.app, 'show-code');
    // Sections persist their collapsed state in localStorage across the
    // restarts above; start from all-open so the seeded `now` card is there.
    await afterDiagnostics.window.evaluate(() => {
      window.localStorage.setItem('condash:projects:section-collapse', JSON.stringify({}));
    });
    await afterDiagnostics.window.reload();
    await afterDiagnostics.window.waitForLoadState('domcontentloaded');
    // The Projects pane renders as soon as the list IPC resolves; poll for
    // the card rather than racing a fixed wait.
    await expect(afterDiagnostics.window.locator('article.row .title-text')).toHaveText(
      ['Sample project'],
      { timeout: 20_000 },
    );
    const sampleCard = afterDiagnostics.window.locator('.row .title-text').first();
    await expect(sampleCard).toBeVisible({ timeout: 15_000 });
    await sampleCard.click();
    await expect(afterDiagnostics.window.locator('.modal.project-preview')).toBeVisible();
    await expect(
      afterDiagnostics.window.locator('.modal.project-preview .deliverable-row'),
    ).toHaveCount(1);
    await afterDiagnostics.window
      .locator('.modal.project-preview .deliverable-row .deliverable-button')
      .first()
      .click();
    await expect(afterDiagnostics.window.getByText('Fixture knowledge')).toBeVisible();

    await mkdir('tests/screenshots-out/navigation', { recursive: true });
    await afterDiagnostics.window.screenshot({
      path: 'tests/screenshots-out/navigation/button-full-map.png',
    });
  } finally {
    await booted.cleanup();
  }
});

test('Logs replaces the previous conception’s sessions while selected', async () => {
  test.setTimeout(90_000);
  const secondConception = await mkdtemp(join(tmpdir(), 'condash-test-second-conception-'));
  const booted = await bootApp({
    globalConfig: { terminal: { logging: { retentionDays: 0 } } },
    prepare: async (firstConception) => {
      await mkdir(join(firstConception, '.condash', 'logs', '2026', '09', '29'), {
        recursive: true,
      });
      await writeFile(
        join(firstConception, '.condash', 'logs', '2026', '09', '29', '120000-t-first.txt'),
        'first conception\n',
      );
      await mkdir(join(secondConception, '.condash', 'logs', '2026', '09', '28'), {
        recursive: true,
      });
      await writeFile(join(secondConception, '.condash', 'settings.json'), '{}\n');
      await writeFile(
        join(secondConception, '.condash', 'logs', '2026', '09', '28', '120000-t-second.txt'),
        'second conception\n',
      );
      await mkdir(join(secondConception, 'projects', '2026-09', '2026-09-28-second'), {
        recursive: true,
      });
      await writeFile(
        join(secondConception, 'projects', '2026-09', '2026-09-28-second', 'README.md'),
        '# Second project\n\n**Status**: now\n**Kind**: project\n\n## Goal\n\nSecond tree.\n',
      );
    },
  });
  try {
    const { app, window } = booted;
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.logs-pane')).toBeVisible();
    await expect(window.locator('.logs-pane')).toContainText('Sep 29');
    await sendMenu(app, 'search');
    await expect(window.locator('.modal.search-modal')).toBeVisible();
    await window.locator('.search-modal-input').fill('first conception');
    await window.locator('.search-filter-btn').filter({ hasText: 'Logs' }).click();
    await expect(window.locator('.search-row').filter({ hasText: '2026-09-29' })).toBeVisible();
    await window.locator('.search-row').filter({ hasText: '2026-09-29' }).click();
    await expect(window.locator('.modal.logs-modal')).toBeVisible();
    await window.locator('.modal.logs-modal [aria-label="Close"]').click();
    await expect(window.locator('.modal.logs-modal')).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }, path) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu-open-recent', path);
    }, secondConception);
    await expect(window.locator('.status-bar-path')).toHaveText(secondConception);
    await expect(window.locator('.surface-overlay')).toHaveCount(0);
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.logs-pane')).toContainText('Sep 28');
    await expect(window.locator('.logs-pane')).not.toContainText('Sep 29');
    await expect(window.locator('.modal.logs-modal')).toHaveCount(0);
    await window.keyboard.press('Escape');
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.modal.logs-modal')).toHaveCount(0);
  } finally {
    await booted.cleanup();
    await rm(secondConception, { recursive: true, force: true });
  }
});

test('each button sits next to what it opens and stays put when clicked', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({ prepare: seedNavigationFixture });
  const { window } = booted;
  try {
    for (const size of [
      { width: 1600, height: 1250 },
      { width: 1000, height: 700 },
    ]) {
      await window.setViewportSize(size);
      const rail = await boxOf(window.locator('.rail'));
      const terminalStrip = await boxOf(window.locator('.terminal-header'));

      expect(rail.width).toBe(48);
      expect(rail.x + rail.width).toBe(size.width);
      expect(rail.y + rail.height).toBeLessThanOrEqual(terminalStrip.y);
      expect((await boxOf(window.locator('.terminal-pane'))).width).toBe(size.width);
      expect(
        await window
          .locator('.status-bar')
          .evaluate((bar) => bar.firstElementChild?.getAttribute('aria-label')),
      ).toBe('Projects');
      expect(
        await window
          .locator('.terminal-header')
          .evaluate((header) => header.firstElementChild?.getAttribute('aria-label')),
      ).toBe('Terminal');

      // The panes start at the window edge plus the 8 px padding, and lose no
      // more than the bar's 48 px: what the left rail took.
      const band = await boxOf(window.locator('.top-band'));
      expect(band.x).toBe(8);
      expect(band.width).toBe(size.width - 48 - 16);

      const tops: number[] = [];
      for (const label of [...PANE_LABELS, ...WINDOW_LABELS]) {
        tops.push((await boxOf(navButton(window, label))).y);
      }
      expect(tops).toEqual([...tops].sort((left, right) => left - right));
      const divider = await boxOf(window.locator('.rail-divider'));
      expect(divider.y).toBeGreaterThan(tops[3]);
      expect(divider.y).toBeLessThan(tops[4]);
    }

    for (const label of TOGGLE_LABELS) {
      const button = navButton(window, label);
      const before = await boxOf(button);
      const pressed = await button.getAttribute('aria-pressed');
      await button.click();
      await expect(button).not.toHaveAttribute('aria-pressed', pressed!);
      const after = await boxOf(button);
      expect(after.x).toBe(before.x);
      // The terminal strip itself moves when its body opens or closes.
      if (label !== 'Terminal') expect(after.y).toBe(before.y);
      await button.click();
    }

    // Everything hidden: the bar keeps the right edge.
    for (const label of TOGGLE_LABELS) {
      const button = navButton(window, label);
      if ((await button.getAttribute('aria-pressed')) === 'true') await button.click();
    }
    await expect(window.locator('.top-band')).toBeHidden();
    const rail = await boxOf(window.locator('.rail'));
    expect(rail.x + rail.width).toBe(1000);
    for (const label of TOGGLE_LABELS) await expect(navButton(window, label)).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('the three groups share one switched-on look', async () => {
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  const { window } = booted;
  try {
    const look = (label: string): Promise<string[]> =>
      navButton(window, label).evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.backgroundColor, style.color];
      });
    await window.mouse.move(400, 300);
    const code = await look('Code');
    expect(await look('Projects')).toEqual(code);
    expect(await look('Terminal')).toEqual(code);
    expect(await look('Knowledge')).not.toEqual(code);
  } finally {
    await booted.cleanup();
  }
});

test('windows opened from the right bar give focus back to their button', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp();
  const { window } = booted;
  try {
    for (const label of ['Automations', 'Logs', 'Diagnostics']) {
      const button = navButton(window, label);
      for (const open of [() => button.click(), () => button.press('Enter')]) {
        await open();
        await expect(window.locator('.surface-overlay')).toHaveAttribute('aria-label', label);
        await window.keyboard.press('Escape');
        await expect(window.locator('.surface-overlay')).toHaveCount(0);
        await expect(button).toBeFocused();
      }
    }
  } finally {
    await booted.cleanup();
  }
});

test('Settings gives focus back however it was opened and closed', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp();
  const { app, window } = booted;
  try {
    const settings = window.locator('.settings-modal');
    const button = navButton(window, 'Settings');
    const goBack = (): Promise<void> => settings.locator('.settings-back').click();
    const pressEscape = (): Promise<void> => window.keyboard.press('Escape');

    for (const close of [goBack, pressEscape]) {
      await button.click();
      await expect(settings).toBeVisible();
      await close();
      await expect(settings).toHaveCount(0);
      await expect(button).toBeFocused();
    }

    // Replacing another window: back to the button that opened the first one.
    for (const label of ['Automations', 'Logs', 'Diagnostics']) {
      await navButton(window, label).click();
      await expect(window.locator('.surface-overlay')).toHaveAttribute('aria-label', label);
      await sendMenu(app, 'open-settings');
      await expect(settings).toBeVisible();
      await expect(window.locator('.surface-overlay')).toHaveCount(0);
      await pressEscape();
      await expect(settings).toHaveCount(0);
      await expect(navButton(window, label)).toBeFocused();
    }

    // From the menu with nothing focused: Settings' own button, never <body>.
    await window.evaluate(() => (document.activeElement as HTMLElement).blur());
    await sendMenu(app, 'open-settings');
    await expect(settings).toBeVisible();
    await goBack();
    await expect(settings).toHaveCount(0);
    await expect(button).toBeFocused();

    // From a link inside the app.
    const addRepository = window.locator('.empty-cta');
    await addRepository.click();
    await expect(settings).toBeVisible();
    await pressEscape();
    await expect(settings).toHaveCount(0);
    await expect(addRepository).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('focus rings are drawn whole in the right bar and on the Projects button', async () => {
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  const { window } = booted;
  try {
    const expectWholeRing = async (label: string): Promise<void> => {
      const clipped = await navButton(window, label).evaluate((el) => {
        const style = getComputedStyle(el);
        const bar = el.closest('.rail, .status-bar')!;
        const barRect = bar.getBoundingClientRect();
        const clipLeft = barRect.left + bar.clientLeft;
        const clipTop = barRect.top + bar.clientTop;
        const reach = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
        const rect = el.getBoundingClientRect();
        return {
          style: style.outlineStyle,
          left: rect.left - reach < clipLeft,
          right: rect.right + reach > clipLeft + bar.clientWidth,
          top: rect.top - reach < clipTop,
          bottom: rect.bottom + reach > clipTop + bar.clientHeight,
        };
      });
      expect(clipped, label).toEqual({
        style: 'solid',
        left: false,
        right: false,
        top: false,
        bottom: false,
      });
    };
    for (const height of [1250, 700]) {
      await window.setViewportSize({ width: 1000, height });
      if (height === 700) await dragTerminalTo(window, 420);
      const scrolls = await window
        .locator('.rail')
        .evaluate((rail) => rail.scrollHeight > rail.clientHeight);
      expect(scrolls).toBe(height === 700);
      // Tab first, so the browser treats the focus as coming from the keyboard.
      await window.keyboard.press('Tab');
      for (const label of ['Projects', ...PANE_LABELS, ...WINDOW_LABELS]) {
        await navButton(window, label).focus();
        await expectWholeRing(label);
      }
    }
  } finally {
    await booted.cleanup();
  }
});

test('the terminal height follows a shrinking window and comes back when it grows', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  const { app, window } = booted;
  try {
    await window.setViewportSize({ width: 1600, height: 1250 });
    const { id } = await window.evaluate(
      (cwd) => window.condash.termSpawn({ side: 'my', cwd, command: 'sleep 120' }),
      booted.conceptionDir,
    );
    await expect(window.locator('.terminal-pane .xterm')).toBeVisible();

    const paneHeight = async (): Promise<number> =>
      (await boxOf(window.locator('.terminal-pane'))).height;
    const modalOffset = (): Promise<string> =>
      window.evaluate(() =>
        document.documentElement.style.getPropertyValue('--terminal-pane-height'),
      );
    const savedHeight = (): Promise<number> =>
      window.evaluate(
        () => JSON.parse(localStorage.getItem('condash:term:layout:v1') ?? '{}').paneHeight,
      );
    const expectBarReachable = async (): Promise<void> => {
      for (const label of [...PANE_LABELS, ...WINDOW_LABELS]) {
        await navButton(window, label).scrollIntoViewIfNeeded();
        await expectHittable(navButton(window, label));
      }
    };

    await dragTerminalTo(window, 1200);
    await expect.poll(savedHeight).toBe(1062);
    expect(await paneHeight()).toBe(1062);

    // Count what reaches the pty from here on.
    await app.evaluate(({ ipcMain }, sid) => {
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
        }
      )._invokeHandlers;
      const original = handlers.get('termResize')!;
      const sizes: number[] = [];
      (globalThis as unknown as { __ptyRows: number[] }).__ptyRows = sizes;
      ipcMain.removeHandler('termResize');
      ipcMain.handle('termResize', (event, ...args) => {
        if (args[0] === sid) sizes.push(args[2] as number);
        return original(event, ...args);
      });
    }, id);
    const ptyRows = (): Promise<number[]> =>
      app.evaluate(() => (globalThis as unknown as { __ptyRows: number[] }).__ptyRows);

    await window.setViewportSize({ width: 1600, height: 800 });
    await expect.poll(paneHeight).toBe(680);
    await expect.poll(modalOffset).toBe('680px');
    await expectBarReachable();
    await expect.poll(async () => (await ptyRows()).length).toBeGreaterThan(0);
    // The grid follows its host (fits may overrun by the host's 4 px padding),
    // and a settled window sends nothing more.
    const overflow = await window
      .locator('.terminal-pane .xterm-screen')
      .evaluate(
        (screen) =>
          screen.getBoundingClientRect().bottom -
          document.querySelector('.terminal-pane')!.getBoundingClientRect().bottom,
      );
    expect(overflow).toBeLessThanOrEqual(4);
    await window.waitForTimeout(500);
    expect((await ptyRows()).length).toBeLessThanOrEqual(2);
    expect(await savedHeight()).toBe(1062);

    // Pressing the resize handle without moving it is not a new choice.
    await dragTerminalTo(window, 680);
    await window.waitForTimeout(400);
    expect(await savedHeight()).toBe(1062);

    await window.setViewportSize({ width: 1600, height: 1250 });
    await expect.poll(paneHeight).toBe(1062);
    await expect.poll(modalOffset).toBe('1062px');

    // Starting in a small window with the large height saved.
    await window.setViewportSize({ width: 1280, height: 800 });
    await window.reload();
    await expect.poll(paneHeight).toBe(680);
    await expect.poll(modalOffset).toBe('680px');
    await expectBarReachable();
    expect(await savedHeight()).toBe(1062);
    await window.setViewportSize({ width: 1280, height: 1250 });
    await expect.poll(paneHeight).toBe(1062);
  } finally {
    await booted.cleanup();
  }
});

test('the Terminal button stays reachable with many tabs, a split, a closed pane and the Dashboard', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  const { window } = booted;
  try {
    await window.setViewportSize({ width: 1000, height: 700 });
    const button = navButton(window, 'Terminal');
    const pane = window.locator('.terminal-pane');
    const home = await boxOf(button);

    const ids = await window.evaluate(async (cwd) => {
      const sessions = [];
      for (let i = 0; i < 14; i++) {
        sessions.push(await window.condash.termSpawn({ side: 'my', cwd, command: 'sleep 120' }));
      }
      return sessions.map((session) => session.id);
    }, booted.conceptionDir);
    await expect(window.locator('.terminal-tab[data-sid]')).toHaveCount(14);
    expect((await boxOf(window.locator('.terminal-tabs'))).height).toBeGreaterThan(40);
    expect((await boxOf(button)).x).toBe(home.x);
    await expectHittable(button);
    await button.click();
    await expect(pane).toHaveClass(/closed/);
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expectHittable(button);
    await button.click();
    await expect(pane).not.toHaveClass(/closed/);

    // The Dashboard body: the button closes the area, then brings that body back.
    const dashboard = window.locator('.terminal-tab-dashboard');
    await dashboard.click();
    await expect(pane).toHaveClass(/dashboard-active/);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    await expect(pane).toHaveClass(/closed/);
    await expect(dashboard).toHaveAttribute('aria-pressed', 'false');
    await button.click();
    await expect(pane).toHaveClass(/dashboard-active/);
    await dashboard.click();
    await expect(pane).toHaveClass(/closed/);
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await button.click();

    // Split: one button, in the left column.
    await window.evaluate((id) => {
      const key = 'condash:term:meta:v1';
      const meta = JSON.parse(localStorage.getItem(key) ?? '{}');
      meta[id] = { ...meta[id], label: 'right', column: 'right' };
      localStorage.setItem(key, JSON.stringify(meta));
    }, ids[13]);
    await window.reload();
    await expect(window.locator('.terminal-column')).toHaveCount(2);
    await expect(button).toHaveCount(1);
    expect((await boxOf(button)).x).toBe(home.x);
    await expectHittable(button);
    await button.click();
    await expect(pane).toHaveClass(/closed/);
    await expectHittable(button);
  } finally {
    await booted.cleanup();
  }
});

test('an open project masks the terminal, and the Terminal button ends the mask', async () => {
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  const { window } = booted;
  try {
    const button = navButton(window, 'Terminal');
    const pane = window.locator('.terminal-pane');
    const savedTerminal = (): Promise<boolean> =>
      window.evaluate(async () => (await window.condash.getLayout()).terminal);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await window.locator('.row .title-text').first().click();
    await expect(window.locator('.modal.project-preview')).toBeVisible();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(pane).toHaveClass(/closed/);
    expect(await savedTerminal()).toBe(true);
    await button.click();
    await expect(pane).not.toHaveClass(/closed/);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(window.locator('.modal.project-preview')).toBeVisible();
    expect(await savedTerminal()).toBe(true);
  } finally {
    await booted.cleanup();
  }
});

test('every right-bar button and tooltip stays reachable above a tall terminal', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  const { window } = booted;
  try {
    await window.setViewportSize({ width: 1000, height: 700 });
    const tooltip = window.locator('.rail-tooltip');
    for (const paneHeight of [280, 420, 595]) {
      await window.evaluate((height) => {
        localStorage.setItem(
          'condash:term:layout:v1',
          JSON.stringify({ paneHeight: height, splitRatio: 0.5 }),
        );
      }, paneHeight);
      await window.reload();
      await expect
        .poll(async () => (await boxOf(window.locator('.terminal-pane'))).height)
        .toBe(paneHeight);

      for (const label of [...PANE_LABELS, ...WINDOW_LABELS]) {
        const button = navButton(window, label);
        await button.scrollIntoViewIfNeeded();
        await button.hover();
        await expectHittable(button);
        await expect(tooltip).toHaveText(label === 'Code' ? 'Code (Ctrl+Shift+C)' : label);
        const tip = await boxOf(tooltip);
        const box = await boxOf(button);
        expect(tip.x).toBeGreaterThanOrEqual(0);
        expect(tip.y).toBeGreaterThanOrEqual(0);
        expect(tip.x + tip.width).toBeLessThanOrEqual(box.x);
        expect(tip.y + tip.height).toBeLessThanOrEqual(700);
        expect(tip.y + tip.height / 2).toBeCloseTo(box.y + box.height / 2, 0);
        // Nothing clips it or paints over it.
        expect(
          await tooltip.evaluate((el) => {
            el.style.pointerEvents = 'auto';
            const rect = el.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + 2, rect.top + rect.height / 2);
            el.style.pointerEvents = '';
            return hit === el;
          }),
        ).toBe(true);
      }
      await window.mouse.move(300, 200);
      await expect(tooltip).toHaveCount(0);

      // Keyboard: Tab walks the whole bar, scrolling as it goes.
      await navButton(window, 'Code').focus();
      for (const label of [...PANE_LABELS, ...WINDOW_LABELS].slice(1)) {
        await window.keyboard.press('Tab');
        const button = navButton(window, label);
        await expect(button).toBeFocused();
        await expect(button).toBeInViewport();
        await expectHittable(button);
        await expect(tooltip).toHaveText(label);
        const tip = await boxOf(tooltip);
        const box = await boxOf(button);
        expect(tip.y + tip.height / 2).toBeCloseTo(box.y + box.height / 2, 0);
      }
    }
    await navButton(window, 'Settings').click();
    await expect(window.locator('.settings-modal')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('with no conception open the top bar is absent and every other button is disabled', async () => {
  const booted = await bootApp({
    globalConfig: { lastConceptionPath: null, recentConceptionPaths: [] },
  });
  const { window } = booted;
  try {
    await expect(window.getByRole('button', { name: 'Choose folder…' })).toBeVisible();
    await expect(window.locator('.status-bar')).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'Projects', exact: true })).toHaveCount(0);
    await expect(window.locator('.rail-item')).toHaveCount(8);
    for (const label of [...PANE_LABELS, ...WINDOW_LABELS, 'Terminal']) {
      await expect(navButton(window, label)).toBeDisabled();
    }
  } finally {
    await booted.cleanup();
  }
});
