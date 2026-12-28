import { expect, test, type Locator, type Page } from '@playwright/test';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { closeApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import {
  answer,
  openCard,
  openNamePrompt,
  startChange,
  SURFACES,
  windows,
  withFixture,
  type Fixture,
} from './fixtures/unsaved-windows';

/** Closing the window, reloading it and quitting from outside the page ask about the
 *  text that is not saved, and stop no terminal before the answer. */

type Way = 'close' | 'reload' | 'quit';

/** Ask for it as the user or the system does, outside the page. */
const leaveBy = ({ app }: BootedApp, way: Way): Promise<void> =>
  app.evaluate(({ app: electronApp, BrowserWindow, Menu }, asked) => {
    const [window] = BrowserWindow.getAllWindows();
    // Later: an app that is gone answers nothing.
    setTimeout(() => {
      if (asked === 'quit') electronApp.quit();
      else if (asked === 'close') window.close();
      else {
        const view = Menu.getApplicationMenu()!.items.find((item) => item.label === 'View')!;
        const reload = view.submenu!.items.find((item) => item.label === 'Reload window')!;
        reload.click(undefined, window, window.webContents);
      }
    });
  }, way);

/** Tells whether the app has ended, and fails if it was not by itself. Call it before
 *  what ends it. */
function watchExit({ app }: BootedApp): { hasExited: () => boolean } {
  let end: { code: number | null; signal: string | null } | undefined;
  app.process().once('exit', (code, signal) => (end = { code, signal }));
  return {
    hasExited: () => {
      if (end) expect(end).toEqual({ code: 0, signal: null });
      return end !== undefined;
    },
  };
}

/** Count the loads of the page from now on. In main: an answer of a page that goes away
 *  can be lost. */
async function watchLoads({ app }: BootedApp): Promise<() => Promise<number>> {
  await app.evaluate(({ BrowserWindow }) => {
    const probe = globalThis as { loads?: number };
    probe.loads = 0;
    BrowserWindow.getAllWindows()[0].webContents.on(
      'did-finish-load',
      () => void (probe.loads! += 1),
    );
  });
  return () => app.evaluate(() => (globalThis as { loads?: number }).loads!);
}

async function expectReloaded(page: Page, loads: () => Promise<number>): Promise<void> {
  await expect.poll(loads).toBe(1);
  await expect(page.locator('article.row', { hasText: 'Sample project' })).toBeVisible();
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Start a terminal whose program outlives the app, unless the app waits to kill it:
 *  it ignores the hang-up of its terminal and the first signal of a stop. Resolves to
 *  whether its program still runs. */
async function startTerminal({ window: page, userDataDir }: BootedApp): Promise<() => boolean> {
  const pidFile = join(userDataDir, 'terminal.pid');
  await page.evaluate(
    (command) => window.condash.termSpawn({ side: 'my', command }),
    `trap '' HUP TERM; echo $$ > '${pidFile}'; exec sleep 60`,
  );
  const readPid = (): Promise<number> => readFile(pidFile, 'utf8').then(Number, () => Number.NaN);
  await expect.poll(readPid).toBeGreaterThan(0);
  const pid = await readPid();
  return () => isAlive(pid);
}

/** Long enough for what must not happen. */
const wait = (page: Page): Promise<void> => page.waitForTimeout(700);

const withoutWaiting = (page: Page, way: 'Close' | 'Reload' | 'Quit'): Locator =>
  page.getByRole('alertdialog', { name: `${way} without waiting?` });
const quitQuestion = (page: Page): Locator =>
  page.getByRole('alertdialog', { name: 'Quit Condash?' });

for (const [name, type] of Object.entries(SURFACES)) {
  test(
    `${name}: closing and reloading ask, Cancel keeps all, Discard goes on`,
    withFixture(async (fixture) => {
      const { window: page, files } = fixture;
      const { hasExited } = watchExit(fixture);
      const isRunning = await startTerminal(fixture);
      const loads = await watchLoads(fixture);
      const typed = await type(fixture);
      const before = await files();
      for (const way of ['close', 'reload', 'quit'] as const) {
        await leaveBy(fixture, way);
        await answer(typed, typed.cancel);
        await expect(typed.question).toHaveCount(0);
        await expect(typed.field).toBeFocused();
        await typed.isTyped();
      }
      await wait(page);
      expect(await loads()).toBe(0);
      expect(isRunning()).toBe(true);

      await leaveBy(fixture, 'reload');
      await answer(typed, typed.discard);
      await expectReloaded(page, loads);
      await expect(windows(page)).toHaveCount(0);
      expect(isRunning()).toBe(true);
      expect(await files()).toEqual(before);

      const again = await type(fixture);
      await leaveBy(fixture, 'close');
      await answer(again, again.discard);
      await expect.poll(hasExited).toBe(true);
      expect(isRunning()).toBe(false);
      expect(await files()).toEqual(before);
    }),
  );
}

test(
  'with nothing unsaved, reloading and closing act at once',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const { hasExited } = watchExit(fixture);
    const isRunning = await startTerminal(fixture);
    const loads = await watchLoads(fixture);
    await sendMenu(app, 'open-settings');
    await expect(page.locator('.settings-modal')).toBeVisible();
    await leaveBy(fixture, 'reload');
    await expectReloaded(page, loads);
    expect(isRunning()).toBe(true);
    await leaveBy(fixture, 'close');
    await expect.poll(hasExited).toBe(true);
    expect(isRunning()).toBe(false);
  }),
);

for (const [program, command, names] of [
  ['ends at the first signal', 'echo "main=$$."; exec sleep 600', ['main']],
  // It keeps the terminal open, so that the end is told late.
  [
    'leaves another one behind',
    `setsid sh -c 'echo "detached=$$."; exec sleep 60' &
     trap '' HUP TERM; echo "main=$$."; exec sleep 60`,
    ['main', 'detached'],
  ],
] as const) {
  for (const way of ['close', 'quit'] as const) {
    test(
      `a ${way} ends the app and its terminal, whose program ${program}`,
      withFixture(async (fixture) => {
        const { window: page } = fixture;
        const { hasExited } = watchExit(fixture);
        const { id } = await page.evaluate(
          (line) => window.condash.termSpawn({ side: 'my', command: line }),
          command,
        );
        const readPids = async (): Promise<Record<string, number>> => {
          const output = await page.evaluate(
            async (sid) => (await window.condash.termAttach(sid))?.output,
            id,
          );
          const lines = [...(output ?? '').matchAll(/(main|detached)=(\d+)\./g)];
          return Object.fromEntries(lines.map(([, name, pid]) => [name, Number(pid)]));
        };
        await expect
          .poll(async () => Object.keys(await readPids()).sort())
          .toEqual([...names].sort());
        const pids = await readPids();
        try {
          expect(Object.values(pids).every(isAlive)).toBe(true);
          await leaveBy(fixture, way);
          await expect.poll(hasExited).toBe(true);
          const left = Object.keys(pids).filter((name) => isAlive(pids[name]));
          expect(left).toEqual(names.filter((name) => name === 'detached'));
        } finally {
          if (pids.detached && isAlive(pids.detached)) process.kill(pids.detached, 'SIGKILL');
        }
      }),
    );
  }
}

for (const way of ['close', 'reload'] as const) {
  test(
    `Save, then ${way}; a save that fails stops it and says so`,
    withFixture(async (fixture) => {
      const { window: page, conceptionDir } = fixture;
      const { hasExited } = watchExit(fixture);
      const loads = await watchLoads(fixture);
      const typed = await SURFACES['an MDX note'](fixture);
      const path = join(conceptionDir, typed.saved![0]);
      const original = await readFile(path, 'utf8');
      await writeFile(path, 'changed on disk\n');
      await leaveBy(fixture, way);
      await answer(typed, typed.save!);
      await expect(page.locator('.toast')).toHaveText(
        `Not ${way === 'close' ? 'closing' : 'reloading'}: could not save “Magpie”.`,
      );
      await typed.isTyped();
      expect(await loads()).toBe(0);

      await writeFile(path, original);
      await leaveBy(fixture, way);
      await answer(typed, typed.save!);
      if (way === 'close') await expect.poll(hasExited).toBe(true);
      else await expectReloaded(page, loads);
      expect(await readFile(path, 'utf8')).toMatch(typed.saved![1]);
    }),
  );
}

test(
  'two windows with unsaved text are asked in turn',
  withFixture(async (fixture) => {
    const { hasExited } = watchExit(fixture);
    const note = await SURFACES['a Markdown note'](fixture);
    const settings = await SURFACES.Settings(fixture);
    await leaveBy(fixture, 'close');
    await answer(settings, settings.discard);
    await answer(note, note.cancel);
    await settings.isTyped();
    await leaveBy(fixture, 'close');
    await answer(settings, settings.discard);
    await answer(note, note.discard);
    await expect.poll(hasExited).toBe(true);
  }),
);

test(
  'the text of a step being edited is saved, then the window closes',
  withFixture(async (fixture) => {
    const { window: page, conceptionDir } = fixture;
    const { hasExited } = watchExit(fixture);
    await page.locator('article.row', { hasText: 'Sample project' }).click();
    await page.locator('.step-text-editable', { hasText: 'First step' }).click();
    await page.locator('.steps-list .step-edit-input').fill('First step, typed');
    await leaveBy(fixture, 'close');
    await expect.poll(hasExited).toBe(true);
    const readme = join(conceptionDir, 'projects/2026-04/2026-04-26-sample/README.md');
    expect(await readFile(readme, 'utf8')).toContain('- [ ] First step, typed\n');
  }),
);

/** Start a note whose creation does not end. */
async function startCreation({ app, window: page }: BootedApp) {
  const gate = await holdFirstCalls(app, 'treeCreateMd', 1);
  await openNamePrompt(page);
  await page.locator('.prompt-input').fill('typed-name');
  await page.keyboard.press('Enter');
  await expect.poll(gate.count).toBe(1);
  return gate;
}

for (const way of ['close', 'reload'] as const) {
  test(
    `a note still being created is waited for before a ${way}`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const { hasExited } = watchExit(fixture);
      const question = withoutWaiting(page, way === 'close' ? 'Close' : 'Reload');
      const loads = await watchLoads(fixture);
      const gate = await startCreation(fixture);
      await leaveBy(fixture, way);
      await expect(question).toContainText('a note or a folder is still being created');
      await question.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(question).toHaveCount(0);

      await leaveBy(fixture, way);
      await expect(question).toBeVisible();
      await wait(page);
      expect(await loads()).toBe(0);
      await gate.releaseWithOriginal(0);
      if (way === 'close') await expect.poll(hasExited).toBe(true);
      else await expectReloaded(page, loads);
    }),
  );
}

test(
  'closing without waiting for a note being created',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const { hasExited } = watchExit(fixture);
    await startCreation(fixture);
    await leaveBy(fixture, 'close');
    const question = withoutWaiting(page, 'Close');
    await question.getByRole('button', { name: 'Close anyway' }).click();
    await expect.poll(hasExited).toBe(true);
  }),
);

for (const isTyped of [false, true]) {
  test(
    `a close asked while a switch waits for the same note ${isTyped ? 'gives way to its question, and says so' : 'closes after it'}`,
    withFixture(async (fixture) => {
      const { window: page, second, switchTo } = fixture;
      const { hasExited } = watchExit(fixture);
      const gate = await startCreation(fixture);
      const typed = isTyped ? await SURFACES['New project'](fixture) : null;
      await switchTo(second);
      await expect(page.locator('.toast')).toContainText('Conception not changed yet');
      await leaveBy(fixture, 'close');
      await expect(withoutWaiting(page, 'Close')).toBeVisible();
      await gate.releaseWithOriginal(0);
      if (typed) {
        await expect(typed.question).toBeVisible();
        await expect(
          page.locator('.toast', { hasText: 'Not closing: answer the question on screen first.' }),
        ).toBeVisible();
        await answer(typed, typed.cancel);
        await typed.isTyped();
        expect(hasExited()).toBe(false);
      } else await expect.poll(hasExited).toBe(true);
    }),
  );
}

test(
  'a hidden window comes back to ask',
  withFixture(async (fixture) => {
    const { app } = fixture;
    const typed = await SURFACES['New project'](fixture);
    const isVisible = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    expect(await isVisible()).toBe(false);
    await leaveBy(fixture, 'close');
    await expect.poll(isVisible).toBe(true);
    await expect(typed.question).toBeVisible();
  }),
);

test(
  'Quit chosen while it is asked whether to wait leaves one question',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    await startCreation(fixture);
    await sendMenu(app, 'request-quit');
    await quitQuestion(page).getByRole('button', { name: 'Quit', exact: true }).click();
    await expect(withoutWaiting(page, 'Quit')).toBeVisible();
    await sendMenu(app, 'request-quit');
    await wait(page);
    await expect(quitQuestion(page)).toHaveCount(0);
    await expect(withoutWaiting(page, 'Quit')).toBeVisible();
  }),
);

test(
  'File → Quit asks nothing twice',
  withFixture(async (fixture) => {
    const { app, window: page } = fixture;
    const { hasExited } = watchExit(fixture);
    const isRunning = await startTerminal(fixture);
    const typed = await SURFACES['New project'](fixture);
    await sendMenu(app, 'request-quit');
    await quitQuestion(page).getByRole('button', { name: 'Quit', exact: true }).click();
    await answer(typed, typed.discard);
    await expect.poll(hasExited).toBe(true);
    expect(isRunning()).toBe(false);
  }),
);

test(
  'a quit that the page refused stops no terminal, and a later one works',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const { hasExited } = watchExit(fixture);
    const isRunning = await startTerminal(fixture);
    const typed = await SURFACES['New project'](fixture);
    for (const _round of [1, 2]) {
      await leaveBy(fixture, 'quit');
      await expect(typed.question).toBeVisible();
      // Longer than the grace that a terminal gets when it is stopped.
      await page.waitForTimeout(1500);
      expect(isRunning()).toBe(true);
      await answer(typed, typed.cancel);
    }
    await leaveBy(fixture, 'quit');
    await answer(typed, typed.discard);
    await expect.poll(hasExited).toBe(true);
    expect(isRunning()).toBe(false);
  }),
);

for (const [first, second] of [
  ['close', 'close'],
  ['close', 'reload'],
  ['reload', 'reload'],
  ['reload', 'close'],
] as const) {
  test(
    `a ${second} asked while the question of a ${first} is on screen changes nothing`,
    withFixture(async (fixture) => {
      const { window: page } = fixture;
      const { hasExited } = watchExit(fixture);
      const loads = await watchLoads(fixture);
      const typed = await SURFACES['New project'](fixture);
      await leaveBy(fixture, first);
      await expect(typed.question).toBeVisible();
      await leaveBy(fixture, second);
      await wait(page);
      await expect(typed.question).toHaveCount(1);
      await answer(typed, typed.cancel);
      await wait(page);
      await expect(typed.question).toHaveCount(0);
      await typed.isTyped();
      expect(await loads()).toBe(0);

      await leaveBy(fixture, first);
      await expect(typed.question).toBeVisible();
      await leaveBy(fixture, second);
      await wait(page);
      await answer(typed, typed.discard);
      if (first === 'close') await expect.poll(hasExited).toBe(true);
      else {
        await expectReloaded(page, loads);
        await wait(page);
        expect(hasExited()).toBe(false);
      }
    }),
  );
}

test(
  'a close asked while a note asks its own question leaves that question alone',
  withFixture(async (fixture) => {
    const { window: page } = fixture;
    const { hasExited } = watchExit(fixture);
    const typed = await SURFACES['an MDX note'](fixture);
    await page.locator('.mdx-modal .modal-head button[aria-label="Close"]').click();
    await expect(typed.question).toBeVisible();
    await leaveBy(fixture, 'close');
    await wait(page);
    await answer(typed, typed.discard);
    await expect(windows(page)).toHaveCount(0);
    await wait(page);
    expect(hasExited()).toBe(false);
  }),
);

test(
  'closing during a switch of conception, whose questions are answered, asks nothing',
  withFixture(async (fixture) => {
    const { hasExited } = watchExit(fixture);
    const typed = await SURFACES['New project'](fixture);
    await startChange(fixture, 'the folder picker');
    await answer(typed, typed.discard);
    await leaveBy(fixture, 'close');
    await expect.poll(hasExited).toBe(true);
  }),
);

/** Runs in main: type, be refused, then freeze the page and close again. */
const FREEZE_AND_CLOSE = `
const { app } = require('electron');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.once('browser-window-created', (_event, window) => {
  const page = window.webContents;
  const until = async (selector) => {
    while (!(await page.executeJavaScript('!!document.querySelector(' + JSON.stringify(selector) + ')')))
      await wait(50);
  };
  page.once('did-finish-load', async () => {
    await until('article.row');
    page.send('menu-command', 'new-project');
    await until('.new-project-modal input');
    await page.executeJavaScript('document.querySelector(".new-project-modal input").focus()', true);
    await page.insertText('typed');
    window.close();
    await until('[role="alertdialog"]');
    console.log('asked');
    page.executeJavaScript('for (;;);').catch(() => undefined);
    await wait(200);
    window.close();
  });
});
`;

test(
  'a page that freezes with its question on screen does not hold the window',
  withFixture(async ({ app, userDataDir }) => {
    await closeApp(app);
    const script = join(userDataDir, 'freeze-and-close.cjs');
    await writeFile(script, FREEZE_AND_CLOSE);
    // Not by Playwright: Chromium waits for ever for a page that has a debugger.
    const frozen = spawn(electronPath as unknown as string, ['-r', script, '.', '--no-sandbox'], {
      cwd: join(__dirname, '..'),
      env: { ...process.env, XDG_CONFIG_HOME: userDataDir, CONDASH_FORCE_PROD: '1' },
    });
    try {
      let output = '';
      frozen.stdout.on('data', (chunk) => (output += chunk));
      await expect.poll(() => frozen.exitCode, { timeout: 20_000 }).toBe(0);
      expect(output).toContain('asked');
    } finally {
      frozen.kill('SIGKILL');
    }
  }),
);

test(
  'a page that crashed with unsaved text loads again by itself, and the window closes',
  withFixture(async (fixture) => {
    const { app } = fixture;
    const { hasExited } = watchExit(fixture);
    const isRunning = await startTerminal(fixture);
    const loads = await watchLoads(fixture);
    await SURFACES['New project'](fixture);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(),
    );
    await expect.poll(loads).toBe(1);
    expect(isRunning()).toBe(true);
    await leaveBy(fixture, 'close');
    await expect.poll(hasExited).toBe(true);
  }),
);

for (const way of ['close', 'quit'] as const) {
  test(
    `a page that crashed before it answered a ${way} takes a later reload for a reload`,
    withFixture(async (fixture) => {
      const { app, window: page } = fixture;
      const { hasExited } = watchExit(fixture);
      const loads = await watchLoads(fixture);
      await SURFACES['New project'](fixture);
      const isFrozen = page.waitForEvent('console', (message) => message.text() === 'frozen');
      page.evaluate('console.log("frozen"); for (;;);').catch(() => undefined);
      await isFrozen;
      await app.evaluate(({ BrowserWindow }) => {
        const [window] = BrowserWindow.getAllWindows();
        const probe = globalThis as { leaving?: string[] };
        probe.leaving = [];
        window.once('close', () => probe.leaving!.push('asked'));
        window.webContents.once('will-prevent-unload', () => probe.leaving!.push('answered'));
      });
      await leaveBy(fixture, way);
      const leaving = await app.evaluate(async ({ BrowserWindow }) => {
        // Long enough for an answer, if the page could give one.
        await new Promise((resolve) => setTimeout(resolve, 300));
        const beforeCrash = [...(globalThis as { leaving?: string[] }).leaving!];
        BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer();
        return beforeCrash;
      });
      expect(leaving).toEqual(['asked']);
      await expect.poll(loads).toBe(1);
      // From main: Playwright has lost the page that crashed.
      const inPage = (script: string) =>
        app.evaluate(
          ({ BrowserWindow }, code) =>
            BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code, true),
          script,
        );
      const has = (selector: string) => () => inPage(`!!document.querySelector('${selector}')`);
      await expect.poll(has('article.row')).toBe(true);
      await sendMenu(app, 'new-project');
      await expect.poll(has('.new-project-modal input')).toBe(true);
      await inPage(`document.querySelector('.new-project-modal input').focus()`);
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.insertText('typed'),
      );
      await leaveBy(fixture, 'reload');
      await expect.poll(has('[role="alertdialog"]')).toBe(true);
      await inPage(`[...document.querySelectorAll('[role="alertdialog"] button')]
        .find((button) => button.textContent.trim() === 'Discard changes').click()`);
      await expect.poll(loads).toBe(2);
      expect(hasExited()).toBe(false);
    }),
  );
}

for (const state of ['nothing unsaved', 'unsaved text', 'a question on screen'] as const) {
  test(
    `the signal that ends a session is obeyed with ${state}`,
    withFixture(async (fixture) => {
      const { app } = fixture;
      const { hasExited } = watchExit(fixture);
      const isRunning = await startTerminal(fixture);
      const typed = state === 'nothing unsaved' ? null : await SURFACES['New project'](fixture);
      if (typed && state === 'a question on screen') {
        await leaveBy(fixture, 'close');
        await expect(typed.question).toBeVisible();
      }
      // A window that is slow to go can stop its terminals before the quit has to.
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.removeAllListeners('destroyed');
      });
      app.process().kill('SIGTERM');
      await expect.poll(hasExited).toBe(true);
      expect(isRunning()).toBe(false);
    }),
  );
}

test(
  'the page of a preview reloads without a question',
  withFixture(async (fixture) => {
    const { app, window: page, conceptionDir } = fixture;
    await writeFile(join(conceptionDir, 'resources', 'page.html'), '<p>Preview</p>');
    const typed = await SURFACES['a new step'](fixture);
    await sendMenu(app, 'show-resources');
    await openCard(page, 'page.html');
    await expect(page.locator('.html-modal .html-webview')).toBeVisible();
    const reloadPreview = () =>
      app.evaluate(async ({ webContents }) => {
        const guest = webContents.getAllWebContents().find((one) => one.getType() === 'webview')!;
        const isLoaded = new Promise((resolve) => guest.once('did-finish-load', () => resolve(1)));
        guest.reload();
        await isLoaded;
      });
    await reloadPreview();
    await wait(page);
    await expect(typed.question).toHaveCount(0);
    // The text is still there to be asked about.
    await leaveBy(fixture, 'close');
    await expect(typed.question).toBeVisible();
  }),
);
