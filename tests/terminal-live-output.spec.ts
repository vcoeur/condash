import { test, expect, type Page } from '@playwright/test';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, type BootedApp } from './fixtures/electron-app';

/** Numbered lines, without a pause long enough to leave no output waiting in
 *  main, until the test creates the `stop` file. */
const PRODUCER = `number=0
while [ ! -e stop ]; do
  echo "LINE-$number"
  number=$((number + 1))
  read -r -t 0.001 _
done
echo "END-$number"
sleep 60
`;

const shell = { shell: '/bin/bash', memory: { enabled: false, appScope: { enabled: false } } };

/** Numbers of the lines in a terminal, and the total once the producer ended. */
async function shownLines(
  window: Page,
  sid: string,
): Promise<{ numbers: number[]; total: number | null }> {
  return window.evaluate((id) => {
    const buffer = window.__condashXterms?.get(id)?.buffer.active;
    const numbers: number[] = [];
    let total: number | null = null;
    for (let row = 0; row < (buffer?.length ?? 0); row++) {
      const text = buffer!.getLine(row)!.translateToString(true);
      const match = /^(LINE|END)-(\d+)$/.exec(text);
      if (match?.[1] === 'LINE') numbers.push(Number(match[2]));
      else if (match) total = Number(match[2]);
    }
    return { numbers, total };
  }, sid);
}

async function bootProducer(): Promise<BootedApp> {
  return bootApp({
    globalConfig: { layout: { terminal: true }, terminal: { ...shell } },
    prepare: async (root) => {
      await writeFile(join(root, 'producer.sh'), PRODUCER);
      await writeFile(join(root, 'page.html'), '<p>preview</p>');
    },
  });
}

/** Start the producer in a tab and wait until its terminal shows output. */
async function startProducer(booted: BootedApp): Promise<string> {
  await booted.window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  const { id } = await booted.window.evaluate(
    (cwd) => window.condash.termSpawn({ side: 'my', command: `cd '${cwd}'; . ./producer.sh` }),
    booted.conceptionDir,
  );
  await expect
    .poll(async () => (await shownLines(booted.window, id)).numbers.length)
    .toBeGreaterThan(0);
  // Keep every line: the count below must not depend on the scrollback.
  await booted.window.evaluate((sid) => {
    window.__condashXterms!.get(sid)!.options.scrollback = 200_000;
  }, id);
  return id;
}

async function stopProducer(booted: BootedApp, id: string): Promise<number[]> {
  await writeFile(join(booted.conceptionDir, 'stop'), '');
  await expect.poll(async () => (await shownLines(booted.window, id)).total).not.toBeNull();
  const { numbers, total } = await shownLines(booted.window, id);
  expect(numbers.at(-1)).toBe(total! - 1);
  return numbers;
}

/** The unbroken run of numbers from `first` to `last`. */
const range = (first: number, last: number): number[] =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

test('previews opened while a terminal prints lose none of its lines', async () => {
  const booted = await bootProducer();
  try {
    const id = await startProducer(booted);
    for (let opened = 0; opened < 6; opened++) {
      await booted.window.evaluate(async (root) => {
        const preview = document.createElement('webview');
        preview.setAttribute('src', `condash-file://${root}/page.html`);
        const loaded = new Promise((resolve) =>
          preview.addEventListener('did-stop-loading', resolve),
        );
        document.body.append(preview);
        await loaded;
        preview.remove();
      }, booted.conceptionDir);
    }
    const numbers = await stopProducer(booted, id);
    expect(numbers).toEqual(range(0, numbers.at(-1)!));
    await booted.window.evaluate((sid) => window.condash.termClose(sid), id);
  } finally {
    await booted.cleanup();
  }
});

/** Resize the terminal `times` times, each time between two passes of xterm over
 *  its write queue: one chunk parsed, others still waiting. */
async function resizeWhileOutputWaits(window: Page, sid: string, times: number): Promise<void> {
  await window.evaluate(
    ({ id, times }) => {
      const term = window.__condashXterms!.get(id)!;
      // xterm stops a pass once its time is up: make every pass stop after one chunk.
      const now = performance.now.bind(performance);
      let skipped = 0;
      performance.now = () => now() + (skipped += 20);

      const waiting = new Set<object>();
      const write = term.write.bind(term);
      term.write = (data, done) => {
        const chunk = {};
        waiting.add(chunk);
        write(data, () => {
          waiting.delete(chunk);
          done?.();
        });
      };

      const { rows } = term;
      let resized = 0;
      const parsed = term.onWriteParsed(() => {
        if (resized === times) {
          parsed.dispose();
          performance.now = now;
          document.body.setAttribute('data-test-resized', '');
          return;
        }
        if (waiting.size > 0) {
          term.resize(term.cols, rows - (++resized % 2));
          return;
        }
        // Hold the page, so that the next chunks come in together.
        const end = now() + 60;
        while (now() < end);
      });
    },
    { id: sid, times },
  );
  await expect(window.locator('body[data-test-resized]')).toHaveCount(1);
}

test('a terminal resized while output waits shows each line once, in order', async () => {
  const booted = await bootProducer();
  try {
    const id = await startProducer(booted);
    await resizeWhileOutputWaits(booted.window, id, 20);
    const numbers = await stopProducer(booted, id);
    expect(numbers).toEqual(range(0, numbers.at(-1)!));
    await booted.window.evaluate((sid) => window.condash.termClose(sid), id);
  } finally {
    await booted.cleanup();
  }
});

test('attaching again a terminal on screen loses none of its lines', async () => {
  const booted = await bootProducer();
  try {
    const id = await startProducer(booted);
    await booted.window.evaluate(async (sid) => {
      for (let attached = 0; attached < 40; attached++) await window.condash.termAttach(sid);
    }, id);
    const numbers = await stopProducer(booted, id);
    expect(numbers).toEqual(range(0, numbers.at(-1)!));
    await booted.window.evaluate((sid) => window.condash.termClose(sid), id);
  } finally {
    await booted.cleanup();
  }
});

test('a reload while a terminal prints resets its flow first, then shows each line once', async () => {
  const booted = await bootProducer();
  try {
    const id = await startProducer(booted);
    await booted.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const order: string[] = [];
      (globalThis as any).__reloadOrder = order;
      BrowserWindow.getAllWindows()[0].webContents.on('did-navigate', () => order.push('page'));
      const attach = (ipcMain as any)._invokeHandlers.get('termAttach');
      ipcMain.removeHandler('termAttach');
      ipcMain.handle('termAttach', (...args) => {
        order.push('attach');
        return attach(...args);
      });
    });
    await booted.window.addInitScript(() =>
      document.addEventListener('DOMContentLoaded', () =>
        document.body.setAttribute('data-test-xterm-registry', ''),
      ),
    );
    await booted.window.reload();
    await expect
      .poll(async () => (await shownLines(booted.window, id)).numbers.length)
      .toBeGreaterThan(0);
    // The reset at `did-navigate` drops output, so no attach may come before it.
    expect(await booted.app.evaluate(() => (globalThis as any).__reloadOrder)).toEqual([
      'page',
      'attach',
    ]);
    const numbers = await stopProducer(booted, id);
    expect(numbers).toEqual(range(numbers[0], numbers.at(-1)!));
    await booted.window.evaluate((sid) => window.condash.termClose(sid), id);
  } finally {
    await booted.cleanup();
  }
});

for (const replaced of ['reload', 'crash'] as const) {
  test(`a run paused on a page that is gone resumes after its ${replaced}`, async () => {
    const booted = await bootApp({ globalConfig: { terminal: { ...shell } } });
    try {
      // Stop the acks, and the 3 s backstop that would resume the run anyway.
      await booted.app.evaluate(({ BrowserWindow, ipcMain }) => {
        const state = { sent: 0, restoreAcks: () => {} };
        (globalThis as any).__paused = state;
        const startTimer = globalThis.setTimeout;
        globalThis.setTimeout = ((run: () => void, delay?: number, ...args: []) =>
          startTimer(delay === 3000 ? () => {} : run, delay, ...args)) as typeof setTimeout;
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        const send = contents.send.bind(contents);
        contents.send = (channel: string, ...args: any[]) => {
          if (channel === 'termData') state.sent += args[0].data.length;
          send(channel, ...args);
        };
        const ack = (ipcMain as any)._invokeHandlers.get('termAck');
        ipcMain.removeHandler('termAck');
        ipcMain.handle('termAck', () => undefined);
        state.restoreAcks = () => {
          ipcMain.removeHandler('termAck');
          ipcMain.handle('termAck', ack);
        };
      });
      const done = join(booted.conceptionDir, 'done');
      const isDone = () =>
        access(done).then(
          () => true,
          () => false,
        );
      // Twice the 256 K limit and more, so the new page must ack as well.
      await booted.window.evaluate(
        (path) =>
          window.condash.termSpawn({
            side: 'code',
            command: `head -c 800000 /dev/zero | tr '\\0' x; touch '${path}'; sleep 60`,
          }),
        done,
      );
      await expect
        .poll(() => booted.app.evaluate(() => (globalThis as any).__paused.sent))
        .toBeGreaterThanOrEqual(256 * 1024);
      expect(await isDone()).toBe(false);

      await booted.app.evaluate(({ BrowserWindow }, how) => {
        (globalThis as any).__paused.restoreAcks();
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        if (how === 'crash') contents.forcefullyCrashRenderer();
        else contents.reload();
      }, replaced);
      await expect.poll(isDone).toBe(true);
    } finally {
      await booted.cleanup();
    }
  });
}
