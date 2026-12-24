import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

/** Seed a local, harmless automation; no external agent or provider is launched. */
async function seedTask(root: string): Promise<void> {
  const dir = join(root, 'tasks', 'fixture');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'task.json'),
    JSON.stringify({ name: 'Fixture task', agent: 'fixture' }),
  );
  await writeFile(join(dir, 'prompt.md'), 'Review {TOPIC:docs}');
}

type Probe = {
  calls: Record<string, unknown[][]>;
  held: Set<string>;
  release: Record<string, () => void>;
};

/** Wrap the real main handlers, keeping their result but optionally delaying delivery. */
async function probeIpc(
  app: ElectronApplication,
  channels: string[],
  held: string[] = [],
): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, { channels, held }) => {
      const state: Probe = { calls: {}, held: new Set(held), release: {} };
      (globalThis as unknown as { ipcProbe: Probe }).ipcProbe = state;
      const handlers = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
      )._invokeHandlers;
      for (const channel of channels) {
        const original = handlers.get(channel)!;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (event, ...args) => {
          (state.calls[channel] ??= []).push(args);
          const result = await original(event, ...args);
          if (state.held.has(channel)) {
            state.held.delete(channel);
            await new Promise<void>((resolve) => {
              state.release[channel] = resolve;
            });
          }
          return result;
        });
      }
    },
    { channels, held },
  );
}

async function calls(app: ElectronApplication, channel: string): Promise<unknown[][]> {
  return app.evaluate(
    (_, channel) => (globalThis as unknown as { ipcProbe: Probe }).ipcProbe.calls[channel] ?? [],
    channel,
  );
}

async function release(app: ElectronApplication, channel: string): Promise<void> {
  await app.evaluate(
    (_, channel) => (globalThis as unknown as { ipcProbe: Probe }).ipcProbe.release[channel]?.(),
    channel,
  );
}

async function switchConception(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, path) =>
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu-open-recent', path),
    path,
  );
}

async function seedLogs(root: string, label: string): Promise<string> {
  const now = new Date();
  const day = [
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ];
  const dir = join(root, '.condash', 'logs', ...day);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `091203-t-${label}.txt`);
  const content =
    '# condash: ' +
    JSON.stringify({
      sid: `t-${label}`,
      side: 'my',
      cmd: label,
      started: now.toISOString(),
      kind: 'transcript',
    }) +
    `\n${label} searchable transcript\n`;
  await writeFile(file, content);
  const older = join(root, '.condash', 'logs', '2024', '01', '02');
  await mkdir(older, { recursive: true });
  await writeFile(join(older, `091203-t-older-${label}.txt`), content);
  const runs = join(root, '.condash', 'manual', label);
  await mkdir(runs, { recursive: true });
  await writeFile(join(runs, `20260102-091203-t-run-${label}.txt`), content);
  return file;
}

async function secondTree(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'condash-panes-second-'));
  await mkdir(join(root, '.condash'), { recursive: true });
  await writeFile(join(root, '.condash', 'settings.json'), '{}');
  await mkdir(join(root, 'projects', '2026-10', '2026-10-02-second'), { recursive: true });
  await writeFile(
    join(root, 'projects', '2026-10', '2026-10-02-second', 'README.md'),
    '# Second\n\n**Status**: now\n**Kind**: project\n',
  );
  await seedTask(root);
  await seedLogs(root, 'second-tree');
  return root;
}

const FIXTURE_AGENT = {
  id: 'fixture',
  label: 'Fixture',
  command: '/bin/echo',
  promptFlags: true,
};

/** A bar button, activated from script: an open dialog covers the bar itself. */
async function activate(page: Page, name: string): Promise<void> {
  await page
    .getByRole('button', { name, exact: true })
    .evaluate((button: HTMLButtonElement) => button.click());
}

function railButton(page: Page, name: string): Locator {
  return page.locator('.rail').getByRole('button', { name, exact: true });
}

async function focusIsInside(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => element.contains(document.activeElement));
}

type RepaintSeams = {
  __condashRepaints?: { started: number; settled: number };
  __condashRefreshLog?: string[];
  focusMove?: { from: string | null; landed: boolean; repaintPending: boolean };
};

/** Baseline the repaint counter before triggering a close (AGENTS.md: baseline
 *  `started` first when the repaint you care about is one you are about to
 *  trigger), so `settleFocus` cannot pass before that repaint is counted. */
function repaintsStarted(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as RepaintSeams).__condashRepaints?.started ?? 0);
}

/** Wait for a repaint started after `since`, and every other one, to settle: by
 *  then each automatic terminal focus decision has run, so a focus assertion
 *  sees the final state and not the moment before a steal. */
async function settleFocus(page: Page, since: number): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((since) => {
        const counts = (window as unknown as RepaintSeams).__condashRepaints;
        return !!counts && counts.settled >= counts.started && counts.started > since;
      }, since),
    )
    .toBe(true);
}

/** Start a live terminal, which asks for the focus each time a dialog stops
 *  hiding it. The counters are armed before the spawn: armed after it, the
 *  spawn's own repaint could count as settled only, and `settled` would stay
 *  one ahead of `started`. */
async function startTerminal({ window, conceptionDir }: BootedApp): Promise<void> {
  await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  await window.evaluate(
    (cwd) => window.condash.termSpawn({ side: 'my', cwd, command: 'sleep 120' }),
    conceptionDir,
  );
  await expect(window.locator('.terminal-pane .xterm')).toBeVisible();
  await settleFocus(window, 0);
}

/** Move the focus to `target` during the next repaint nudge, and record it in
 *  `focusMove`. The zero timeout lets focus calls already queued as microtasks
 *  run first, and still fires before the nudge's longer release timer. */
async function moveFocusDuringNextNudge(target: Locator): Promise<void> {
  await target.evaluate((element: HTMLElement) => {
    const seams = window as unknown as RepaintSeams;
    const log = (seams.__condashRefreshLog ??= []);
    log.push = (...ids) => {
      setTimeout(() => {
        const { started, settled } = seams.__condashRepaints!;
        const from = document.activeElement?.getAttribute('class') ?? null;
        element.focus();
        seams.focusMove = {
          from,
          landed: document.activeElement === element,
          repaintPending: started > settled,
        };
      }, 0);
      log.push = Array.prototype.push;
      return log.push(...ids);
    };
  });
}

function recordedFocusMove(page: Page): Promise<RepaintSeams['focusMove']> {
  return page.evaluate(() => (window as unknown as RepaintSeams).focusMove);
}

/** Open the automation editor from its card with the keyboard. */
async function openEditorFromCard(page: Page): Promise<void> {
  await railButton(page, 'Automations').click();
  await page.locator('.tasks-row').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.tasks-editor-modal')).toBeVisible();
  await expect(page.locator('.terminal-pane')).toHaveClass(/closed/);
}

test('every right-bar button shows its pane next to Projects and hides it again', async () => {
  const booted = await bootApp({
    prepare: seedTask,
    globalConfig: { layout: { terminal: true }, agents: [FIXTURE_AGENT] },
  });
  const { window } = booted;
  try {
    const band = (await window.locator('.top-band').boundingBox())!;
    for (const [label, content] of [
      ['Automations', '.tasks-pane'],
      ['Logs', '.logs-pane'],
      ['Diagnostics', '.perf-view'],
    ]) {
      const button = railButton(window, label);
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(window.locator('.rail-item[aria-pressed="true"]')).toHaveCount(1);
      await expect(window.locator(`.pane-working ${content}`)).toBeVisible();
      await expect(window.locator('.pane-projects')).toBeVisible();
      await expect(window.locator('.top-band-splitter')).toBeVisible();
      await expect(window.locator('.terminal-pane')).not.toHaveClass(/closed/);
      const pane = (await window.locator('.right-side').boundingBox())!;
      expect(pane.height).toBe(band.height);
      expect(pane.x + pane.width).toBe(band.x + band.width);
      // Escape belongs to dialogs: a pane stays, as Code does.
      await window.keyboard.press('Escape');
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'false');
      await expect(window.locator('.pane-working')).toHaveCount(0);
    }
  } finally {
    await booted.cleanup();
  }
});

test('unsaved automation edits survive every way out of the pane until discarded', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({
    prepare: async (root) => {
      await seedTask(root);
      await seedLogs(root, 'guarded');
    },
    globalConfig: { agents: [FIXTURE_AGENT], terminal: { logging: { retentionDays: 0 } } },
  });
  const { window, app } = booted;
  try {
    const prompt = window.getByRole('alertdialog', { name: 'Discard automation edits?' });
    const keepEditing = prompt.getByRole('button', { name: 'Keep editing', exact: true });
    const settings = window.locator('.settings-modal');
    await railButton(window, 'Automations').click();
    await window.locator('.tasks-row').click();
    const name = window.locator('.tasks-editor input[type="text"]').first();
    await name.fill('Unsaved edit');

    const openLogFromSearch = async (): Promise<void> => {
      await sendMenu(app, 'search');
      await window.locator('.search-modal-input').fill('searchable');
      await window.getByRole('radio', { name: 'Logs' }).click();
      await window.locator('.search-row').first().click();
    };
    const departures: Record<string, () => Promise<void>> = {
      'its own button': () => activate(window, 'Automations'),
      'another button': () => activate(window, 'Logs'),
      'the View menu': () => sendMenu(app, 'show-knowledge'),
      'a log found by search': openLogFromSearch,
      'a project card': () =>
        window.locator('article.row').evaluate((card: HTMLElement) => card.click()),
      quitting: () => sendMenu(app, 'request-quit'),
    };
    for (const [departure, leave] of Object.entries(departures)) {
      await leave();
      await expect(prompt, departure).toBeVisible();
      await keepEditing.click();
      await expect(prompt).toHaveCount(0);
      await expect(name, departure).toHaveValue('Unsaved edit');
      await expect(railButton(window, 'Automations')).toHaveAttribute('aria-pressed', 'true');
    }

    // Settings only covers the editor; the prompt still shows above it.
    await sendMenu(app, 'open-settings');
    await expect(settings).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await sendMenu(app, 'show-code');
    await keepEditing.click();
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(name).toHaveValue('Unsaved edit');

    // Discarding goes through with the change that asked.
    await openLogFromSearch();
    await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(window.locator('.logs-modal')).toBeVisible();
    await expect(railButton(window, 'Logs')).toHaveAttribute('aria-pressed', 'true');
    await window.keyboard.press('Escape');

    // The refused request above was not kept for later.
    await railButton(window, 'Automations').click();
    await expect(window.locator('.tasks-editor-modal')).toHaveCount(0);
    await railButton(window, 'Logs').click();
    await expect(window.locator('.logs-session-card').first()).toBeVisible();
    await expect(window.locator('.logs-modal')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('dialogs of a pane take focus, keep Tab inside, close child first and give focus back', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({
    prepare: async (root) => {
      await seedTask(root);
      await seedLogs(root, 'keyboard');
    },
    globalConfig: {
      agents: [FIXTURE_AGENT],
      layout: { terminal: true },
      terminal: { logging: { retentionDays: 0 } },
    },
  });
  const { window } = booted;
  try {
    await startTerminal(booted);
    const terminal = window.locator('.terminal-pane');
    const tabStaysInside = async (dialog: Locator): Promise<void> => {
      for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab']) {
        await window.keyboard.press(key);
        expect(await focusIsInside(dialog)).toBe(true);
      }
    };

    await railButton(window, 'Automations').click();
    const card = window.locator('.tasks-row');
    const editor = window.locator('.tasks-editor-modal');
    const confirm = window.getByRole('alertdialog');
    await card.focus();
    await window.keyboard.press('Enter');
    await expect(editor).toBeVisible();
    await expect(terminal).toHaveClass(/closed/);
    expect(await focusIsInside(editor)).toBe(true);
    await tabStaysInside(editor);

    const remove = window.locator('.tasks-editor-delete');
    await remove.focus();
    await window.keyboard.press('Enter');
    await expect(confirm).toBeVisible();
    await tabStaysInside(confirm);
    await window.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(editor).toBeVisible();
    await expect(remove).toBeFocused();

    const name = window.locator('.tasks-editor input[type="text"]').first();
    await name.fill('Renamed');
    await window.keyboard.press('Escape');
    await expect(confirm).toContainText('Discard automation edits?');
    await tabStaysInside(confirm);
    await window.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(name).toBeFocused();
    const saveSettle = await repaintsStarted(window);
    await window.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(window.locator('.tasks-row-name')).toHaveText('Renamed');
    await expect(terminal).not.toHaveClass(/closed/);
    await settleFocus(window, saveSettle);
    await expect(card).toBeFocused();

    // A backdrop click asks the same question as Escape.
    const run = window.locator('.tasks-run');
    await run.click();
    const fill = window.locator('.tasks-fill-modal');
    await expect(fill).toBeVisible();
    await tabStaysInside(fill);
    await window.locator('.tasks-fill-scroll input').fill('typed run fields');
    const fillSettle = await repaintsStarted(window);
    await fill.locator('..').click({ position: { x: 3, y: 3 } });
    await confirm.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(fill).toHaveCount(0);
    await settleFocus(window, fillSettle);
    await expect(run).toBeFocused();

    await railButton(window, 'Logs').click();
    const session = window.locator('.logs-session-card').first();
    await session.focus();
    await window.keyboard.press('Enter');
    const viewer = window.locator('.logs-modal');
    await expect(viewer).toBeVisible();
    await expect(terminal).toHaveClass(/closed/);
    await tabStaysInside(viewer);
    await window.getByRole('button', { name: 'Delete this session', exact: true }).click();
    await tabStaysInside(confirm);
    await window.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(viewer).toBeVisible();
    const logsSettle = await repaintsStarted(window);
    await window.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await settleFocus(window, logsSettle);
    await expect(session).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('focus moved while the terminal repaints after a dialog close stays where it went', async () => {
  const booted = await bootApp({
    prepare: seedTask,
    globalConfig: { agents: [FIXTURE_AGENT], layout: { terminal: true } },
  });
  const { window } = booted;
  try {
    await startTerminal(booted);
    await openEditorFromCard(window);
    await moveFocusDuringNextNudge(window.locator('.tasks-run'));
    const closeSettle = await repaintsStarted(window);
    await window.keyboard.press('Escape');
    await expect(window.locator('.tasks-editor-modal')).toHaveCount(0);
    await settleFocus(window, closeSettle);
    expect(await recordedFocusMove(window)).toEqual({
      from: expect.stringContaining('tasks-row-clickable'),
      landed: true,
      repaintPending: true,
    });
    await expect(window.locator('.tasks-run')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a terminal tab clicked after a dialog close focuses the terminal', async () => {
  const booted = await bootApp({
    prepare: seedTask,
    globalConfig: { agents: [FIXTURE_AGENT], layout: { terminal: true } },
  });
  const { window } = booted;
  try {
    await startTerminal(booted);
    await openEditorFromCard(window);
    const closeSettle = await repaintsStarted(window);
    await window.keyboard.press('Escape');
    await settleFocus(window, closeSettle);
    await expect(window.locator('.tasks-row')).toBeFocused();
    await window.locator('.terminal-tab[data-sid]').click();
    await expect(window.locator('.terminal-pane .xterm-helper-textarea')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a session opened after focus moved during a dialog close repaint focuses its terminal', async () => {
  const booted = await bootApp({
    prepare: async (root) => {
      await mkdir(join(root, 'workspace', 'fixture-repo'), { recursive: true });
      await writeFile(
        join(root, '.condash', 'settings.json'),
        JSON.stringify({
          workspace_path: join(root, 'workspace'),
          repositories: [{ name: 'fixture-repo' }],
        }),
      );
    },
    globalConfig: { layout: { terminal: true }, terminal: { shell: '/bin/bash' } },
  });
  const { app, window } = booted;
  try {
    await startTerminal(booted);
    const terminalInput = window.locator('.terminal-pane .xterm-helper-textarea');
    await terminalInput.focus();
    await expect(terminalInput).toBeFocused();
    await sendMenu(app, 'open-settings');
    await expect(window.locator('.settings-modal')).toBeVisible();
    await expect(window.locator('.terminal-pane')).toHaveClass(/closed/);
    const barButton = railButton(window, 'Automations');
    await moveFocusDuringNextNudge(barButton);
    const closeSettle = await repaintsStarted(window);
    await window.keyboard.press('Escape');
    await expect(window.locator('.settings-modal')).toHaveCount(0);
    await settleFocus(window, closeSettle);
    // Settings gave the focus back to the terminal: that alone does not end the
    // controller's wait for a dialog's restore, the move has to.
    expect(await recordedFocusMove(window)).toEqual({
      from: expect.stringContaining('xterm-helper-textarea'),
      landed: true,
      repaintPending: true,
    });
    await expect(barButton).toBeFocused();

    // By id: the shell's own window title can replace the tab's label.
    const oldSession = await window.locator('.terminal-tab[data-sid]').getAttribute('data-sid');
    const openSettle = await repaintsStarted(window);
    await window.getByRole('button', { name: 'Open in terminal tab', exact: true }).click();
    const newTab = window.locator(`.terminal-tab[data-sid]:not([data-sid="${oldSession}"])`);
    await expect(newTab).toHaveClass(/active/);
    await settleFocus(window, openSettle);
    const newSession = (await newTab.getAttribute('data-sid'))!;
    const newTerminalHasFocus = await window.evaluate((sid) => {
      const input = window.__condashXterms?.get(sid)?.textarea;
      return !!input && input === document.activeElement;
    }, newSession);
    expect(newTerminalHasFocus, 'the new session has the focus').toBe(true);
  } finally {
    await booted.cleanup();
  }
});

for (const { name, command, dialog, opener } of [
  { name: 'Search', command: 'search', dialog: '.search-modal', opener: 'article.row' },
  {
    name: 'New project',
    command: 'new-project',
    dialog: '.new-project-modal',
    opener: 'article.row',
  },
  { name: 'About', command: 'about', dialog: '.about-modal', opener: '.terminal-pane .xterm' },
] as const) {
  test(`the terminal takes the focus after ${name} closes, and again from its tab`, async () => {
    const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
    const { app, window } = booted;
    try {
      // Armed before the spawn, so its first repaint is counted too.
      await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
      const repaints = (): Promise<{ started: number; settled: number }> =>
        window.evaluate(
          () =>
            (window as unknown as { __condashRepaints?: { started: number; settled: number } })
              .__condashRepaints ?? { started: 0, settled: 0 },
        );
      /** Wait until a repaint started after `since`, and every other one, has run
       *  its last automatic focus. */
      const settleRepaints = async (since: number): Promise<void> => {
        await expect
          .poll(async () => {
            const { started, settled } = await repaints();
            return started > since && settled >= started;
          })
          .toBe(true);
      };
      await window.evaluate(
        (cwd) => window.condash.termSpawn({ side: 'my', cwd, command: 'sleep 120' }),
        booted.conceptionDir,
      );
      const terminal = window.locator('.terminal-pane .xterm');
      await expect(terminal).toBeVisible();
      await settleRepaints(0);

      const openedFrom = window.locator(opener).first();
      if (name === 'About') await openedFrom.click();
      else await openedFrom.focus();
      await expect.poll(() => focusIsInside(openedFrom)).toBe(true);
      await sendMenu(app, command);
      await expect(window.locator(dialog)).toBeVisible();
      await expect(window.locator('.terminal-pane')).toHaveClass(/closed/);
      const { started } = await repaints();
      await window.keyboard.press('Escape');
      await expect(window.locator(dialog)).toHaveCount(0);
      await settleRepaints(started);
      // Soft: the tab click below is a separate promise, checked either way.
      expect.soft(await focusIsInside(terminal), 'after the close').toBe(true);

      const card = window.locator('article.row').first();
      await card.focus();
      await expect(card).toBeFocused();
      await window.locator('.terminal-tab[data-sid]').click();
      await expect.poll(() => focusIsInside(terminal), 'after the tab click').toBe(true);
    } finally {
      await booted.cleanup();
    }
  });
}

test('the panes stay whole at the smallest working-pane width', async () => {
  const booted = await bootApp({
    prepare: async (root) => {
      await seedTask(root);
      const wide = join(root, 'tasks', 'long-name');
      await mkdir(wide, { recursive: true });
      await writeFile(
        join(wide, 'task.json'),
        JSON.stringify({ name: 'Summarise what every repository changed', agent: 'missing-agent' }),
      );
      await writeFile(join(wide, 'prompt.md'), 'Check {APP} for {A_RATHER_LONG_FIELD_NAME:x}');
      await seedLogs(root, 'a-command-with-a-rather-long-name');
    },
    globalConfig: {
      agents: [FIXTURE_AGENT],
      layout: { projectsSplit: 0.9 },
      terminal: { logging: { retentionDays: 0 } },
    },
  });
  const { window } = booted;
  try {
    await mkdir('tests/screenshots-out/utility-panes', { recursive: true });
    await window.setViewportSize({ width: 1000, height: 900 });
    for (const [label, content] of [
      ['Automations', '.tasks-row'],
      ['Logs', '.logs-session-card'],
      ['Diagnostics', '.perf-vital'],
    ]) {
      await railButton(window, label).click();
      await expect(window.locator(content).first()).toBeVisible();
      if (label === 'Logs') await window.locator('.logs-month-header').click();
      const pane = window.locator('.pane-working');
      expect((await window.locator('.right-side').boundingBox())!.width).toBe(200);
      await window.screenshot({
        path: `tests/screenshots-out/utility-panes/narrow-${label.toLowerCase()}.png`,
      });
      // Whatever sticks out must sit in something that scrolls sideways or
      // shows an ellipsis.
      const cutOff = await pane.evaluate((root) => {
        const right = root.getBoundingClientRect().right;
        const handled = (element: Element): boolean => {
          for (let at: Element | null = element; at && at !== root; at = at.parentElement) {
            const style = getComputedStyle(at);
            if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
              if (at.getBoundingClientRect().right <= right + 1) return true;
            }
            if (style.textOverflow === 'ellipsis' && at !== element) return true;
          }
          return false;
        };
        return [...root.querySelectorAll('*')]
          .filter((element) => {
            const box = element.getBoundingClientRect();
            return box.width > 0 && box.right > right + 1 && !handled(element);
          })
          .map((element) => `${element.tagName}.${element.getAttribute('class')}`);
      });
      expect(cutOff, label).toEqual([]);
    }
  } finally {
    await booted.cleanup();
  }
});

test('dirty conception switches require a decision and delayed task reads cannot resurrect old drafts', async () => {
  const second = await secondTree();
  const booted = await bootApp({
    prepare: seedTask,
    globalConfig: {
      agents: [{ id: 'fixture', label: 'Fixture', command: '/bin/echo', promptFlags: true }],
    },
  });
  const { window, app } = booted;
  try {
    await window.getByRole('button', { name: 'Automations', exact: true }).click();
    await window.locator('.tasks-row').click();
    const name = window.locator('.tasks-editor input').first();
    await name.fill('must keep');
    await switchConception(app, second);
    await expect(window.getByRole('alertdialog')).toBeVisible();
    expect(await window.evaluate(() => window.condash.getConceptionPath())).toBe(
      booted.conceptionDir,
    );
    await window.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await expect(name).toHaveValue('must keep');
    await switchConception(app, second);
    await window.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(window.locator('.status-bar-path')).toHaveText(second);
    // The pane stays selected and starts afresh on the new conception.
    await expect(window.locator('.tasks-row')).toHaveCount(1);
    await expect(window.locator('.tasks-editor-modal')).toHaveCount(0);
    await switchConception(app, booted.conceptionDir);
    await expect(window.locator('.status-bar-path')).toHaveText(booted.conceptionDir);
    await probeIpc(app, ['readTask'], ['readTask']);
    await window.locator('.tasks-row').click();
    await expect.poll(async () => (await calls(app, 'readTask')).length).toBe(1);
    await switchConception(app, second);
    await expect(window.locator('.status-bar-path')).toHaveText(second);
    await release(app, 'readTask');
    await expect(window.locator('.tasks-row')).toHaveCount(1);
    await expect(window.locator('.tasks-editor-modal, .tasks-fill-modal')).toHaveCount(0);
    // A held switch: the pane goes blank, fill editing cannot start during it,
    // and an overlapping switch request is refused until the path agrees.
    await probeIpc(app, ['openConception'], ['openConception']);
    const overlap = switchConception(app, booted.conceptionDir);
    await expect.poll(async () => (await calls(app, 'openConception')).length).toBe(1);
    await expect(window.locator('.tasks-pane')).toHaveCount(0);
    await expect(window.locator('.pane-working')).toBeVisible();
    await window.evaluate(() =>
      (document.querySelector('.tasks-run') as HTMLElement | null)?.click(),
    );
    await expect(window.locator('.tasks-fill-modal')).toHaveCount(0);
    const secondOverlap = switchConception(app, second);
    await expect.poll(async () => (await calls(app, 'openConception')).length).toBe(1);
    await release(app, 'openConception');
    await expect(window.locator('.status-bar-path')).toHaveText(booted.conceptionDir);
    await secondOverlap;
    await overlap;
    // The refused overlapping request for `second` leaves the committed
    // destination — the first tree — in place.
    await expect(window.locator('.status-bar-path')).toHaveText(booted.conceptionDir);
    await window.locator('.tasks-run').click();
    await expect(window.locator('.tasks-fill-modal')).toBeVisible();
    await window.locator('.tasks-fill-scroll input').fill('keep run');
    await switchConception(app, booted.conceptionDir);
    await window.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await expect(window.locator('.tasks-fill-scroll input')).toHaveValue('keep run');
    await window.keyboard.press('Escape');
    await window.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(window.locator('.tasks-fill-modal')).toHaveCount(0);
    // A held rename commit still lands its destination config and clears the
    // old slug before the editor closes or departure proceeds.
    await window.locator('.tasks-row').click();
    await window.locator('.tasks-editor input').first().fill('Renamed local fixture');
    await window
      .locator('.tasks-editor label', { hasText: 'Slug' })
      .locator('input')
      .fill('renamed-fixture');
    await probeIpc(app, ['writeTask', 'setTaskConfig'], ['writeTask']);
    await window.locator('.tasks-editor-actions button', { hasText: 'Save' }).click();
    await expect.poll(async () => (await calls(app, 'writeTask')).length).toBe(1);
    await expect(
      window.locator('.tasks-editor-actions button', { hasText: 'Cancel' }),
    ).toBeDisabled();
    await window.keyboard.press('Escape');
    await expect(window.locator('.tasks-editor-modal')).toBeVisible();
    await release(app, 'writeTask');
    await expect.poll(async () => (await calls(app, 'setTaskConfig')).length).toBe(2);
    await expect(window.locator('.tasks-editor-modal')).toHaveCount(0);
    const renamedDefinition = JSON.parse(
      await readFile(join(booted.conceptionDir, 'tasks', 'renamed-fixture', 'task.json'), 'utf8'),
    );
    expect(renamedDefinition.name).toBe('Renamed local fixture');
    const storedConfig = await window.evaluate(() => window.condash.getTaskConfig());
    expect(storedConfig.renamedFixture?.schedule).toBeUndefined();
    expect(storedConfig.fixture).toBeUndefined();
    await expect(window.locator('.tasks-row')).toHaveCount(1);
    await expect(window.locator('.tasks-row')).toContainText('Renamed local fixture');
  } finally {
    await booted.cleanup();
    await rm(second, { recursive: true, force: true });
  }
});

test('Logs keeps lazy archives and child-first viewer deletion, consumes search once and drops delayed old-tree results', async () => {
  const second = await secondTree();
  let firstLog = '';
  const booted = await bootApp({
    globalConfig: { terminal: { logging: { retentionDays: 0 } } },
    prepare: async (root) => {
      firstLog = await seedLogs(root, 'first-tree');
    },
  });
  const { window, app } = booted;
  try {
    await probeIpc(app, ['logsListSessions', 'logsReadSession', 'logsListTaskRuns']);
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.logs-session-card')).toHaveCount(1);
    expect(await calls(app, 'logsListSessions')).toHaveLength(1);
    await expect(window.locator('.logs-month-header')).toHaveCount(1);
    await window.screenshot({ path: 'tests/screenshots-out/utility-panes/logs-archive.png' });
    await window.locator('.logs-month-header').click();
    await expect(window.locator('.logs-session-card')).toHaveCount(2);
    expect(await calls(app, 'logsListSessions')).toHaveLength(2);
    await window.locator('.logs-session-card').first().click();
    await expect(window.locator('.logs-line')).toContainText(['first-tree searchable transcript']);
    await window.locator('.logs-search').fill('searchable');
    await expect(window.locator('.logs-hit-count')).toContainText('1 / 1');
    await window.getByRole('button', { name: 'Delete this session', exact: true }).click();
    await window.keyboard.press('Escape');
    await expect(window.locator('.confirm-modal')).toHaveCount(0);
    await expect(window.locator('.logs-modal')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.locator('.logs-modal')).toHaveCount(0);
    await expect(window.locator('.logs-pane')).toBeVisible();
    await window.getByRole('tab', { name: 'Task runs', exact: true }).click();
    await expect(window.locator('.logs-taskruns')).toContainText('first-tree');
    await sendMenu(app, 'search');
    await window.locator('.search-modal-input').fill('searchable');
    await window.getByRole('radio', { name: 'Logs' }).click();
    await window.locator('.search-row').first().click();
    await expect(window.locator('.logs-modal')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.locator('.logs-modal')).toHaveCount(0);
    // Shown, not toggled: the pane that was open is still there.
    await expect(railButton(window, 'Logs')).toHaveAttribute('aria-pressed', 'true');
    await railButton(window, 'Logs').click();
    await railButton(window, 'Logs').click();
    await expect(window.locator('.logs-modal')).toHaveCount(0);
    await expect(window.locator('.logs-session-card')).toHaveCount(1);
    await probeIpc(
      app,
      ['logsDeleteSession', 'logsListDays', 'logsListSessions', 'logsListTaskRuns'],
      ['logsDeleteSession'],
    );
    await window.locator('.logs-session-card').first().click();
    await window.getByRole('button', { name: 'Delete this session', exact: true }).click();
    await window.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect
      .poll(async () =>
        app.evaluate(() =>
          Boolean(
            (globalThis as unknown as { ipcProbe: Probe }).ipcProbe.release.logsDeleteSession,
          ),
        ),
      )
      .toBe(true);
    expect(await calls(app, 'logsDeleteSession')).toHaveLength(1);
    await activate(window, 'Logs');
    await expect(window.locator('.logs-pane')).toHaveCount(0);
    await release(app, 'logsDeleteSession');
    await window.evaluate(() => window.condash.getConceptionPath());
    expect(await calls(app, 'logsListDays')).toHaveLength(0);
    expect(await calls(app, 'logsListSessions')).toHaveLength(0);
    expect(await calls(app, 'logsListTaskRuns')).toHaveLength(0);
    // The deletion probe above already wraps `logsDeleteSession`; re-wrap the
    // read/task-run pair for this second held-response stage.
    await probeIpc(
      app,
      ['logsReadSession', 'logsListTaskRuns'],
      ['logsReadSession', 'logsListTaskRuns'],
    );
    await window.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(window.locator('.logs-month-header')).toHaveCount(1);
    await window.locator('.logs-month-header').click();
    await expect(window.locator('.logs-session-card')).toHaveCount(1);
    await window.locator('.logs-session-card').first().click();
    await expect(window.locator('.logs-modal')).toBeVisible();
    await expect.poll(async () => (await calls(app, 'logsReadSession')).length).toBe(1);
    await switchConception(app, second);
    await expect(window.locator('.status-bar-path')).toHaveText(second);
    await expect
      .poll(async () => window.evaluate(() => window.condash.getConceptionPath()))
      .toBe(second);
    await release(app, 'logsReadSession');
    await release(app, 'logsListTaskRuns');
    await expect(window.locator('.logs-pane')).toContainText('second-tree');
    await expect(window.locator('.logs-pane')).not.toContainText('first-tree');
    await expect(window.locator('.logs-modal')).toHaveCount(0);
    await window.getByRole('tab', { name: 'Task runs', exact: true }).click();
    await expect(window.locator('.logs-taskruns')).toContainText('second-tree');
    await expect(window.locator('.logs-taskruns')).not.toContainText('first-tree');
    expect(await calls(app, 'logsReadSession')).toHaveLength(1);
    expect(
      await window.evaluate(
        (path) =>
          window.condash.logsReadSession(path).then(
            () => 'allowed',
            () => 'rejected',
          ),
        firstLog,
      ),
    ).toBe('rejected');
    const link = join(second, '.condash', 'logs', 'linked.txt');
    await symlink(firstLog, link);
    expect(
      await window.evaluate(
        (path) =>
          window.condash.logsReadSession(path).then(
            () => 'allowed',
            () => 'rejected',
          ),
        link,
      ),
    ).toBe('rejected');
    await probeIpc(app, ['search'], ['search']);
    await sendMenu(app, 'search');
    await window.locator('.search-modal-input').fill('searchable');
    await window.getByRole('radio', { name: 'Logs' }).click();
    await expect
      .poll(async () =>
        app.evaluate(() =>
          Boolean((globalThis as unknown as { ipcProbe: Probe }).ipcProbe.release.search),
        ),
      )
      .toBe(true);
    await switchConception(app, booted.conceptionDir);
    await expect(window.locator('.status-bar-path')).toHaveText(booted.conceptionDir);
    await release(app, 'search');
    await expect(window.locator('.search-modal, .logs-modal')).toHaveCount(0);
  } finally {
    await booted.cleanup();
    await rm(second, { recursive: true, force: true });
  }
});

test('Diagnostics is on-demand and retains Terminal identity and recorder state', async () => {
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  const { window, app } = booted;
  try {
    await probeIpc(app, ['perfVitals']);
    const session = await window.evaluate(
      (cwd) =>
        window.condash.termSpawn({
          side: 'my',
          cwd,
          command: 'printf "diagnostic identity\\n"; sleep 60',
        }),
      booted.conceptionDir,
    );
    await expect(window.locator(`.terminal-tab[data-sid="${session.id}"]`)).toBeVisible();
    await window.clock.install();
    await window.clock.runFor(3000);
    expect(await calls(app, 'perfVitals')).toHaveLength(0);
    const sessions = await window.evaluate(() => window.condash.termList());
    const button = window.getByRole('button', { name: 'Diagnostics', exact: true });
    await button.click();
    await expect(window.locator('.perf-vital')).toHaveCount(4);
    await expect(window.locator('.perf-tab-name > span').first()).toHaveText(booted.conceptionDir);
    expect(
      (await window.locator('.perf-tab-name > span').first().boundingBox())!.width,
    ).toBeGreaterThan(100);
    await expect(window.locator('.terminal-pane .perf-view')).toHaveCount(0);
    await expect(window.locator(`.terminal-tab[data-sid="${session.id}"]`)).toBeVisible();
    await window.locator('.perf-toggle').click();
    await expect(window.locator('.perf-toggle')).toContainText('Recording');
    await window.clock.runFor(3000);
    await expect
      .poll(async () => (await calls(app, 'perfVitals')).length)
      .toBeGreaterThanOrEqual(2);
    await button.click();
    const closedCalls = (await calls(app, 'perfVitals')).length;
    await window.clock.runFor(6000);
    expect(await calls(app, 'perfVitals')).toHaveLength(closedCalls);
    expect((await window.evaluate(() => window.condash.termList())).map((s) => s.id)).toEqual(
      sessions.map((s) => s.id),
    );
    await expect(window.locator(`.terminal-tab[data-sid="${session.id}"]`)).toBeVisible();
    await button.click();
    await expect(window.locator('.perf-toggle')).toContainText('Recording');
    await sendMenu(app, 'open-settings');
    await window
      .locator('summary.settings-subgroup-summary', { hasText: 'Performance recording' })
      .click();
    const recording = window.getByLabel('Record main-process performance counters');
    await expect(recording).toBeChecked();
    await recording.uncheck();
    await window.keyboard.press('Escape');
    await button.click();
    await button.click();
    await expect(window.locator('.perf-toggle')).toHaveText('Record');
    await window.locator('.perf-toggle').click();
    await window.locator('.perf-toggle').click();
    await expect(window.locator('.perf-toggle')).toHaveText('Record');
    await window.evaluate((id) => window.condash.termClose(id), session.id);
  } finally {
    await booted.cleanup();
  }
});

test('Automations closes roster polling and running tails without stopping a real scheduled run', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({
    prepare: async (root) => {
      await seedTask(root);
      await writeFile(
        join(root, 'fixture-agent.sh'),
        '#!/bin/sh\nprintf "local scheduled fixture\\n"\nsleep 55\n',
      );
    },
    extraConfig: { taskConfig: { fixture: { schedule: '1h', timeout: '1m', runMode: 'oneshot' } } },
  });
  const { window, app } = booted;
  try {
    // Set a harmless local command before the scheduler's first 20s tick.
    const original = await window.evaluate(() => window.condash.getGlobalSettingsRaw());
    const settings = JSON.parse(original);
    settings.agents = [
      {
        id: 'fixture',
        label: 'Fixture',
        command: `/bin/sh '${join(booted.conceptionDir, 'fixture-agent.sh')}'`,
        promptFlags: true,
      },
    ];
    settings.terminal = {
      ...settings.terminal,
      memory: { enabled: false, appScope: { enabled: false } },
    };
    await window.evaluate(
      ({ original, raw }) => window.condash.writeGlobalSettings(original, raw),
      { original, raw: JSON.stringify(settings) },
    );
    await sendMenu(app, 'refresh');
    await probeIpc(app, ['listRunningTaskRuns', 'logsReadSession', 'termSpawn']);
    await window.getByRole('button', { name: 'Automations', exact: true }).click();
    await expect.poll(async () => (await calls(app, 'listRunningTaskRuns')).length).toBe(1);
    await expect(window.locator('.tasks-run-row')).toHaveCount(1, { timeout: 30_000 });
    await window.locator('.tasks-run-head').click();
    await expect(window.locator('.tasks-run-log')).toContainText('local scheduled fixture', {
      timeout: 12_000,
    });
    await railButton(window, 'Automations').click();
    await window.clock.install();
    const rosterCalls = (await calls(app, 'listRunningTaskRuns')).length;
    const tailCalls = (await calls(app, 'logsReadSession')).length;
    await window.clock.runFor(31_000);
    expect(await calls(app, 'listRunningTaskRuns')).toHaveLength(rosterCalls);
    expect(await calls(app, 'logsReadSession')).toHaveLength(tailCalls);
    await window.getByRole('button', { name: 'Automations', exact: true }).click();
    await expect(window.locator('.tasks-run-row')).toHaveCount(1);
    expect(await calls(app, 'listRunningTaskRuns')).toHaveLength(rosterCalls + 1);
    await window.locator('.tasks-run-kill').click();
    await expect(window.locator('.tasks-run-row')).toHaveCount(0);
    await window.locator('.tasks-row .tasks-run').click();
    await window.locator('.tasks-fill-scroll input').fill('typed local run');
    await window.locator('.tasks-fill-run').click();
    await expect(window.locator('.tasks-fill-modal')).toHaveCount(0);
    await expect.poll(async () => (await calls(app, 'termSpawn')).length).toBe(1);
    expect((await calls(app, 'termSpawn'))[0][0]).toMatchObject({
      command: expect.stringContaining('Review typed local run'),
    });
    const manual = await window.evaluate(() => window.condash.termList());
    expect(manual).toHaveLength(1);
    await expect(window.locator(`.terminal-tab[data-sid="${manual[0].id}"]`)).toBeVisible();
    await expect
      .poll(async () =>
        window.evaluate(
          (id) => window.condash.termAttach(id).then((session) => session?.output),
          manual[0].id,
        ),
      )
      .toContain('local scheduled fixture');
    await window.evaluate((id) => window.condash.termClose(id), manual[0].id);
  } finally {
    await booted.cleanup();
  }
});

test('a surface saved by another version boots as Code without changing task files', async () => {
  const booted = await bootApp({
    prepare: seedTask,
    globalConfig: {
      layout: { projects: true, working: 'unknown', terminal: false, projectsSplit: 0.43 },
    },
  });
  try {
    const promptFile = join(booted.conceptionDir, 'tasks', 'fixture', 'prompt.md');
    const before = await readFile(promptFile, 'utf8');
    expect(await booted.window.evaluate(() => window.condash.getLayout())).toEqual({
      projects: true,
      working: 'code',
      terminal: false,
      projectsSplit: 0.43,
    });
    await railButton(booted.window, 'Automations').click();
    await expect(booted.window.locator('.tasks-row')).toHaveCount(1);
    expect(await readFile(promptFile, 'utf8')).toBe(before);
  } finally {
    await booted.cleanup();
  }
});
