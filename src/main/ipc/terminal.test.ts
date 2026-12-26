import { beforeEach, describe, expect, it, vi } from 'vitest';

const terminalLinks = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ['found']));
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, clipboard: {}, app: {} }));
vi.mock('../terminals', () => ({ terminalLinks }));
vi.mock('../perf-log', () => ({ perfLog: {}, readVitals: vi.fn() }));
vi.mock('../settings', () => ({
  readSettings: vi.fn(async () => ({ lastConceptionPath: '/conception' })),
}));

import { ipcMain } from 'electron';
import { registerTerminalIpc } from './terminal';

const sender = { getType: () => 'window' };
const event = { sender, senderFrame: { url: 'file:///app/dist/index.html', parent: null } };

const find = async (...args: unknown[]): Promise<unknown> => {
  const handler = vi
    .mocked(ipcMain.handle)
    .mock.calls.find(([channel]) => channel === 'termFindLinks')![1];
  return handler(event as never, ...args);
};

beforeEach(() => {
  vi.mocked(ipcMain.handle).mockClear();
  terminalLinks.mockClear();
  registerTerminalIpc();
});

describe('termFindLinks', () => {
  it('hands main the text, the names and its own conception', async () => {
    expect(await find('t-1', 'a/b', ['slug'], true)).toEqual(['found']);
    expect(terminalLinks).toHaveBeenCalledWith('t-1', 'a/b', ['slug'], sender, '/conception', true);
  });

  it('keeps only names from the linked projects, and trusts recent answers by default', async () => {
    await find('t-1', 'a/b', ['slug', 3, null, { slug: 'x' }], 'yes');
    expect(terminalLinks.mock.lastCall?.[2]).toEqual(['slug']);
    expect(terminalLinks.mock.lastCall?.[5]).toBe(false);
    await find('t-1', 'a/b', 'slug');
    expect(terminalLinks.mock.lastCall?.[2]).toEqual([]);
  });

  it('refuses a missing id or text, another sender, and searches no oversized text', async () => {
    await expect(find('', 'a/b', [])).rejects.toThrow('non-empty string');
    await expect(find('t-1', 7, [])).rejects.toThrow('non-empty string');
    await expect(find('t-1', '', [])).rejects.toThrow('non-empty string');
    expect(await find('t-1', 'a/'.repeat(4097), [])).toEqual([]);
    sender.getType = () => 'webview';
    await expect(find('t-1', 'a/b', [])).rejects.toThrow('not an app window');
    sender.getType = () => 'window';
    expect(terminalLinks).not.toHaveBeenCalled();
  });
});
