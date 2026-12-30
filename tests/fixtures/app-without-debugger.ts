import electronPath from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const repoRoot = resolve(__dirname, '..', '..');

/** Runs in main: evaluate what the test sends, and tell when the page is loaded. */
const ANSWER_THE_TEST = `
const electron = require('electron');
process.on('message', async ({ id, code, argument }) => {
  try {
    process.send({ id, value: await eval('(' + code + ')')(electron, argument) });
  } catch (error) {
    process.send({ id, error: String(error) });
  }
});
electron.app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', () => process.send({ isLoaded: true }));
});
`;

export interface AppWithoutDebugger {
  process: ChildProcess;
  /** Kill it if it still runs, and wait for its end. */
  end: () => Promise<void>;
  /** Run a function in main, as `app.evaluate` of Playwright does. */
  evaluate: <Argument, Result>(
    run: (electron: typeof Electron.CrossProcessExports, argument: Argument) => Result,
    argument?: Argument,
  ) => Promise<Awaited<Result>>;
  /** Run a script in the page, with the rights of a click. It waits while the page is busy. */
  inPage: <Result>(script: string) => Promise<Result>;
}

/**
 * Start condash without Playwright. Chromium gives up on a page that is slow to answer a
 * close or a reload, except when a debugger is attached to it, as Playwright's is: what
 * depends on that can only be seen here. The caller calls `end`.
 *
 * @param userDataDir Where the settings are, as `bootApp` wrote them.
 */
export async function startWithoutDebugger(userDataDir: string): Promise<AppWithoutDebugger> {
  const script = join(userDataDir, 'answer-the-test.cjs');
  await writeFile(script, ANSWER_THE_TEST);
  const child = spawn(electronPath as unknown as string, ['-r', script, '.', '--no-sandbox'], {
    cwd: repoRoot,
    env: { ...process.env, XDG_CONFIG_HOME: userDataDir, CONDASH_FORCE_PROD: '1' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const waiting = new Map<
    number,
    { resolve: (value: never) => void; reject: (e: Error) => void }
  >();
  const isLoaded = new Promise<void>((resolveLoaded, rejectLoaded) => {
    child.once('exit', () => {
      rejectLoaded(new Error('condash ended before its page was loaded'));
      for (const { reject } of waiting.values()) reject(new Error('condash has ended'));
    });
    child.on(
      'message',
      (message: { isLoaded?: true; id: number; value: never; error?: string }) => {
        if (message.isLoaded) return resolveLoaded();
        const call = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) call?.reject(new Error(message.error));
        else call?.resolve(message.value);
      },
    );
  });
  const hasEnded = new Promise<void>((resolveEnd) => child.once('exit', () => resolveEnd()));
  let calls = 0;
  const evaluate: AppWithoutDebugger['evaluate'] = (run, argument) =>
    new Promise((resolveCall, reject) => {
      const id = ++calls;
      waiting.set(id, { resolve: resolveCall as (value: never) => void, reject });
      child.send({ id, code: run.toString(), argument }, (error) => error && reject(error));
    });
  await isLoaded;
  return {
    process: child,
    end: () => {
      child.kill('SIGKILL');
      return hasEnded;
    },
    evaluate,
    inPage: (script) =>
      evaluate(
        ({ BrowserWindow }, code) =>
          BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code, true),
        script,
      ),
  };
}
