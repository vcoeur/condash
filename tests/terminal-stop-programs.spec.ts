import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, type BootedApp } from './fixtures/electron-app';

/** A closed tab and a quit leave no program that they started, except one that the user
 *  detached, and a program that ends cleanly at a SIGTERM gets the time to do it. Every
 *  program sleeps for a number of seconds that ends with MARKER, which no other run has:
 *  what a failed test left is found by it, and ended. */

const GLOBAL_CONFIG = { terminal: { shell: '/bin/sh', memory: { enabled: false } } };

const MARKER = String(randomInt(100_000_000, 1_000_000_000));

/** A duration that carries the marker of this run, such as `612.123456789`. */
function seconds(whole: number): string {
  return `${whole}.${MARKER}`;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** End every process whose command line carries the marker. */
function endPrograms(): void {
  try {
    execFileSync('pkill', ['-KILL', '-f', `\\.${MARKER}`]);
  } catch {
    // pkill fails when it finds nothing.
  }
}

// A test that runs into its time limit skips its own cleanup.
test.afterEach(endPrograms);

/** The process ids that the programs of a terminal printed, as `name=pid.`. */
async function readPids(page: Page, id: string): Promise<Record<string, number>> {
  const output = await page.evaluate(
    async (sid) => (await window.condash.termAttach(sid))?.output,
    id,
  );
  const printed = [...(output ?? '').matchAll(/(\w+)=(\d+)\./g)];
  return Object.fromEntries(printed.map(([, name, pid]) => [name, Number(pid)]));
}

async function waitForPids(
  page: Page,
  id: string,
  names: readonly string[],
): Promise<Record<string, number>> {
  await expect
    .poll(async () => Object.keys(await readPids(page, id)).sort())
    .toEqual([...names].sort());
  return readPids(page, id);
}

async function withApp(
  options: Parameters<typeof bootApp>[0],
  run: (booted: BootedApp) => Promise<void>,
): Promise<void> {
  const booted = await bootApp({ globalConfig: GLOBAL_CONFIG, ...options });
  try {
    await run(booted);
  } finally {
    // Before the app: a program that is left holds an output of the app open, and
    // Playwright waits for it to close.
    endPrograms();
    await booted.cleanup();
  }
}

/** A program as a server often is: a SIGTERM makes it clean up and end, and a SIGHUP, for
 *  which it has no handler, ends it at once. Arguments: its duration, the file it writes
 *  when it cleans up. Start it with `exec`: below a shell that ends at the SIGTERM, it can
 *  get a SIGHUP from the system, which hangs up a terminal whose first program ends. */
const CLEAN_AT_SIGTERM = `trap 'echo cleaned > "$2"; exit 0' TERM\necho "main=$$."\nsleep "$1" &\nwait\n`;

async function writeRepositorySettings(
  root: string,
  repository: { run: string; force_stop?: string },
): Promise<void> {
  await writeFile(
    join(root, '.condash', 'settings.json'),
    JSON.stringify({ workspace_path: root, repositories: [{ name: '.', ...repository }] }),
  );
}

test('a quit waits for a slow force_stop, then ends a program that ignores the signals', async () => {
  await withApp(
    {
      prepare: async (root) => {
        // In a script: the pid must not be expanded before the program runs.
        await writeFile(
          join(root, 'deaf.sh'),
          `trap '' HUP TERM\necho "main=$$."\nexec sleep ${seconds(612)}\n`,
        );
        await writeRepositorySettings(root, { run: '/bin/sh ./deaf.sh', force_stop: 'sleep 2' });
      },
    },
    async ({ app, window: page }) => {
      const { id } = await page.evaluate(() =>
        window.condash.termSpawn({ side: 'code', repo: '.' }),
      );
      const pids = await waitForPids(page, id, ['main']);
      const hasExited = new Promise<void>((resolve) => app.process().once('exit', resolve));
      // Later: an app that is gone answers nothing.
      await app.evaluate(({ app: electronApp }) => void setTimeout(() => electronApp.quit()));
      await hasExited;
      await expect.poll(() => isAlive(pids.main)).toBe(false);
    },
  );
});

test('closing a tab lets a program that handles SIGTERM end by itself', async () => {
  await withApp(
    { prepare: (root) => writeFile(join(root, 'clean.sh'), CLEAN_AT_SIGTERM) },
    async ({ window: page, conceptionDir }) => {
      const cleaned = join(conceptionDir, 'cleaned');
      const { id } = await page.evaluate(
        (command) => window.condash.termSpawn({ side: 'my', command }),
        `exec /bin/sh ${join(conceptionDir, 'clean.sh')} ${seconds(631)} ${cleaned}`,
      );
      const pids = await waitForPids(page, id, ['main']);
      await page.evaluate((sid) => window.condash.termClose(sid), id);
      await expect.poll(() => isAlive(pids.main)).toBe(false);
      expect(existsSync(cleaned)).toBe(true);
    },
  );
});

test('a Stop lets a run that handles SIGTERM end by itself', async () => {
  await withApp(
    {
      prepare: async (root) => {
        await writeFile(join(root, 'clean.sh'), CLEAN_AT_SIGTERM);
        await writeRepositorySettings(root, {
          run: `exec /bin/sh ./clean.sh ${seconds(632)} ${join(root, 'cleaned')}`,
        });
      },
    },
    async ({ window: page, conceptionDir }) => {
      const { id } = await page.evaluate(() =>
        window.condash.termSpawn({ side: 'code', repo: '.' }),
      );
      const pids = await waitForPids(page, id, ['main']);
      // What the Stop button of a run does.
      await page.evaluate((sid) => window.condash.termClose(sid), id);
      await expect.poll(() => isAlive(pids.main)).toBe(false);
      expect(existsSync(join(conceptionDir, 'cleaned'))).toBe(true);
    },
  );
});

test('closing a tab ends a program that ignores the signals, when its parent ends first', async () => {
  await withApp({}, async ({ window: page }) => {
    const { id } = await page.evaluate(
      (command) => window.condash.termSpawn({ side: 'my', command }),
      `(trap '' HUP TERM; exec sleep ${seconds(614)}) & echo "child=$!."; wait`,
    );
    const pids = await waitForPids(page, id, ['child']);
    await page.evaluate((sid) => window.condash.termClose(sid), id);
    await expect.poll(() => isAlive(pids.child)).toBe(false);
  });
});

test('closing a tab ends the background job of its shell, and leaves what was detached', async () => {
  await withApp({}, async ({ window: page }) => {
    const { id } = await page.evaluate(
      (command) => window.condash.termSpawn({ side: 'my', command }),
      'exec /bin/bash --norc --noprofile -i',
    );
    const lines = [
      `sleep ${seconds(621)} & echo "job=$!."`,
      `nohup sleep ${seconds(622)} >/dev/null 2>&1 & echo "nohup=$!."`,
      `sleep ${seconds(623)} & echo "disowned=$!."; disown`,
      `setsid sh -c 'echo "setsid=$$."; exec sleep ${seconds(624)}' &`,
    ];
    for (const line of lines) {
      await page.evaluate(([sid, text]) => window.condash.termWrite(sid, text), [id, `${line}\n`]);
    }
    const detached = ['nohup', 'disowned', 'setsid'];
    const pids = await waitForPids(page, id, ['job', ...detached]);
    expect(Object.values(pids).every(isAlive)).toBe(true);
    await page.evaluate((sid) => window.condash.termClose(sid), id);
    await expect.poll(() => isAlive(pids.job)).toBe(false);
    expect(
      Object.keys(pids)
        .filter((name) => isAlive(pids[name]))
        .sort(),
    ).toEqual([...detached].sort());
  });
});
