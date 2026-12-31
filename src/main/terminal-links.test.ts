import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stats = vi.hoisted(() => ({ paths: [] as string[], stuck: '', pending: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const stat = (path: string) => {
    stats.paths.push(path);
    if (stats.stuck && path.startsWith(stats.stuck)) return new Promise(() => {});
    stats.pending++;
    return actual.stat(path).finally(() => stats.pending--);
  };
  return { ...actual, stat };
});

const user = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => user.home,
}));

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
async function find(text: string, from: Partial<LinkPlaces> = {}, fresh = false) {
  const links = await findTerminalLinks(text, { ...places, ...from }, fresh);
  return links.map(({ start, end, kind, target }) => [text.slice(start, end), kind, target]);
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'terminal-links-')));
  conception = join(root, 'conception');
  work = join(root, 'work');
  user.home = join(root, 'home');
  await put(work, 'src', 'a.ts');
  await put(work, 'src', 'plan.md');
  await put(work, 'src', '(draft).');
  await put(work, 'src', '(draft)');
  await put(work, 'folder.md', 'inside.txt');
  await put(user.home, 'notes', 'a.md');
  await put(user.home, 'notes', 'b.txt');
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
  stats.stuck = '';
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

  it('finds a document only where it can open: a live terminal of this conception', async () => {
    const text = `${join(work, 'src', 'plan.md')} ${join(work, 'src', 'a.ts')}`;
    for (const from of [{ cwd: null }, { conception: null }]) {
      expect((await find(text, from)).map(([, kind]) => kind)).toEqual(['path']);
    }
    expect((await find(text)).map(([, kind]) => kind)).toEqual(['document', 'path']);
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

  it('starts no path after a quote that closes, nor in a closing tag', async () => {
    // Names of one folder, as `/tmp` is.
    const top = `/${root.split('/')[1]}`;
    for (const text of [`"$X"${top}`, `\`x\`${top}`, `'a'${top}`, `<${top}>`, `<b>x<${top}>`]) {
      expect(await find(text), text).toEqual([]);
    }
    for (const text of [`"${top}"`, `path="${top}"`, `["x","${top}"]`, `(\`${top}\`)`]) {
      expect(await find(text), text).toEqual([[top, 'path', top]]);
    }
    expect(await find('world","src/a.ts"')).toEqual([
      ['src/a.ts', 'path', join(work, 'src', 'a.ts')],
    ]);
  });

  it('is only what was decided: a line number makes no link', async () => {
    expect(await find('src/a.ts:12 src/a.ts:12:3')).toEqual([]);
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

describe('paths in the home folder', () => {
  const inHome = (...names: string[]) => join(user.home, ...names);

  it('finds a file, a document and a folder, and keeps the text as printed', async () => {
    expect(await find('~/notes/b.txt ~/notes/a.md ~/notes ~/notes/ ~//notes')).toEqual([
      ['~/notes/b.txt', 'path', inHome('notes', 'b.txt')],
      ['~/notes/a.md', 'document', pathToFileURL(inHome('notes', 'a.md')).href],
      ['~/notes', 'path', inHome('notes')],
      ['~/notes/', 'path', inHome('notes')],
      ['~//notes', 'path', inHome('notes')],
    ]);
  });

  it('follows the rules of the other paths for punctuation and the longest form', async () => {
    await put(user.home, 'notes', '(draft)');
    await put(user.home, 'notes', '(draft');
    const target = inHome('notes', 'b.txt');
    for (const text of ['(~/notes/b.txt).', '"~/notes/b.txt",', '[x](~/notes/b.txt)']) {
      expect(await find(text), text).toEqual([['~/notes/b.txt', 'path', target]]);
    }
    expect(await find('~/notes/(draft).')).toEqual([
      ['~/notes/(draft)', 'path', inHome('notes', '(draft)')],
    ]);
  });

  it('finds nothing for the home alone or a missing path', async () => {
    const texts = ['~', '~/', '(~/)', '~/...', '~/..', '~/missing', '~/notes/b.txt/'];
    for (const text of texts) expect(await find(text), text).toEqual([]);
  });

  it('finds nothing for the home of another user, even with a folder of that name here', async () => {
    await put(work, '~root', 'notes', 'b.txt');
    expect(await find('~root/notes ~root/notes/b.txt')).toEqual([]);
  });

  it('never falls back to the current folder', async () => {
    expect(await find('src/a.ts')).toHaveLength(1);
    expect(await find('~/src/a.ts')).toEqual([]);
  });

  it('starts only where another path could start', async () => {
    expect(await find('foo=~/notes "$X"~/notes')).toEqual([]);
    expect(await find('foo="~/notes"')).toEqual([['~/notes', 'path', inHome('notes')]]);
  });

  it('needs no current folder', async () => {
    expect(await find('~/notes', { cwd: null, conception: null })).toHaveLength(1);
  });

  it('is never a folder named `~` of the current folder, as in a shell', async () => {
    await put(work, '~', 'notes', 'b.txt');
    await put(work, '~', 'only-here.txt');
    await put(work, 'a~', 'b.txt');
    expect(await find('~/notes/b.txt ~/only-here.txt ./~/only-here.txt a~/b.txt')).toEqual([
      ['~/notes/b.txt', 'path', inHome('notes', 'b.txt')],
      ['./~/only-here.txt', 'path', join(work, '~', 'only-here.txt')],
      ['a~/b.txt', 'path', join(work, 'a~', 'b.txt')],
    ]);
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

describe('dense lines', () => {
  it('finds each of 40 quoted relative paths of an array, wherever they are', async () => {
    const names = Array.from({ length: 40 }, (_, index) => `dense/name-${index}.ts`);
    for (const name of names) await put(conception, name);
    const linkedSlugs = [EXAMPLE, OTHER];
    for (const slug of linkedSlugs) await put(project(slug), 'dense', 'x');
    await put(work, 'dense', 'x');
    const links = await find(JSON.stringify(names), { linkedSlugs });
    expect(links.map(([printed]) => printed)).toEqual(names);
    expect(links[39][2]).toBe(join(conception, names[39]));
  });

  it.each([60, 150])('finds what follows %i short fields in one line of JSON', async (count) => {
    const fields = Array.from({ length: count }, (_, index) => [`k${index}`, `v${index}`]);
    for (const [printed, kind] of [
      ['src/a.ts', 'path'],
      [join(work, 'src', 'a.ts'), 'path'],
      [EXAMPLE, 'project'],
    ]) {
      const line = JSON.stringify(Object.fromEntries([...fields, ['path', printed]]));
      expect((await find(line)).map((link) => link.slice(0, 2))).toEqual([[printed, kind]]);
    }
  });

  it('finds what follows 300 short words with a slash', async () => {
    const words = Array.from({ length: 300 }, () => 'x/y');
    expect(await find(JSON.stringify([...words, 'src/a.ts']))).toEqual([
      ['src/a.ts', 'path', join(work, 'src', 'a.ts')],
    ]);
  });

  it('keeps marks inside the first name of a path', async () => {
    await put(work, 'a(b)', 'c');
    expect(await find('{"k":"v","path":"a(b)/c"}')).toEqual([
      ['a(b)/c', 'path', join(work, 'a(b)', 'c')],
    ]);
  });

  it('finds a path followed by many quoted words', async () => {
    const words = Array.from({ length: 40 }, (_, index) => `w${index}`);
    expect(await find(JSON.stringify(['src/a.ts', ...words]))).toHaveLength(1);
  });

  it('keeps the longest form, even in a place searched later', async () => {
    await put(conception, 'marks', '(final)');
    await put(work, 'marks', '(final');
    expect(await find('marks/(final)')).toEqual([
      ['marks/(final)', 'path', join(conception, 'marks', '(final)')],
    ]);
  });
});

describe('a path that never answers', () => {
  /** Search with time passing only while nothing but the stuck path is awaited. */
  async function findInTime(text: string, from: Partial<LinkPlaces> = {}) {
    let done = false;
    const found = find(text, from).finally(() => (done = true));
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      if (stats.pending === 0) await vi.advanceTimersByTimeAsync(1000);
    }
    return found;
  }

  it('is left out in time, and is not checked twice', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stats.stuck = join(root, 'dead');
      const text = `${root}/dead/a.ts src/a.ts`;
      for (let search = 0; search < 2; search++) {
        expect((await findInTime(text)).map(([printed]) => printed)).toEqual(['src/a.ts']);
      }
      expect(stats.paths.filter((path) => path.startsWith(stats.stuck))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is checked once when it is the conception, whatever project is named', async () => {
    const stuck = join(root, 'stuck-conception');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stats.stuck = stuck;
      const links = await findInTime(`${EXAMPLE} ${OTHER} src/a.ts`, { conception: stuck });
      expect(links.map(([printed]) => printed)).toEqual(['src/a.ts']);
      expect(stats.paths.filter((path) => path.startsWith(stuck))).toEqual([stuck]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is checked once when it is the home folder, whatever the words', async () => {
    // It answered a moment ago.
    await find('~/notes');
    stats.paths.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { home } = user;
    try {
      stats.stuck = home;
      const links = await findInTime('~/x/1 ~/x/2 ~/notes src/a.ts');
      expect(links.map(([printed]) => printed)).toEqual(['src/a.ts']);
      expect(stats.paths.filter((path) => path.startsWith(home))).toEqual([home]);
    } finally {
      vi.useRealTimers();
      // Its check never ends, so no later test may use this folder.
      user.home = join(root, 'other-home');
    }
  });

  it('is checked once when it is the current folder, whatever the words', async () => {
    const text = 'x/1 x/2 x/3 shared/file.txt';
    const cwd = join(root, 'mount');
    await mkdir(cwd);
    // It answered a moment ago.
    await find(text, { cwd });
    stats.paths.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stats.stuck = cwd;
      for (const words of [text, 'y/1 y/2 shared/file.txt']) {
        expect((await findInTime(words, { cwd })).map(([, , target]) => target)).toEqual([
          join(conception, 'shared', 'file.txt'),
        ]);
      }
      expect(stats.paths.filter((path) => path.startsWith(cwd))).toEqual([cwd]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('cost', () => {
  it('looks at the disk again when asked, so a nearer copy wins at once', async () => {
    const text = 'near/file.txt';
    await put(conception, text);
    expect((await find(text))[0][2]).toBe(join(conception, text));
    await put(work, text);
    expect((await find(text))[0][2]).toBe(join(conception, text));
    expect((await find(text, {}, true))[0][2]).toBe(join(work, text));
  });

  it('settles an ordinary word with a slash in one check per place, once', async () => {
    const text = 'yes/no 1/2 12/26/2026 (either/or), https://example.com/docs';
    expect(await find(text)).toEqual([]);
    const count = stats.paths.length;
    // Both places, then four words in each, one tried with and without its bracket.
    expect(count).toBeLessThanOrEqual(12);
    expect(stats.paths.some((path) => path.includes('example.com'))).toBe(false);
    await find(text);
    // Only the places are looked at again.
    expect(stats.paths.slice(count)).toEqual([work, conception]);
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

  it('checks next to nothing for thousands of marks, with or without a path after them', async () => {
    const quotes = '"'.repeat(2100);
    expect(await find(quotes)).toEqual([]);
    expect(stats.paths).toEqual([work, conception]);
    expect(await find(`${quotes}src/a.ts"`)).toHaveLength(1);
    expect(stats.paths.length).toBeLessThan(50);
  });

  it('gives up on a text made of candidates', async () => {
    await find('"x/'.repeat(2700));
    await find(Array.from({ length: 2000 }, (_, index) => `w${index}/x`).join(' '));
    expect(stats.paths.length).toBeLessThanOrEqual(4000);
  });
});
