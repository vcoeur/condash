import { test, expect, type Page } from '@playwright/test';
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
