import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stats = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const stat = (path: string) => {
    stats.paths.push(path);
    return actual.stat(path);
  };
  return { ...actual, stat };
});

import { findTerminalLinks, type LinkPlaces } from './terminal-links';

const EXAMPLE = '2026-01-02-example';
const OTHER = '2026-01-03-other';

let root = '';
let conception = '';
let work = '';
let places: LinkPlaces;

const project = (slug: string) => join(conception, 'projects', '2026-01', slug);

async function put(...parts: string[]): Promise<void> {
  const path = join(...parts);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, '');
}

/** The links of a text as `[printed, kind, target]`. */
async function find(text: string, from: Partial<LinkPlaces> = {}) {
  const links = await findTerminalLinks(text, { ...places, ...from });
  return links.map(({ start, end, kind, target }) => [text.slice(start, end), kind, target]);
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'terminal-links-')));
  conception = join(root, 'conception');
  work = join(root, 'work');
  await put(work, 'src', 'a.ts');
  await put(work, 'src', 'plan.md');
  await put(work, 'src', '(draft).');
  await put(work, 'src', '(draft)');
  await put(work, 'folder.md', 'inside.txt');
  await put(work, 'shared', 'file.txt');
  await put(project(EXAMPLE), 'README.md');
  await put(project(EXAMPLE), 'local', 'shots', 'one.png');
  await put(project(EXAMPLE), 'shared', 'file.txt');
  await put(project(OTHER), 'README.md');
  await put(project(OTHER), 'local', 'shots', 'two.png');
  await put(conception, 'shared', 'file.txt');
  await put(conception, 'local', 'root.txt');
  await mkdir(project('2026-01-04-no-readme'), { recursive: true });
});
afterAll(() => rm(root, { recursive: true, force: true }));

beforeEach(() => {
  stats.paths.length = 0;
  places = { cwd: work, conception, linkedSlugs: [] };
});

describe('absolute paths', () => {
  it('finds a file and a folder, with or without its final slash', async () => {
    const file = join(work, 'src', 'a.ts');
    const folder = join(work, 'src');
    expect(await find(`${file} ${folder} ${folder}/`)).toEqual([
      [file, 'path', file],
      [folder, 'path', folder],
      [`${folder}/`, 'path', folder],
    ]);
  });

  it('takes a file for a document by its name, never a folder', async () => {
    const plan = join(work, 'src', 'plan.md');
    expect(await find(`${plan} ${join(work, 'folder.md')}`)).toEqual([
      [plan, 'document', pathToFileURL(plan).href],
      [join(work, 'folder.md'), 'path', join(work, 'folder.md')],
    ]);
  });

  it('finds nothing for a missing path, a file with a final slash, or a lone root', async () => {
    const missing = join(work, 'missing.ts');
    expect(await find(`${missing} ${join(work, 'src', 'a.ts')}/ / (/) // /. /..`)).toEqual([]);
  });

  it('needs no folder and no conception', async () => {
    const file = join(work, 'src', 'a.ts');
    expect(await find(`${file} src/a.ts ${EXAMPLE}`, { cwd: null, conception: null })).toEqual([
      [file, 'path', file],
    ]);
  });
});

describe('punctuation', () => {
  it.each([
    ['(@)', '@'],
    ['[@],', '@'],
    ['{@};', '@'],
    ['<@>:', '@'],
    ['"@".', '@'],
    ["'@'", '@'],
    ['`@`', '@'],
    ['“@”', '@'],
    ['«@».', '@'],
    ['("@").', '@'],
    ['@...', '@'],
    ['Read(@)', '@'],
    ['[label](@)', '@'],
  ])('is not part of the path in %s', async (pattern, printed) => {
    for (const path of ['src/a.ts', join(work, 'src', 'a.ts')]) {
      expect(await find(pattern.replace('@', path))).toEqual([
        [printed.replace('@', path), 'path', join(work, 'src', 'a.ts')],
      ]);
    }
    expect(await find(pattern.replace('@', EXAMPLE))).toEqual([
      [EXAMPLE, 'project', join(project(EXAMPLE), 'README.md')],
    ]);
  });

  it('stays in the path when that exact target exists, the longest form first', async () => {
    const target = join(work, 'src', '(draft)');
    expect(await find('src/(draft).')).toEqual([['src/(draft).', 'path', `${target}.`]]);
    expect(await find('(src/(draft)),')).toEqual([['src/(draft)', 'path', target]]);
  });

  it('separates several paths in one word', async () => {
    const folder = join(work, 'src');
    expect(await find(`["${folder}","src/a.ts","${root}"]`)).toEqual([
      [folder, 'path', folder],
      ['src/a.ts', 'path', join(folder, 'a.ts')],
      [root, 'path', root],
    ]);
  });

  it('is only what was decided: a line number or a tilde makes no link', async () => {
    expect(await find('src/a.ts:12 src/a.ts:12:3 ~/src ~')).toEqual([]);
  });
});

describe('relative paths', () => {
  const targetOf = async (text: string, from: Partial<LinkPlaces> = {}) =>
    (await find(text, from))[0]?.[2];

  it('looks in the current folder, then the linked projects, then the conception', async () => {
    const linkedSlugs = [OTHER, EXAMPLE];
    const text = 'shared/file.txt';
    expect(await targetOf(text, { linkedSlugs })).toBe(join(work, text));
    expect(await targetOf(text, { linkedSlugs, cwd: root })).toBe(join(project(EXAMPLE), text));
    expect(await targetOf(text, { cwd: root })).toBe(join(conception, text));
    expect(await targetOf('local/shots/', { linkedSlugs })).toBe(
      join(project(OTHER), 'local', 'shots'),
    );
    expect(await targetOf('local/shots/')).toBeUndefined();
    expect(await targetOf('local/root.txt', { linkedSlugs })).toBe(
      join(conception, 'local', 'root.txt'),
    );
  });

  it('accepts ./ and ../', async () => {
    expect(await targetOf('./src/a.ts')).toBe(join(work, 'src', 'a.ts'));
    expect(await targetOf('../work/src')).toBe(join(work, 'src'));
  });

  it('keeps a document name that is special in a URL', async () => {
    const name = '%C3%A9.md';
    await put(work, 'src', name);
    expect(await find(`src/${name}`)).toEqual([
      [`src/${name}`, 'document', pathToFileURL(join(work, 'src', name)).href],
    ]);
  });

  it('follows the folder and the linked projects at once', async () => {
    expect(await targetOf('src/a.ts')).toBe(join(work, 'src', 'a.ts'));
    expect(await targetOf('src/a.ts', { cwd: root })).toBeUndefined();
    expect(await targetOf('local/shots', { linkedSlugs: [EXAMPLE] })).toBeDefined();
    expect(await targetOf('local/shots')).toBeUndefined();
  });

  it('takes no folder from a linked name that is not one', async () => {
    expect(
      await targetOf('src/a.ts', { cwd: null, linkedSlugs: ['../../../work', work] }),
    ).toBeUndefined();
  });
});

describe('project names', () => {
  it('finds a project that exists, by its README', async () => {
    const readme = join(project(EXAMPLE), 'README.md');
    expect(await find(`${EXAMPLE} 2026-01-04-no-readme 2026-01-09-missing 2026-01-02`)).toEqual([
      [EXAMPLE, 'project', readme],
    ]);
  });

  it('is a path once it is part of one', async () => {
    const printed = `projects/2026-01/${EXAMPLE}/`;
    expect(await find(printed)).toEqual([[printed, 'path', project(EXAMPLE)]]);
  });
});

describe('cost', () => {
  it('settles an ordinary word with a slash in one check per place, once', async () => {
    const text = 'yes/no 1/2 12/26/2026 (either/or), https://example.com/docs';
    expect(await find(text)).toEqual([]);
    const count = stats.paths.length;
    // Four words in two places, one of them tried with and without its bracket.
    expect(count).toBeLessThanOrEqual(10);
    expect(stats.paths.some((path) => path.includes('example.com'))).toBe(false);
    await find(text);
    expect(stats.paths).toHaveLength(count);
  });

  it('checks a path again after a while', async () => {
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(Date.UTC(2100, 0));
      expect(await find('late/file.txt')).toEqual([]);
      await put(work, 'late', 'file.txt');
      expect(await find('late/file.txt')).toEqual([]);
      now.mockReturnValue(Date.UTC(2100, 0) + 30_000);
      expect(await find('late/file.txt')).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });

  it('gives up on a text made of candidates', async () => {
    await find('"x/'.repeat(2700));
    await find(Array.from({ length: 2000 }, (_, index) => `w${index}/x`).join(' '));
    expect(stats.paths.length).toBeLessThanOrEqual(1000);
  });
});
