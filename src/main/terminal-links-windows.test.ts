import { beforeEach, describe, expect, it, vi } from 'vitest';

const FILE = 'C:\\work\\src\\a.ts';
const HOME_FILE = 'C:\\Users\\me\\a.ts';
const FILES = [FILE, HOME_FILE];
const FOLDERS = ['C:\\work', 'C:\\work\\src', 'C:\\Users\\me'];
const stat = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', () => ({ stat }));
vi.mock('node:os', () => ({ homedir: () => 'C:\\Users\\me' }));
vi.mock('node:path', async (importOriginal) => {
  const { win32 } = await importOriginal<typeof import('node:path')>();
  return { ...win32, default: win32 };
});

import { findTerminalLinks } from './terminal-links';

const find = (text: string, cwd: string) =>
  findTerminalLinks(text, { cwd, conception: null, linkedSlugs: [] }, true);

beforeEach(() => {
  stat.mockReset().mockImplementation(async (path: string) => {
    if (!FILES.includes(path) && !FOLDERS.includes(path)) throw new Error('missing');
    return { isFile: () => FILES.includes(path), isDirectory: () => FOLDERS.includes(path) };
  });
});

describe('terminal links on Windows', () => {
  it('resolves a relative path to its drive', async () => {
    expect(await find('src/a.ts', 'C:\\work')).toMatchObject([{ kind: 'path', target: FILE }]);
  });

  it('resolves `~/` to the home folder', async () => {
    expect(await find('~/a.ts', 'C:\\work')).toMatchObject([{ kind: 'path', target: HOME_FILE }]);
  });

  it.each(['\\\\host\\share/x', '//host/share', '/\\host/x', '\\/host/x', '("\\\\host\\share/x")'])(
    'never contacts the machine named in %s',
    async (text) => {
      expect(await find(text, 'C:\\work')).toEqual([]);
      for (const [path] of stat.mock.calls) expect(path).not.toMatch(/^[\\/]{2}/);
    },
  );

  it('checks nothing under a folder of another machine', async () => {
    expect(await find('src/a.ts', '\\\\host\\share')).toEqual([]);
    expect(stat).not.toHaveBeenCalled();
  });
});
