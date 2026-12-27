import { test, expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

/** All the text of a tab's live terminal, scrollback included. */
async function terminalText(window: Page, sid: string): Promise<string> {
  return window.evaluate((id) => {
    const buffer = window.__condashXterms?.get(id)?.buffer.active;
    if (!buffer) return '';
    return Array.from({ length: buffer.length }, (_, row) =>
      buffer.getLine(row)?.translateToString(true),
    ).join('\n');
  }, sid);
}

test('output delivered after the attach reply that replays it shows once', async () => {
  const booted = await bootApp({ globalConfig: { layout: { terminal: true } } });
  try {
    await booted.window.evaluate(() => {
      document.body.setAttribute('data-test-xterm-registry', '');
    });

    // Force the order: the page learns of the tab only once its first output was
    // sent, and that output is delivered only when the test releases it.
    await booted.app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const send = contents.send.bind(contents);
      const held: unknown[][] = [];
      const sessions: unknown[][] = [];
      (globalThis as any).__lateOutput = {
        held,
        release: () => held.splice(0).forEach((args) => send(...(args as [string]))),
      };
      contents.send = (channel: string, ...args: unknown[]) => {
        const first = (args[0] as { epoch?: number } | undefined)?.epoch === 0;
        if (channel === 'termData' && first) {
          held.push([channel, ...args]);
          sessions.splice(0).forEach((queued) => send(...(queued as [string])));
        } else if (channel === 'termSessions' && held.length === 0) {
          sessions.push([channel, ...args]);
        } else {
          send(channel, ...args);
        }
      };
    });

    const { id } = await booted.window.evaluate(() =>
      window.condash.termSpawn({
        side: 'my',
        command: 'stty -echo; printf "FIRST-1\\n"; read -r _; printf "SECOND-2\\n"; sleep 30',
      }),
    );
    await expect.poll(() => terminalText(booted.window, id)).toContain('FIRST-1');

    const released = await booted.app.evaluate(() => {
      const late = (globalThis as any).__lateOutput;
      const text = late.held.map((args: any[]) => args[1].data).join('');
      late.release();
      return text;
    });
    expect(released).toContain('FIRST-1');

    // Later output on the same channel proves the late event has been handled.
    await booted.window.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
    await expect.poll(() => terminalText(booted.window, id)).toContain('SECOND-2');
    expect((await terminalText(booted.window, id)).split('FIRST-1')).toHaveLength(2);

    await booted.window.evaluate((sid) => window.condash.termClose(sid), id);
  } finally {
    await booted.cleanup();
  }
});

for (const late of [true, false]) {
  const order = late ? 'after the run row is built' : 'while the run row is being built';
  test(`a run row shows output delivered ${order} once`, async () => {
    const booted = await bootApp({
      // The Code pane has its tabs only once a repository is configured.
      prepare: (root) =>
        writeFile(
          join(root, '.condash', 'settings.json'),
          JSON.stringify({ workspace_path: root, repositories: [{ name: '.' }] }),
        ),
      globalConfig: { layout: { working: 'code', projects: true, terminal: false } },
    });
    const { app, window } = booted;
    try {
      await window.evaluate(() => {
        document.body.setAttribute('data-test-xterm-registry', '');
        const received: string[] = [];
        (window as any).__received = received;
        window.condash.onTermData(({ data }) => received.push(data));
      });
      // Hold the output sent before the attach, and the geometry reply that the
      // row waits for after its attach.
      await app.evaluate(({ BrowserWindow, ipcMain }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        const send = contents.send.bind(contents);
        const held: any[][] = [];
        const gate = { held, asked: false, answer: () => {}, release: () => {} };
        (globalThis as any).__runGate = gate;
        gate.release = () => held.splice(0).forEach((args) => send(...(args as [string])));
        contents.send = (channel: string, ...args: any[]) => {
          if (channel === 'termData' && args[0].epoch === 0) held.push([channel, ...args]);
          else send(channel, ...args);
        };
        const geometry = (ipcMain as any)._invokeHandlers.get('termGeometry');
        const answered = new Promise<void>((resolve) => (gate.answer = resolve));
        ipcMain.removeHandler('termGeometry');
        ipcMain.handle('termGeometry', async (...args) => {
          gate.asked = true;
          await answered;
          return geometry(...args);
        });
      });
      const release = () => app.evaluate(() => (globalThis as any).__runGate.release());
      const received = () => window.evaluate(() => (window as any).__received.join(''));
      const lines = async (id: string) =>
        (await terminalText(window, id)).split('\n').filter((line) => line !== '');

      const { id } = await window.evaluate(() =>
        window.condash.termSpawn({
          side: 'code',
          command:
            'stty -echo; echo FIRST-1; read -r _; echo BETWEEN-2; read -r _; echo LAST-3; sleep 30',
        }),
      );
      const next = () => window.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
      await expect
        .poll(() =>
          app.evaluate(() =>
            (globalThis as any).__runGate.held.map((args: any[]) => args[1].data).join(''),
          ),
        )
        .toContain('FIRST-1');

      await window.getByRole('tab', { name: /^Active runs / }).click();
      await window.locator('.code-run-head').click();
      // The row asks for the geometry right after the attach, so the attach is done.
      await expect.poll(() => app.evaluate(() => (globalThis as any).__runGate.asked)).toBe(true);
      if (!late) await release();
      await next();
      await expect.poll(received).toContain('BETWEEN-2');
      await app.evaluate(() => (globalThis as any).__runGate.answer());
      await expect.poll(() => lines(id)).toContain('FIRST-1');
      if (late) await release();
      await next();
      await expect.poll(() => lines(id)).toContain('LAST-3');
      expect(await lines(id)).toEqual(['FIRST-1', 'BETWEEN-2', 'LAST-3']);

      await window.evaluate((sid) => window.condash.termClose(sid), id);
    } finally {
      await booted.cleanup();
    }
  });
}
