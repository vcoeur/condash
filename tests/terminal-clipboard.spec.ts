import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openCodeRun, runRepoDir, seedCodeRun, startCodeRun } from './fixtures/code-run';
import { bootApp, type BootedApp } from './fixtures/electron-app';

/** Logs every input up to a BEL, which also ends an OSC 52 answer, and prints
 *  what the test typed. */
const PROGRAM = `stty -echo -icanon
: > received
echo READY
while IFS= read -r -d $'\\a' input; do
  printf '%s\\n' "$input" >> received
  case $input in
    $'\\e'*) ;;
    *) printf "$input" ;;
  esac
done
`;

const base64 = (text: string | number[]): string => Buffer.from(text as string).toString('base64');
const osc52 = (selection: string, data: string): string => `\\033]52;${selection};${data}\\007`;

async function boot(): Promise<BootedApp> {
  const booted = await bootApp({
    globalConfig: {
      layout: { working: 'code', projects: true, terminal: true },
      terminal: { shell: '/bin/bash', memory: { enabled: false, appScope: { enabled: false } } },
    },
    prepare: (root) => seedCodeRun(root, PROGRAM),
  });
  await booted.window.addInitScript(instrumentPage);
  await booted.window.evaluate(instrumentPage);
  return booted;
}

/** Expose the terminals, and record each clipboard write and how it ended. */
function instrumentPage(): void {
  const expose = (): void => document.body.setAttribute('data-test-xterm-registry', '');
  if (document.body) expose();
  else document.addEventListener('DOMContentLoaded', expose);
  const page = window as any;
  page.__writes = [];
  page.__outcomes = [];
  const write = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = (text) => {
    page.__writes.push(text);
    // The caller gets the rejection, which only it can handle.
    return write(text).then(
      () => void page.__outcomes.push('written'),
      (error) => {
        page.__outcomes.push(error.name);
        throw error;
      },
    );
  };
}

const writes = (window: Page): Promise<string[]> => window.evaluate(() => (window as any).__writes);
const outcomes = (window: Page): Promise<string[]> =>
  window.evaluate(() => (window as any).__outcomes);
const clipboardText = ({ app }: BootedApp): Promise<string> =>
  app.evaluate(({ clipboard }) => clipboard.readText());
const setClipboard = ({ app }: BootedApp, text: string): Promise<void> =>
  app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);

/** Type one input of the program, which prints it. */
const send = (window: Page, id: string, text: string): Promise<void> =>
  window.evaluate(([sid, data]) => window.condash.termWrite(sid, data), [id, `${text}\x07`]);

const shownText = (window: Page, id: string): Promise<string> =>
  window.evaluate((sid) => {
    const buffer = window.__condashXterms?.get(sid)?.buffer.active;
    return Array.from({ length: buffer?.length ?? 0 }, (_, row) =>
      buffer!.getLine(row)!.translateToString(true),
    ).join('\n');
  }, id);

/** Print `text`: once shown, the terminal has handled all that came before. */
async function sendAndShow(window: Page, id: string, text: string): Promise<void> {
  await send(window, id, text);
  await expect.poll(() => shownText(window, id)).toContain(text);
}

const spawnTab = (booted: BootedApp): Promise<string> =>
  booted.window.evaluate(
    async (cwd) =>
      (await window.condash.termSpawn({ side: 'my', command: `cd '${cwd}'; . ./program.sh` })).id,
    runRepoDir(booted.conceptionDir),
  );

/** Start the program in a terminal tab or in a run of the Code pane, and show it. */
async function start(booted: BootedApp, surface: 'tab' | 'run'): Promise<string> {
  const id = surface === 'run' ? await openCodeRun(booted.window) : await spawnTab(booted);
  await expect.poll(() => shownText(booted.window, id)).toContain('READY');
  return id;
}

for (const surface of ['tab', 'run'] as const) {
  test(`a request to read the clipboard sends nothing to the program — ${surface}`, async () => {
    const booted = await boot();
    const { window } = booted;
    try {
      const id = await start(booted, surface);
      await setClipboard(booted, 'the clipboard of the user');
      const sent = ['c', 'p', '', 's', 'cp', '$(touch injected)', ' touch injected #'].map(
        (selection) => osc52(selection, '?'),
      );
      for (const request of sent) await send(window, id, request);
      await sendAndShow(window, id, 'HANDLED');
      // Typed after any answer, so the program reads it last.
      await send(window, id, 'LAST');
      const received = async (): Promise<string[]> =>
        (await readFile(join(runRepoDir(booted.conceptionDir), 'received'), 'utf8'))
          .split('\n')
          .slice(0, -1);
      await expect.poll(async () => (await received()).at(-1)).toBe('LAST');
      expect(await received()).toEqual([...sent, 'HANDLED', 'LAST']);
    } finally {
      await booted.cleanup();
    }
  });

  test(`a program writes valid text to the clipboard — ${surface}`, async () => {
    const booted = await boot();
    const { window } = booted;
    try {
      const id = await start(booted, surface);
      await setClipboard(booted, 'KEPT');
      for (const [selection, data] of [
        ['s', base64('refused')],
        ['x', base64('refused')],
        ['c', '*invalid*'],
        ['c', base64([0x61, 0xff, 0x62])],
        ['c', `${base64('refused')};more`],
        ['c', ''],
      ]) {
        await send(window, id, osc52(selection, data));
      }
      await sendAndShow(window, id, 'HANDLED');
      expect(await writes(window)).toEqual([]);
      expect(await clipboardText(booted)).toBe('KEPT');

      const texts = ['écrit à Noël', 'deux\nlignes', 'emoji 👩‍💻 漢字'];
      for (const [index, selection] of ['c', 'p', ''].entries()) {
        await send(window, id, osc52(selection, base64(texts[index])));
        await expect.poll(() => clipboardText(booted)).toBe(texts[index]);
      }
      expect(await writes(window)).toEqual(texts);

      await setClipboard(booted, 'PASTED BY THE USER');
      await window.evaluate((sid) => window.__condashXterms!.get(sid)!.focus(), id);
      await window.keyboard.press('Control+v');
      // A paste ends without a BEL, on which the program waits.
      await expect
        .poll(async () => {
          await send(window, id, '');
          return shownText(window, id);
        })
        .toContain('PASTED BY THE USER');
    } finally {
      await booted.cleanup();
    }
  });

  const replay = surface === 'tab' ? 'a page reload' : 'the first opening of its row';
  test(`output replayed by ${replay} leaves the clipboard, live output writes it`, async () => {
    const booted = await boot();
    const { app, window } = booted;
    const listen = (): Promise<void> =>
      window.evaluate(() => {
        const page = window as any;
        page.__received = '';
        window.condash.onTermData(({ data }) => (page.__received += data));
      });
    const received = (): Promise<string> => window.evaluate(() => (window as any).__received);
    try {
      await listen();
      const id = surface === 'tab' ? await spawnTab(booted) : await startCodeRun(window);
      await expect.poll(received).toContain('READY');
      await send(window, id, osc52('c', base64('OLD')));
      await send(window, id, 'REPLAYED');
      await expect.poll(received).toContain('REPLAYED');
      if (surface === 'tab') await expect.poll(() => clipboardText(booted)).toBe('OLD');
      await setClipboard(booted, 'COPIED BY THE USER');

      // The page asks for the geometry right after the attach, and mounts the
      // terminal on its answer: output sent in between is written just after the replay.
      await app.evaluate(({ ipcMain }) => {
        const gate = { asked: false, answer: () => {} };
        (globalThis as any).__geometryGate = gate;
        const answered = new Promise<void>((resolve) => (gate.answer = resolve));
        const geometry = (ipcMain as any)._invokeHandlers.get('termGeometry');
        ipcMain.removeHandler('termGeometry');
        ipcMain.handle('termGeometry', async (...args) => {
          gate.asked = true;
          await answered;
          return geometry(...args);
        });
      });
      if (surface === 'tab') await window.reload();
      else await window.locator('.code-run-head').click();
      await expect
        .poll(() => app.evaluate(() => (globalThis as any).__geometryGate.asked))
        .toBe(true);
      await listen();
      await send(window, id, osc52('c', base64('LIVE')));
      await send(window, id, 'JUST AFTER');
      await expect.poll(received).toContain('JUST AFTER');
      expect(await writes(window)).toEqual([]);
      expect(await clipboardText(booted)).toBe('COPIED BY THE USER');

      await app.evaluate(() => (globalThis as any).__geometryGate.answer());
      await expect.poll(() => shownText(window, id)).toContain('JUST AFTER');
      expect(await shownText(window, id)).toContain('REPLAYED');
      expect(await writes(window)).toEqual(['LIVE']);
      await expect.poll(() => clipboardText(booted)).toBe('LIVE');
    } finally {
      await booted.cleanup();
    }
  });
}

test('a write while the window does not have the focus gives no page error', async () => {
  const booted = await boot();
  const { app, window } = booted;
  try {
    const id = await start(booted, 'tab');
    await setClipboard(booted, 'KEPT');
    // Playwright makes every page believe that it has the focus.
    const devtools = await window.context().newCDPSession(window);
    await devtools.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await app.evaluate(async ({ BrowserWindow }) => {
      const other = new BrowserWindow({ width: 200, height: 200 });
      await other.loadURL('about:blank');
      other.focus();
    });
    await expect.poll(() => window.evaluate(() => document.hasFocus())).toBe(false);

    const errors: string[] = [];
    window.on('pageerror', (error) => errors.push(error.message));
    await send(window, id, osc52('c', base64('refused')));
    await expect.poll(() => outcomes(window)).toEqual(['NotAllowedError']);
    // Page errors come in order: this one is the last.
    await window.evaluate(() => void Promise.reject(new Error('LAST')));
    await expect.poll(() => errors.at(-1)).toBe('LAST');
    expect(errors).toEqual(['LAST']);
    expect(await clipboardText(booted)).toBe('KEPT');
    await sendAndShow(window, id, 'STILL PRINTS');
  } finally {
    await booted.cleanup();
  }
});

test('a write without any clipboard leaves the terminal working', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    const id = await start(booted, 'tab');
    await window.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }),
    );
    await send(window, id, osc52('c', base64('lost')));
    await sendAndShow(window, id, 'STILL PRINTS');
  } finally {
    await booted.cleanup();
  }
});
