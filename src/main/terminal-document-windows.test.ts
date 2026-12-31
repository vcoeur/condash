import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => vi.fn(async (path: string, _root: string) => path));
const locate = vi.hoisted(() => vi.fn(async (_path: string, _root: string) => 'inside'));
vi.mock('./path-bounds', () => ({ requirePathUnder: boundary, locatePath: locate }));
vi.mock('node:fs/promises', () => ({
  stat: vi.fn(async () => ({ isFile: () => true })),
  realpath: vi.fn(async (path: string) => path),
  open: vi.fn(async () => ({
    stat: async () => ({ isFile: () => true }),
    createReadStream: () => [Buffer.from('# Outside')],
    close: async () => {},
  })),
}));
vi.mock('node:path', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:path')>();
  return { ...actual, resolve: actual.win32.resolve, relative: actual.win32.relative };
});
vi.mock('node:url', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:url')>();
  return {
    ...actual,
    fileURLToPath: (url: string) => actual.fileURLToPath(url, { windows: true }),
  };
});

import { resolveTerminalDocument } from './terminal-document';

beforeEach(() => vi.clearAllMocks());

describe('terminal document paths on Windows', () => {
  const root = 'C:\\conception';
  const cwd = 'C:\\conception\\resources';

  it.each([
    ['file:///C:/conception/resources/guide.md', 'C:\\conception\\resources\\guide.md'],
    [
      'file://localhost/C:/conception/resources/decision%20form.mdx',
      'C:\\conception\\resources\\decision form.mdx',
    ],
    ['guide.md', 'C:\\conception\\resources\\guide.md'],
  ])('passes the native path to the unchanged realpath boundary for %s', async (uri, path) => {
    await expect(resolveTerminalDocument(uri, cwd, root)).resolves.toEqual({ path });
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledWith(path, root);
  });

  it('is read-only for a file under a root folder that starts with a dot', async () => {
    const path = 'C:\\conception\\.claude\\skills\\pr\\SKILL.md';
    await expect(
      resolveTerminalDocument('../.claude/skills/pr/SKILL.md', cwd, root),
    ).resolves.toEqual({ path, readOnly: true });
  });

  it.each([
    'file://remote/C:/conception/guide.md',
    'file:///C:/conception/guide.md?query',
    'file:///C:/conception/guide%00.md',
    'file:///C:/conception/guide%5cother.md',
    'file:///C:/conception/sub%2Fguide.md',
    'javascript:guide.md',
  ])('rejects invalid file targets before filesystem access: %s', async (uri) => {
    await expect(resolveTerminalDocument(uri, cwd, root)).rejects.toThrow();
    expect(boundary).not.toHaveBeenCalled();
    expect(locate).not.toHaveBeenCalled();
  });

  it('reads an absolute file URL outside the conception by its native path', async () => {
    locate.mockResolvedValueOnce('outside');
    await expect(
      resolveTerminalDocument('file:///C:/outside/guide.md', cwd, root),
    ).resolves.toEqual({ path: 'C:\\outside\\guide.md', outsideText: '# Outside' });
    expect(locate).toHaveBeenCalledWith('C:\\outside\\guide.md', root);
    expect(boundary).not.toHaveBeenCalled();
  });
});
