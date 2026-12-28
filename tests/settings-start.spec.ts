import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import electronPath from 'electron';
import { closeApp, SOFTWARE_WEBGL_SWITCHES } from './fixtures/electron-app';
import { withFixture } from './fixtures/unsaved-windows';

/** The start of the app on a settings.json that it cannot use, and beside another condash. */

const repoRoot = resolve(__dirname, '..');
const BROKEN = '{ "theme": "dark", "agents": oops';

/** Answers the native question, which no test can click, and writes down what it said. */
const DIALOG_STUB = `
const { dialog } = require('electron');
const { appendFileSync } = require('node:fs');
dialog.showMessageBox = async (question) => {
  appendFileSync(process.env.TEST_QUESTIONS, JSON.stringify(question) + '\\n');
  const response = question.buttons.indexOf(process.env.TEST_ANSWER);
  return { response, checkboxChecked: false };
};
`;

interface Start {
  /** The folder of settings.json. */
  folder: string;
  path: string;
  launch: (answer: string) => Promise<ElectronApplication>;
  /** Start an app that quits by itself, too soon for Playwright. Fails on an exit code. */
  runAndQuit: () => Promise<void>;
  questions: () => Promise<{ detail: string; buttons: string[] }[]>;
}

const withStart = (run: (start: Start) => Promise<void>) => async (): Promise<void> => {
  const home = await mkdtemp(join(tmpdir(), 'condash-test-start-'));
  const folder = join(home, 'condash');
  await mkdir(folder);
  const stub = join(home, 'stub.cjs');
  const questionsPath = join(home, 'questions');
  await writeFile(stub, DIALOG_STUB);
  await writeFile(questionsPath, '');
  const args = [...SOFTWARE_WEBGL_SWITCHES, '-r', stub, '.', '--no-sandbox'];
  const envFor = (answer: string): Record<string, string> => {
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      HOME: home,
      XDG_CONFIG_HOME: home,
      CONDASH_FORCE_PROD: '1',
      TEST_ANSWER: answer,
      TEST_QUESTIONS: questionsPath,
    };
    delete env.CONDASH_CONCEPTION_PATH;
    return env;
  };
  let app: ElectronApplication | undefined;
  try {
    await run({
      folder,
      path: join(folder, 'settings.json'),
      launch: async (answer) => {
        app = await electron.launch({ args, cwd: repoRoot, env: envFor(answer) });
        return app;
      },
      runAndQuit: async () => {
        // Outside Electron, its package is the path of its program.
        await promisify(execFile)(electronPath as unknown as string, args, {
          cwd: repoRoot,
          env: envFor('Quit'),
          timeout: 20_000,
        });
      },
      questions: async () =>
        (await readFile(questionsPath, 'utf8'))
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
    });
  } finally {
    if (app) await closeApp(app).catch(() => undefined);
    await chmod(folder, 0o700);
    await rm(home, { recursive: true, force: true });
  }
};

test(
  'a broken settings.json: Quit ends the app and touches nothing',
  withStart(async ({ folder, path, runAndQuit, questions }) => {
    await writeFile(path, BROKEN);
    const before = await stat(path);
    await runAndQuit();
    expect(await readFile(path, 'utf8')).toBe(BROKEN);
    expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
    expect((await readdir(folder)).filter((name) => name.startsWith('settings'))).toEqual([
      'settings.json',
    ]);
    const [question, ...others] = await questions();
    expect(others).toEqual([]);
    expect(question.detail).toContain(path);
    expect(question.detail).toContain('The file is broken: invalid JSON');
    expect(question.buttons).toEqual(['Start with the defaults', 'Quit']);
  }),
);

const UNUSABLE: Record<string, (path: string) => Promise<void>> = {
  'that is broken': (path) => writeFile(path, BROKEN),
  'that it may not read': async (path) => {
    await writeFile(path, '{"theme":"dark"}');
    await chmod(path, 0o000);
  },
};
for (const [name, prepare] of Object.entries(UNUSABLE)) {
  test(
    `a settings.json ${name}: the app opens on the defaults, and keeps the file`,
    withStart(async ({ folder, path, launch, questions }) => {
      await prepare(path);
      const { size } = await stat(path);
      const app = await launch('Start with the defaults');
      const page = await app.firstWindow();
      await expect(page.locator('.app')).toBeVisible();
      const [question, ...others] = await questions();
      expect(others).toEqual([]);
      const kept = /settings\.json\.corrupt-\d+/.exec(question.detail)![0];
      expect((await stat(join(folder, kept))).size).toBe(size);
    }),
  );
}

test(
  'a settings.json neither readable nor renamable: the app says so, and quits',
  withStart(async ({ folder, path, runAndQuit, questions }) => {
    await writeFile(path, '{}');
    await chmod(path, 0o000);
    await chmod(folder, 0o500);
    await runAndQuit();
    const [question] = await questions();
    expect(question.buttons).toEqual(['Try again', 'Quit']);
    expect(question.detail).toContain('It cannot be renamed either');
  }),
);

test(
  'two condash at once: each keeps what the other saves',
  withFixture(async ({ window: page, userDataDir, conceptionDir }) => {
    const path = join(userDataDir, 'condash', 'settings.json');
    const saved = async () => JSON.parse(await readFile(path, 'utf8'));
    const before = await readFile(path, 'utf8');
    const other = await electron.launch({
      args: [...SOFTWARE_WEBGL_SWITCHES, '.', '--no-sandbox'],
      cwd: repoRoot,
      env: {
        ...(process.env as Record<string, string>),
        XDG_CONFIG_HOME: userDataDir,
        CONDASH_FORCE_PROD: '1',
      },
    });
    try {
      const otherPage = await other.firstWindow();
      await expect(otherPage.locator('.app')).toBeVisible();
      expect(await readFile(path, 'utf8')).toBe(before);

      await page.evaluate(() => window.condash.setTheme('dark'));
      await otherPage.evaluate(() => window.condash.setSelectedBranches(['one']));
      await page.evaluate(() => window.condash.setWelcomeInitShown(true));
      expect(await saved()).toMatchObject({
        lastConceptionPath: conceptionDir,
        theme: 'dark',
        selectedBranches: ['one'],
        welcome: { dismissed: true, initShown: true },
      });
    } finally {
      await closeApp(other);
    }
  }),
);
