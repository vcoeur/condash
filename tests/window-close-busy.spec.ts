import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startWithoutDebugger, type AppWithoutDebugger } from './fixtures/app-without-debugger';
import { closeApp } from './fixtures/electron-app';
import { withFixture } from './fixtures/unsaved-windows';

/** A page that is busy when it is asked to leave keeps its unsaved text, however long it
 *  takes to answer, and only the user can stop waiting for it. */

type Way = 'close' | 'reload' | 'quit';

/** Run a test in an app that no debugger watches. */
const withBusyFixture = (
  run: (app: AppWithoutDebugger, conceptionDir: string) => Promise<void>,
): (() => Promise<void>) =>
  withFixture(async ({ app: watched, userDataDir, conceptionDir }) => {
    await closeApp(watched);
    const app = await startWithoutDebugger(userDataDir);
    try {
      await app.evaluate(({ BrowserWindow, dialog }) => {
        const probe = globalThis as unknown as Probe;
        Object.assign(probe, { loads: 0, questions: [], dismissed: 0 });
        BrowserWindow.getAllWindows()[0].webContents.on('did-finish-load', () => probe.loads++);
        dialog.showMessageBox = ((_window: unknown, question: Electron.MessageBoxOptions) => {
          probe.questions.push(question.buttons!);
          return new Promise((resolve) => {
            probe.answer = (response) => resolve({ response });
            question.signal!.addEventListener('abort', () => {
              probe.dismissed++;
              resolve({ response: question.cancelId });
            });
          });
        }) as typeof dialog.showMessageBox;
      });
      await waitFor(app, 'article.row');
      await run(app, conceptionDir);
    } finally {
      await app.end();
    }
  });

interface Probe {
  loads: number;
  /** The buttons of each question that main has asked. */
  questions: string[][];
  /** How many of them went away without an answer. */
  dismissed: number;
  answer: (response: number) => void;
}

const readProbe = ({ evaluate }: AppWithoutDebugger) =>
  evaluate(() => {
    const { loads, questions, dismissed } = globalThis as unknown as Probe;
    return { loads, questions, dismissed };
  });

const answerMain = ({ evaluate }: AppWithoutDebugger, response: number): Promise<void> =>
  evaluate((_electron, button) => (globalThis as unknown as Probe).answer(button), response);

const waitFor = ({ inPage }: AppWithoutDebugger, selector: string): Promise<void> =>
  expect.poll(() => inPage(`!!document.querySelector(${JSON.stringify(selector)})`)).toBe(true);

const click = ({ inPage }: AppWithoutDebugger, selector: string, text = ''): Promise<void> =>
  inPage(`void [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((one) => one.textContent.includes(${JSON.stringify(text)})).click()`);

async function typeIn(app: AppWithoutDebugger, selector: string): Promise<void> {
  await waitFor(app, selector);
  await app.inPage(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.insertText('typed text'),
  );
}

/** Types a text in a new project, and resolves to a script that reads it. */
async function typeInForm(app: AppWithoutDebugger): Promise<string> {
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('menu-command', 'new-project'),
  );
  await typeIn(app, '.new-project-modal input');
  return 'document.querySelector(".new-project-modal input")?.value';
}

/** Types a text in a note, and resolves to a script that reads it. */
async function typeInNote(app: AppWithoutDebugger): Promise<string> {
  await waitFor(app, '.resources-card');
  await click(app, '.resources-card-body', 'curlew.md');
  await waitFor(app, '.note-modal .seg-item[aria-pressed="false"]');
  await click(app, '.note-modal .seg-item[aria-pressed="false"]');
  await typeIn(app, '.note-modal .cm-content');
  return 'document.querySelector(".note-modal .cm-content")?.textContent';
}

/** Make every save of a note fail from now on. */
const refuseSaves = ({ evaluate }: AppWithoutDebugger): Promise<void> =>
  evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('saveNote');
    ipcMain.handle('saveNote', async () => {
      throw new Error('EACCES: permission denied, open');
    });
  });

/** Ask it as the user or the system does, while the page is busy for some time more. */
const leaveWhileBusy = ({ evaluate }: AppWithoutDebugger, way: Way, busyMs: number) =>
  evaluate(
    async ({ app, BrowserWindow, Menu }, asked) => {
      const [window] = BrowserWindow.getAllWindows();
      const head = 50;
      if (asked.busyMs > 0) {
        await window.webContents.executeJavaScript(`setTimeout(() => {
          const end = Date.now() + ${asked.busyMs + head};
          while (Date.now() < end);
        }); 0`);
        await new Promise((resolve) => setTimeout(resolve, head));
      }
      // Later: an app that is gone answers nothing.
      setTimeout(() => {
        if (asked.way === 'quit') app.quit();
        else if (asked.way === 'close') window.close();
        else {
          const view = Menu.getApplicationMenu()!.items.find((item) => item.label === 'View')!;
          const reload = view.submenu!.items.find((item) => item.label === 'Reload window')!;
          reload.click(undefined, window, window.webContents);
        }
      });
    },
    { way, busyMs },
  );

const FOR_EVER = 1e9;
const QUESTION = '[role="alertdialog"]';
/** In the red bar of a note, for which nothing asks. */
const DISCARD = '.note-strip--failed [data-tone="danger"]';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function cancelQuestion(app: AppWithoutDebugger): Promise<void> {
  await click(app, `${QUESTION} button`, 'Cancel');
  await expect.poll(() => app.inPage(`!document.querySelector('${QUESTION}')`)).toBe(true);
}

const expectEnded = ({ process }: AppWithoutDebugger): Promise<void> =>
  expect.poll(() => process.exitCode, { timeout: 5000 }).toBe(0);

for (const way of ['close', 'quit', 'reload'] as const) {
  const expectLeft = async (app: AppWithoutDebugger): Promise<void> => {
    if (way === 'reload') await expect.poll(async () => (await readProbe(app)).loads).toBe(1);
    else await expectEnded(app);
  };

  test(
    `a ${way} asked while the page is busy keeps the text of a form`,
    withBusyFixture(async (app) => {
      const typed = await typeInForm(app);
      for (const busyMs of [0, 300, 600, 1000, 3000]) {
        await leaveWhileBusy(app, way, busyMs);
        await waitFor(app, QUESTION);
        expect(await app.inPage(typed), `busy for ${busyMs} ms`).toContain('typed text');
        await cancelQuestion(app);
      }
      expect(await readProbe(app)).toEqual({ loads: 0, questions: [], dismissed: 0 });

      await leaveWhileBusy(app, way, 1000);
      await waitFor(app, QUESTION);
      await click(app, `${QUESTION} button`, 'Discard changes');
      await expectLeft(app);
    }),
  );

  for (const busyMs of [0, 600, 3000]) {
    test(
      `a ${way} asked while the page is busy for ${busyMs} ms saves the text of a note first`,
      withBusyFixture(async (app, conceptionDir) => {
        await typeInNote(app);
        await leaveWhileBusy(app, way, busyMs);
        await expectLeft(app);
        expect(await readFile(join(conceptionDir, 'resources', 'curlew.md'), 'utf8')).toContain(
          'typed text',
        );
      }),
    );
  }

  test(
    `a ${way} asked while the page is busy keeps the text of a note that cannot be saved`,
    withBusyFixture(async (app) => {
      await refuseSaves(app);
      const typed = await typeInNote(app);
      for (const busyMs of [0, 300, 600, 1000, 3000]) {
        await leaveWhileBusy(app, way, busyMs);
        await waitFor(app, DISCARD);
        expect(await app.inPage(typed), `busy for ${busyMs} ms`).toContain('typed text');
      }
      expect(await readProbe(app)).toEqual({ loads: 0, questions: [], dismissed: 0 });

      await click(app, DISCARD);
      await expectLeft(app);
    }),
  );
}

for (const first of ['close', 'quit', 'reload'] as const) {
  for (const second of ['close', 'quit', 'reload'] as const) {
    test(
      `a ${second} asked after a ${first}, while the page is busy, loses no text`,
      withBusyFixture(async (app) => {
        const typed = await typeInForm(app);
        const askBoth = async (busyMs: number, laterMs: number): Promise<void> => {
          await leaveWhileBusy(app, first, busyMs);
          await sleep(laterMs);
          await leaveWhileBusy(app, second, 0);
          await waitFor(app, QUESTION);
          expect(await app.inPage(typed), `${laterMs} ms later`).toBe('typed text');
          expect((await readProbe(app)).loads).toBe(0);
        };
        await askBoth(1500, 0);
        await cancelQuestion(app);
        // Electron closes for a second request only when it comes some time after the first.
        await askBoth(3000, 1000);
        await click(app, `${QUESTION} button`, 'Discard changes');
        if (first === 'reload' && second === 'reload') {
          await expect.poll(async () => (await readProbe(app)).loads).toBe(1);
        } else await expectEnded(app);
      }),
    );
  }

  test(
    `a busy page with nothing unsaved ends at a ${first} then a close, without a question`,
    withBusyFixture(async (app) => {
      await leaveWhileBusy(app, first, 1500);
      await leaveWhileBusy(app, 'close', 0);
      await expectEnded(app);
    }),
  );
}

for (const [way, button] of [
  ['close', 'Close anyway'],
  ['quit', 'Quit anyway'],
] as const) {
  test(
    `a page frozen for good ends at a ${way} only when the user says so`,
    withBusyFixture(async (app) => {
      await typeInForm(app);
      const questions = async () => (await readProbe(app)).questions;
      await leaveWhileBusy(app, way, FOR_EVER);
      await expect.poll(questions, { timeout: 8000 }).toEqual([['Wait', button]]);
      await answerMain(app, 0);
      await leaveWhileBusy(app, 'close', 0);
      await expect.poll(questions, { timeout: 8000 }).toHaveLength(2);
      expect(app.process.exitCode).toBeNull();
      await answerMain(app, 1);
      await expectEnded(app);
    }),
  );
}

test(
  'a page that freezes with its question on screen can still be closed',
  withBusyFixture(async (app) => {
    await typeInForm(app);
    await leaveWhileBusy(app, 'close', 0);
    await waitFor(app, QUESTION);
    await leaveWhileBusy(app, 'close', FOR_EVER);
    await expect
      .poll(async () => (await readProbe(app)).questions, { timeout: 8000 })
      .toHaveLength(1);
    await answerMain(app, 1);
    await expectEnded(app);
  }),
);

test(
  'the question about a page that does not respond goes away when the page answers',
  withBusyFixture(async (app) => {
    const typed = await typeInForm(app);
    // The question comes after 5 s, and must be seen before the page answers.
    await leaveWhileBusy(app, 'close', 9000);
    await expect
      .poll(async () => (await readProbe(app)).questions, { timeout: 8000 })
      .toHaveLength(1);
    expect((await readProbe(app)).dismissed).toBe(0);
    await waitFor(app, QUESTION);
    expect((await readProbe(app)).dismissed).toBe(1);
    expect(await app.inPage(typed)).toBe('typed text');
  }),
);

test(
  'the signal that ends a session does not wait for a frozen page',
  withBusyFixture(async (app) => {
    await typeInForm(app);
    await leaveWhileBusy(app, 'close', FOR_EVER);
    app.process.kill('SIGTERM');
    await expectEnded(app);
    expect(app.process.signalCode).toBeNull();
  }),
);
