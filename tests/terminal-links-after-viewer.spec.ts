import { test, expect, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { REPAINT_NUDGE_MS } from '../src/renderer/terminal-pane/nudge-machine';
import { bootApp } from './fixtures/electron-app';

// Closing a viewer gives the terminal its height back, and xterm then drops the link under
// the pointer. A click must open it all the same, on every kind of link, with the pointer
// at rest or just moved, and the program must not hear of what condash does for that. While
// the terminal is held one row short for its repaint, a click opens nothing.

const PROTOCOL_TUI = resolve(__dirname, 'fixtures/path-links-tui.mjs');
const ROUNDS = 3;
const osc = (uri: string, label: string) => `\x1b]8;;${uri}\x1b\\${label}\x1b]8;;\x1b\\`;
const LINES = [
  'Path ./note.md',
  `Labelled ${osc('note.md', 'the note')}`,
  'Bare https://example.com/bare',
  `Web ${osc('https://example.com/web', 'the site')}`,
  'File ./chart.png',
  'Last line',
];
/** On the alternate screen, the last row is lost at each resize until the program paints it
 *  again. */
const LOW_LINES = ['\x1b[?1049h', ...LINES, '\x1b[999;1HLow ./low.md'];
/** Every movement of the mouse is reported to the program. */
const REPORT_MOVES = '\x1b[?1003h';

interface Spot {
  x: number;
  y: number;
}

async function fixture(reporting: boolean, lines = LINES, files: string[] = []) {
  let docs = '';
  const booted = await bootApp({
    globalConfig: {
      layout: { terminal: true },
      terminal: { shell: '/bin/bash', memory: { enabled: false } },
    },
    prepare: async (root) => {
      docs = join(root, 'resources');
      await mkdir(docs);
      await writeFile(join(docs, 'note.md'), '# Synthetic note');
      await writeFile(join(docs, 'low.md'), '# Synthetic low note');
      for (const file of ['chart.png', ...files]) await writeFile(join(docs, file), 'png');
      await writeFile(join(docs, 'input.log'), '');
      await writeFile(join(docs, 'lines.txt'), lines.join('\n'));
    },
  });
  const { app, window } = booted;
  await window.setViewportSize({ width: 1280, height: 1000 });
  await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as any).__opened = opened;
    shell.openExternal = async (uri) => void opened.push(uri);
    shell.openPath = async (path) => {
      opened.push(path);
      return '';
    };
  });
  const { id } = await window.evaluate(
    ({ cwd, command }) => window.condash.termSpawn({ side: 'my', cwd, command }),
    {
      cwd: docs,
      command: reporting
        ? `PATH_INPUT_LOG=input.log PATH_LINES='${JSON.stringify([REPORT_MOVES, ...lines])}' node '${PROTOCOL_TUI}'`
        : 'cat lines.txt; exec cat',
    },
  );
  await spotOf(window, id, 'Last line');
  return { ...booted, id, inputLog: join(docs, 'input.log') };
}

/** Where a label is on screen, once no repaint is under way. */
async function spotOf(window: Page, id: string, label: string): Promise<Spot> {
  const handle = await window.waitForFunction(
    ({ id, label }) => {
      const repaints = window.__condashRepaints;
      const term = window.__condashXterms?.get(id);
      const screen = term?.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!term || !screen || !repaints || repaints.started !== repaints.settled) return null;
      const buffer = term.buffer.active;
      for (let row = 0; row < term.rows; row++) {
        const text = buffer.getLine(buffer.viewportY + row)?.translateToString() ?? '';
        const column = text.indexOf(label);
        if (column >= 0)
          return {
            x: screen.left + ((column + 1.5) / term.cols) * screen.width,
            y: screen.top + ((row + 0.5) / term.rows) * screen.height,
          };
      }
      return null;
    },
    { id, label },
  );
  return (await handle.jsonValue()) as Spot;
}

async function openNote(window: Page, id: string, label = './note.md'): Promise<Spot> {
  const spot = await spotOf(window, id, label);
  await window.mouse.move(spot.x + 200, spot.y - 20);
  await window.mouse.move(spot.x, spot.y);
  await expect(window.locator('.xterm-screen.xterm-cursor-pointer')).toHaveCount(1);
  await window.mouse.down();
  await window.mouse.up();
  await expect(window.locator('.note-modal')).toBeVisible();
  return spot;
}

/** Close the viewer, and return once the terminal is back at a place and repainted. */
async function closeNote(window: Page, spot: Spot): Promise<void> {
  await window.keyboard.press('Escape');
  await window.waitForFunction(({ x, y }) => {
    const { started, settled } = window.__condashRepaints!;
    const isBack = !!document.elementFromPoint(x, y)?.closest('.xterm-screen');
    return isBack && started === settled;
  }, spot);
}

/** Keep the next repaint one row short until `releaseRepaint`: a slow machine could
 *  otherwise click after its end. */
const holdNextRepaint = (window: Page): Promise<void> =>
  window.evaluate((holdMs) => {
    const { setTimeout } = window;
    const held: (() => void)[] = [];
    window.setTimeout = ((run: () => void, delay?: number) =>
      delay === holdMs ? held.push(run) : setTimeout(run, delay)) as typeof window.setTimeout;
    (window as any).__releaseRepaint = () => {
      window.setTimeout = setTimeout;
      for (const run of held) run();
    };
  }, REPAINT_NUDGE_MS);

const releaseRepaint = (window: Page): Promise<void> =>
  window.evaluate(() => (window as any).__releaseRepaint());

/** All that the program received so far: it answers a mark written after the rest. */
async function received(window: Page, id: string, inputLog: string): Promise<string> {
  const marks = async () => (await readFile(inputLog, 'utf8')).split('~').length;
  const before = await marks();
  await window.evaluate((sid) => window.condash.termWrite(sid, '~'), id);
  await expect.poll(marks).toBe(before + 1);
  return (await readFile(inputLog, 'utf8')).replaceAll('~', '');
}

for (const reporting of [true, false]) {
  const program = reporting ? 'a program that takes the mouse' : 'a plain shell';

  test(`a click opens the link under a pointer at rest after a viewer closes, in ${program}`, async () => {
    test.setTimeout(90_000);
    const { window, id, inputLog, cleanup } = await fixture(reporting);
    try {
      const spot = await openNote(window, id);
      for (let round = 0; round < ROUNDS; round++) {
        const before = reporting && (await received(window, id, inputLog));
        await closeNote(window, spot);
        await window.mouse.down();
        await window.mouse.up();
        await expect(window.locator('.note-modal')).toBeVisible();
        // A plain shell asks for no report.
        if (reporting) expect(await received(window, id, inputLog)).toBe(before);
      }
    } finally {
      await cleanup();
    }
  });

  test(`a click opens the next link just after a viewer closes, in ${program}`, async () => {
    test.setTimeout(120_000);
    const { app, window, id, cleanup } = await fixture(reporting);
    try {
      for (const [label, target] of [
        ['the note', null],
        ['https://example.com/bare', 'https://example.com/bare'],
        ['the site', 'https://example.com/web'],
        ['./chart.png', 'chart.png'],
      ] as const) {
        for (let round = 0; round < ROUNDS; round++) {
          const spot = await spotOf(window, id, label);
          await openNote(window, id);
          await app.evaluate(() => void ((globalThis as any).__opened.length = 0));
          await closeNote(window, spot);
          await window.mouse.move(spot.x, spot.y);
          // A plain click on a labelled web link belongs to the program.
          if (reporting) await window.keyboard.down('Control');
          await window.mouse.down();
          await window.mouse.up();
          if (reporting) await window.keyboard.up('Control');
          if (target === null) {
            await expect(window.locator('.note-modal')).toBeVisible();
            await closeNote(window, spot);
          } else {
            await expect
              .poll(() => app.evaluate(() => (globalThis as any).__opened.join()))
              .toContain(target);
          }
        }
      }
    } finally {
      await cleanup();
    }
  });
}

test('a click opens a link under a pointer at rest that a full-screen program painted again', async () => {
  test.setTimeout(90_000);
  const { window, id, cleanup } = await fixture(true, LOW_LINES);
  try {
    const spot = await openNote(window, id, './low.md');
    for (let round = 0; round < ROUNDS; round++) {
      await closeNote(window, spot);
      const { y } = await spotOf(window, id, './low.md');
      expect(y).toBeCloseTo(spot.y, 0);
      await window.mouse.down();
      await window.mouse.up();
      await expect(window.locator('.note-modal')).toBeVisible();
    }
  } finally {
    await cleanup();
  }
});

test('a click while a shell with history is held one row short never opens the next row', async () => {
  test.setTimeout(120_000);
  const rows = Array.from({ length: 70 }, (_, row) => row);
  const { app, window, id, cleanup } = await fixture(
    false,
    [
      ...rows.map(
        (row) =>
          `./note.md https://example.com/plain${row} ${osc(`https://example.com/web${row}`, `site${row}`)} ./own${row}.png`,
      ),
      'Last line',
    ],
    rows.map((row) => `own${row}.png`),
  );
  const opened = () => app.evaluate(() => (globalThis as any).__opened as string[]);
  const click = async (spot: Spot): Promise<void> => {
    await window.mouse.move(spot.x, spot.y);
    await window.mouse.down();
    await window.mouse.up();
  };
  try {
    await spotOf(window, id, 'Last line');
    const fullHeight = await window.evaluate((sid) => {
      const term = window.__condashXterms!.get(sid)!;
      const heights: number[] = [];
      (window as any).__heights = heights;
      for (const type of ['mousedown', 'mouseup'])
        window.addEventListener(type, () => heights.push(term.rows), true);
      return term.rows;
    }, id);
    /** The number that the first row on screen shows. */
    const firstRow = () =>
      window.evaluate((sid) => {
        const { active } = window.__condashXterms!.get(sid)!.buffer;
        return /plain(\d+)/.exec(active.getLine(active.viewportY)!.translateToString())![1];
      }, id);
    for (const [label, target] of [
      ['https://example.com/plain', (row: string) => `https://example.com/plain${row}`],
      ['site', (row: string) => `https://example.com/web${row}`],
      ['./own', (row: string) => `own${row}.png`],
    ] as const) {
      const spot = await spotOf(window, id, label);
      for (let round = 0; round < 2; round++) {
        await openNote(window, id);
        await app.evaluate(() => void ((globalThis as any).__opened.length = 0));
        await window.evaluate(() => void ((window as any).__heights.length = 0));
        await holdNextRepaint(window);
        await window.keyboard.press('Escape');
        await window.waitForFunction(
          ({ id, fullHeight }) => window.__condashXterms!.get(id)!.rows < fullHeight,
          { id, fullHeight },
        );
        await click(spot);
        const heights = await window.evaluate(() => (window as any).__heights as number[]);
        expect(heights).toEqual([fullHeight - 1, fullHeight - 1]);
        await releaseRepaint(window);
        await spotOf(window, id, label);
        // The next click opens its link after anything that the first one opened.
        const wanted = target(await firstRow());
        await click(spot);
        await expect
          .poll(async () => (await opened()).some((page) => page.endsWith(wanted)))
          .toBe(true);
        expect(await opened()).toHaveLength(1);
      }
    }
  } finally {
    await cleanup();
  }
});
