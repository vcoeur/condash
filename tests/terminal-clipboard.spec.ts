import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openCodeRun, runRepoDir, seedCodeRun } from './fixtures/code-run';
import { bootApp, type BootedApp } from './fixtures/electron-app';

/** Prints what the test types, up to a BEL, and logs what the terminal answers:
 *  an OSC 52 answer also ends with a BEL. */
const PROGRAM = `stty -echo -icanon
: > answers
echo READY
while IFS= read -r -d $'\\a' input; do
  case $input in
    $'\\e]52;'*) printf '%s\\n' "\${input#*]}" >> answers ;;
    *) printf "$input" ;;
  esac
done
`;

const SECRET = 'the clipboard of the user';

async function boot(): Promise<BootedApp> {
  return bootApp({
    globalConfig: {
      layout: { working: 'code', projects: true, terminal: true },
      terminal: { shell: '/bin/bash', memory: { enabled: false, appScope: { enabled: false } } },
    },
    prepare: (root) => seedCodeRun(root, PROGRAM),
  });
}

/** Start the program in a terminal tab or in a run of the Code pane. */
async function start(booted: BootedApp, surface: 'tab' | 'run'): Promise<string> {
  const { window } = booted;
  await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  const id =
    surface === 'run'
      ? await openCodeRun(window)
      : await window.evaluate(
          async (cwd) =>
            (await window.condash.termSpawn({ side: 'my', command: `cd '${cwd}'; . ./program.sh` }))
              .id,
          runRepoDir(booted.conceptionDir),
        );
  await expect.poll(() => shownText(window, id)).toContain('READY');
  return id;
}

const shownText = (window: Page, id: string): Promise<string> =>
  window.evaluate((sid) => {
    const buffer = window.__condashXterms?.get(sid)?.buffer.active;
    return Array.from({ length: buffer?.length ?? 0 }, (_, row) =>
      buffer!.getLine(row)!.translateToString(true),
    ).join('\n');
  }, id);

for (const surface of ['tab', 'run'] as const) {
  test(`a program writes the clipboard but never reads it — ${surface}`, async () => {
    const booted = await boot();
    const { app, window } = booted;
    try {
      const id = await start(booted, surface);
      const type = (text: string): Promise<void> =>
        window.evaluate(([sid, data]) => window.condash.termWrite(sid, data), [id, text]);
      const send = (selection: string, data: string): Promise<void> =>
        type(`\\033]52;${selection};${data}\\007\x07`);
      const clipboardText = (): Promise<string> =>
        app.evaluate(({ clipboard }) => clipboard.readText());
      const answers = async (): Promise<string[]> =>
        (await readFile(join(runRepoDir(booted.conceptionDir), 'answers'), 'utf8'))
          .split('\n')
          .slice(0, -1);

      await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), SECRET);
      const expected: string[] = [];
      for (const selection of ['c', 'p', '', 's', 'x']) {
        await send(selection, '?');
        expected.push(`52;${selection};`);
        await expect.poll(answers).toEqual(expected);
      }

      const base64 = (text: string): string => Buffer.from(text).toString('base64');
      for (const [selection, data] of [
        ['s', base64('refused')],
        ['x', base64('refused')],
        ['c', '*invalid*'],
        ['c', ''],
      ]) {
        await send(selection, data);
        // xterm handles requests in order: once this one is answered, the write is over.
        await send('c', '?');
        expected.push('52;c;');
        await expect.poll(answers).toEqual(expected);
        expect(await clipboardText()).toBe(SECRET);
      }

      for (const selection of ['c', 'p', '']) {
        await send(selection, base64(`écrit par "${selection}"`));
        await expect.poll(clipboardText).toBe(`écrit par "${selection}"`);
      }

      await app.evaluate(({ clipboard }) => clipboard.writeText('PASTED BY THE USER'));
      await window.evaluate((sid) => window.__condashXterms!.get(sid)!.focus(), id);
      await window.keyboard.press('Control+v');
      // A paste ends without a BEL, on which the program waits.
      await expect
        .poll(async () => {
          await type('\x07');
          return shownText(window, id);
        })
        .toContain('PASTED BY THE USER');
    } finally {
      await booted.cleanup();
    }
  });
}
