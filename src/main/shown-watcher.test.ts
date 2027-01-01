import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import {
  appendFile,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShownWatcher, type ShownWatcher } from './shown-watcher';

const ITEM = 'projects/2026-12/2026-12-30-item';
const LOCAL = `${ITEM}/local`;
const MONTH = 'projects/2026-12';

// Each step waits for what the watcher tells.
vi.setConfig({ testTimeout: 20_000 });

let top: string;
let root: string;
let told: string[];
let onError: ReturnType<typeof vi.fn>;
let shown: ShownWatcher;

const at = (path: string): string => join(root, path);
const write = async (path: string, text = `${Math.random()}`): Promise<void> => {
  await mkdir(join(at(path), '..'), { recursive: true });
  await writeFile(at(path), text);
};
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = (...paths: string[]): Promise<void> =>
  vi.waitFor(() => expect(told).toEqual(expect.arrayContaining(paths)), { timeout: 3000 });
/** Check what an action tells, and that it tells nothing else. */
const expectTold = async (action: () => Promise<unknown>, paths: string[]): Promise<void> => {
  await pause(200);
  told.length = 0;
  await action();
  await waitFor(...paths);
  await pause(paths.length > 0 ? 150 : 350);
  expect([...new Set(told)].sort()).toEqual([...paths].sort());
};

/** The watches that are open, from now on. */
const countWatches = (): Set<fs.FSWatcher> => {
  const open = new Set<fs.FSWatcher>();
  const actual = fs.watch;
  vi.spyOn(fs, 'watch').mockImplementation(((folder: string, options: { persistent: boolean }) => {
    const watcher = actual(folder, options);
    open.add(watcher);
    watcher.once('close', () => open.delete(watcher));
    return watcher;
  }) as typeof fs.watch);
  return open;
};
/** The paths that are looked at on the disk, from now on, one entry for each call. */
const countLooks = (): string[] => {
  const calls: string[] = [];
  for (const name of ['realpath', 'lstat', 'readlink', 'stat'] as const) {
    const actual = fs.promises[name] as (path: string) => Promise<unknown>;
    vi.spyOn(fs.promises, name).mockImplementation(((path: string) => {
      calls.push(path);
      return actual(path);
    }) as never);
  }
  return calls;
};
/** Measure from now on, until the answer is read, the longest time without a turn. */
const measureBlocks = (): (() => number) => {
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  return () => {
    clearInterval(beat);
    return Math.max(longest, performance.now() - last);
  };
};

beforeEach(async () => {
  top = await realpath(await mkdtemp(join(tmpdir(), 'condash-shown-')));
  root = join(top, 'tree');
  await write(`${LOCAL}/a.md`);
  await write(`${ITEM}/notes/01.md`);
  told = [];
  onError = vi.fn();
  shown = createShownWatcher({
    root,
    // As the tree watcher: it is given `projects`, and does not follow that path itself.
    isLeftOut: (path) => !path.startsWith(join(root, 'projects/')) || /[\\/]local[\\/]/.test(path),
    onChange: (path) => told.push(relative(root, path)),
    onError,
  });
});
afterEach(async () => {
  shown.releaseAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(top, { recursive: true, force: true });
});

describe('a document', () => {
  it('is told when it is written, replaced, removed and back, and its neighbours are not', async () => {
    expect(await shown.follow(at(`${LOCAL}/a.md`))).toBe(true);
    const only = [`${LOCAL}/a.md`];
    await expectTold(() => write(`${LOCAL}/a.md`), only);
    await expectTold(() => write(`${LOCAL}/b.md`), []);
    for (let count = 0; count < 3; count += 1) {
      const replace = async (): Promise<void> => {
        await write(`${LOCAL}/.a.tmp`);
        await rename(at(`${LOCAL}/.a.tmp`), at(`${LOCAL}/a.md`));
      };
      await expectTold(replace, only);
    }
    await expectTold(() => rm(at(`${LOCAL}/a.md`)), only);
    await expectTold(() => write(`${LOCAL}/a.md`), only);
  });

  it('is told once its writing has ended', async () => {
    const open = countWatches();
    await shown.follow(at(`${LOCAL}/a.md`));
    const watcherOfFolder = [...open].at(-1)!;
    // The writes and their events are real. Only the clock is held: a slow machine would
    // otherwise leave the file alone for long enough between two writes.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    for (let count = 0; count < 10; count += 1) {
      const noted = once(watcherOfFolder, 'change');
      await appendFile(at(`${LOCAL}/a.md`), 'more');
      await noted;
      await vi.advanceTimersByTimeAsync(99);
      expect(told).toEqual([]);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(told).toEqual([`${LOCAL}/a.md`]);
  });

  it('is followed again after its folders went and came back', async () => {
    await write(`${LOCAL}/deep/er/a.md`);
    await shown.follow(at(`${LOCAL}/deep/er/a.md`));
    const ways = [`${LOCAL}/deep/er`, `${LOCAL}/deep`, LOCAL, ITEM, MONTH, 'projects'];
    for (const folder of ways) {
      const only = [`${LOCAL}/deep/er/a.md`];
      await expectTold(() => rm(at(folder), { recursive: true }), only);
      await expectTold(() => write(`${LOCAL}/deep/er/a.md`), only);
      await expectTold(() => write(`${LOCAL}/deep/er/a.md`), only);
    }
  });

  it('is followed when its folders come back one after the other, however far apart', async () => {
    const paths = Array.from({ length: 60 }, (_, index) => `${LOCAL}/${index}/er/a.md`);
    for (const path of paths) await write(path);
    for (const path of paths) await shown.follow(at(path));
    await rm(at(LOCAL), { recursive: true });
    await mkdir(at(LOCAL));
    await pause(400);
    // Near the moment when the watcher looks again, on each side of it.
    const comeBack = async (path: string, index: number): Promise<void> => {
      await mkdir(at(join(path, '../..')));
      await pause(95 + (index % 20));
      await write(path);
    };
    for (let index = 0; index < paths.length; index += 10) {
      await Promise.all(
        paths.slice(index, index + 10).map((path, offset) => comeBack(path, index + offset)),
      );
    }
    await waitFor(...paths);
    await expectTold(() => Promise.all(paths.map((path) => write(path))), paths);
  });

  it('is followed again when the target of a link goes and comes back', async () => {
    await write(`${LOCAL}/deep/target.md`);
    await symlink(at(`${LOCAL}/deep/target.md`), at(`${LOCAL}/in.md`));
    await shown.follow(at(`${LOCAL}/in.md`));
    const only = [`${LOCAL}/in.md`];
    await expectTold(() => rm(at(`${LOCAL}/deep`), { recursive: true }), only);
    await expectTold(() => write(`${LOCAL}/deep/target.md`), only);
    await expectTold(() => write(`${LOCAL}/deep/target.md`), only);
  });

  it('is followed when a link between it and its target changes', async () => {
    for (const name of ['t1.md', 't2.md', 'run1/r.md', 'run2/r.md'])
      await write(`${LOCAL}/${name}`);
    await mkdir(at(`${LOCAL}/m`));
    const link = async (target: string, path: string): Promise<void> => {
      await rm(at(path), { force: true });
      await symlink(target, at(path));
    };
    await link('../t1.md', `${LOCAL}/m/mid.md`);
    await link('m/mid.md', `${LOCAL}/in.md`);
    await link('run1', `${LOCAL}/m1`);
    await link('m1', `${LOCAL}/m0`);
    const cases = [
      { shownAs: `${LOCAL}/in.md`, middle: `${LOCAL}/m/mid.md`, to: '../t2.md', then: 't2.md' },
      { shownAs: `${LOCAL}/m0/r.md`, middle: `${LOCAL}/m1`, to: 'run2', then: 'run2/r.md' },
    ];
    for (const { shownAs, middle, to, then } of cases) {
      expect(await shown.follow(at(shownAs))).toBe(true);
      await expectTold(() => link(to, middle), [shownAs]);
      await expectTold(() => write(`${LOCAL}/${then}`), [shownAs]);
      shown.unfollow(at(shownAs));
    }
  });

  it('is told when the target of its link comes, and links in a circle end', async () => {
    await symlink('later/target.md', at(`${LOCAL}/in.md`));
    await symlink('circle.md', at(`${LOCAL}/circle.md`));
    await symlink('grows/more', at(`${LOCAL}/grows`));
    await shown.follow(at(`${LOCAL}/circle.md`));
    await shown.follow(at(`${LOCAL}/grows`));
    await shown.follow(at(`${LOCAL}/in.md`));
    await expectTold(() => write(`${LOCAL}/later/target.md`), [`${LOCAL}/in.md`]);
    await expectTold(() => write(`${LOCAL}/later/target.md`), [`${LOCAL}/in.md`]);
  });

  it('is followed when its link goes through a folder link, then up', async () => {
    await write(`${LOCAL}/else/sub/k.md`);
    await write(`${LOCAL}/else/t.md`);
    await write(`${LOCAL}/other/sub/k.md`);
    await write(`${LOCAL}/other/t.md`);
    await symlink('else/sub', at(`${LOCAL}/m0`));
    await symlink('m0/../t.md', at(`${LOCAL}/in.md`));
    const only = [`${LOCAL}/in.md`];
    await shown.follow(at(`${LOCAL}/in.md`));
    await expectTold(() => write(`${LOCAL}/else/t.md`), only);
    const turn = async (): Promise<void> => {
      await rm(at(`${LOCAL}/m0`));
      await symlink('other/sub', at(`${LOCAL}/m0`));
    };
    await expectTold(turn, only);
    await expectTold(() => write(`${LOCAL}/other/t.md`), only);
  });

  it('leaves at once a folder above it that a link to the outside replaces', async () => {
    await write(`${LOCAL}/deep/er/a.md`);
    await mkdir(join(top, 'outside', 'deep', 'er'), { recursive: true });
    const open = countWatches();
    await shown.follow(at(`${LOCAL}/deep/er/a.md`));
    // The conception, `projects`, the month, the project, `local`, `deep` and `er`.
    expect(open.size).toBe(7);
    const seen = vi.mocked(fs.watch).mockClear();
    await rename(at(LOCAL), join(top, 'away'));
    await symlink(join(top, 'outside'), at(LOCAL));
    // Before everything is looked at again, which opens other watches.
    await vi.waitFor(() => expect([open.size, seen.mock.calls.length]).toEqual([4, 0]), {
      interval: 1,
    });
    await waitFor(`${LOCAL}/deep/er/a.md`);
    expect(seen.mock.calls.map(([folder]) => folder)).not.toContain(at(LOCAL));
  });

  it('costs a few looks at the disk when it is missing far below, and is told when its way comes', async () => {
    const calls = countLooks();
    // The second one has a name that is too long for the system.
    for (const first of ['a', 'n'.repeat(300)]) {
      const path = join(at(LOCAL), first, 'a/'.repeat(1499), 'x.png');
      calls.length = 0;
      expect(await shown.follow(path)).toBe(true);
      expect(calls.length).toBeLessThan(30);
    }
    const deep = `${LOCAL}/${'a/'.repeat(1500)}x.png`;
    await expectTold(() => mkdir(at(`${LOCAL}/a`)), [deep]);
    await expectTold(() => mkdir(at(`${LOCAL}/a/a`)), [deep]);
  });

  it('is looked at no more once it is followed no more, however far its way was', async () => {
    const path = `${LOCAL}/${'deep/'.repeat(200)}a.md`;
    await write(path);
    const calls = countLooks();
    for (const looksBefore of [20, 250]) {
      calls.length = 0;
      const followed = shown.follow(at(path));
      await vi.waitFor(() => expect(calls.length).toBeGreaterThan(looksBefore), {
        interval: 0,
        timeout: 8000,
      });
      shown.unfollow(at(path));
      const countAtRelease = calls.length;
      await followed;
      expect(calls.length - countAtRelease).toBeLessThan(5);
    }
  });

  it('costs no watch where the tree watcher tells', async () => {
    const watch = vi.spyOn(fs, 'watch');
    expect(await shown.follow(at(`${ITEM}/notes/01.md`))).toBe(false);
    expect(watch).not.toHaveBeenCalled();
  });

  it('follows a link inside the conception, and none that leads out of it', async () => {
    await write(`${LOCAL}/deep/target.md`);
    await mkdir(join(top, 'outside'));
    await writeFile(join(top, 'outside', 'secret.md'), 'secret');
    await symlink(at(`${LOCAL}/deep/target.md`), at(`${LOCAL}/in.md`));
    await symlink(join(top, 'outside'), at(`${LOCAL}/out`));
    await shown.follow(at(`${LOCAL}/in.md`));
    await expectTold(() => write(`${LOCAL}/deep/target.md`), [`${LOCAL}/in.md`]);

    const watch = vi.spyOn(fs, 'watch');
    await shown.follow(at(`${LOCAL}/out/secret.md`));
    expect(watch.mock.calls.map(([folder]) => folder)).not.toContain(at(`${LOCAL}/out`));
    const change = (): Promise<void> => writeFile(join(top, 'outside', 'secret.md'), 'other');
    await expectTold(change, []);
    expect(await shown.follow(join(top, 'outside', 'secret.md'))).toBe(false);
    expect(await shown.follow(at('../outside/secret.md'))).toBe(false);
  });
});

describe('a folder', () => {
  it('tells what comes, changes and goes in local/ at any depth, and nothing that is watched', async () => {
    await write(`${LOCAL}/deep/b.md`);
    await write(`${ITEM}/notes/local/c.md`);
    expect(await shown.follow(at(ITEM))).toBe(true);
    for (const path of [`${LOCAL}/new.md`, `${LOCAL}/deep/new.md`, `${ITEM}/notes/local/new.md`]) {
      await expectTold(() => write(path), [path]);
      await expectTold(() => write(path), [path]);
      await expectTold(() => rm(at(path)), [path]);
    }
    await expectTold(() => write(`${ITEM}/notes/02.md`), []);
    await expectTold(() => write(`${LOCAL}/.hidden`), []);
  });

  it('follows the folders that come, are renamed or replaced', async () => {
    await shown.follow(at(ITEM));
    await mkdir(at(`${LOCAL}/one/two`), { recursive: true });
    await waitFor(`${LOCAL}/one`);
    const inTwo = `${LOCAL}/one/two/a.md`;
    await expectTold(() => write(inTwo), [inTwo]);

    await rename(at(`${LOCAL}/one`), at(`${LOCAL}/uno`));
    await waitFor(`${LOCAL}/uno`);
    const renamed = `${LOCAL}/uno/two/a.md`;
    await expectTold(() => write(renamed), [renamed]);

    await rm(at(`${LOCAL}/uno`), { recursive: true });
    await mkdir(at(`${LOCAL}/uno`));
    const back = `${LOCAL}/uno/b.md`;
    await waitFor(`${LOCAL}/uno`);
    await expectTold(() => write(back), [back]);
  });

  it('follows a local/ that comes, goes and comes back, and the project moved and put back', async () => {
    await rm(at(LOCAL), { recursive: true });
    expect(await shown.follow(at(ITEM))).toBe(false);
    for (let count = 0; count < 2; count += 1) {
      await mkdir(at(LOCAL));
      await waitFor(`${LOCAL}/*`);
      await expectTold(() => write(`${LOCAL}/new.md`), [`${LOCAL}/new.md`]);
      await rm(at(LOCAL), { recursive: true });
      await pause(300);
      told.length = 0;
    }
    await write(`${LOCAL}/new.md`);
    await rename(at(ITEM), at(`${ITEM}-away`));
    await pause(300);
    told.length = 0;
    await rename(at(`${ITEM}-away`), at(ITEM));
    await waitFor(`${ITEM}/*`);
    await expectTold(() => write(`${LOCAL}/new.md`), [`${LOCAL}/new.md`]);
  });

  it('is followed again after a folder above it went and came back', async () => {
    await shown.follow(at(ITEM));
    for (const folder of [MONTH, 'projects']) {
      await rm(at(folder), { recursive: true });
      await pause(300);
      told.length = 0;
      await write(`${LOCAL}/deep/a.md`);
      await waitFor(`${ITEM}/*`);
      const inDeep = `${LOCAL}/deep/new.md`;
      await expectTold(() => write(inDeep), [inDeep]);
    }
  });

  it('is to be read again when what the tree watcher does not tell may have gone', async () => {
    // As `resources/`: a folder that the tree watcher is given.
    await rm(at(LOCAL), { recursive: true });
    expect(await shown.follow(at('projects'))).toBe(true);
    expect(await shown.follow(at(ITEM))).toBe(false);
  });

  it('does not go through a link', async () => {
    await mkdir(join(top, 'outside'));
    await symlink(join(top, 'outside'), at(`${LOCAL}/out`));
    const watch = vi.spyOn(fs, 'watch');
    await shown.follow(at(ITEM));
    expect(watch.mock.calls.map(([folder]) => folder)).not.toContain(at(`${LOCAL}/out`));
    await expectTold(() => writeFile(join(top, 'outside', 'a.md'), 'a'), []);

    const replace = async (): Promise<void> => {
      await rm(at(`${ITEM}/notes`), { recursive: true });
      await symlink(join(top, 'outside'), at(`${ITEM}/notes`));
    };
    await replace();
    await expectTold(() => writeFile(join(top, 'outside', 'b.md'), 'b'), []);
    expect(watch.mock.calls.filter(([folder]) => folder === at(`${ITEM}/notes`))).toHaveLength(1);
  });

  it('does not stay in a folder that a link replaces while the folders are being watched', async () => {
    await write(`${LOCAL}/deep/a.md`);
    await mkdir(join(top, 'outside', 'under'), { recursive: true });
    const list = fs.promises.readdir;
    let isReplaced = false;
    vi.spyOn(fs.promises, 'readdir').mockImplementation((async (
      folder: string,
      options: object,
    ) => {
      const entries = await list(folder, options);
      if (folder === at(LOCAL) && !isReplaced) {
        isReplaced = true;
        await rm(at(`${LOCAL}/deep`), { recursive: true });
        await symlink(join(top, 'outside'), at(`${LOCAL}/deep`));
      }
      return entries;
    }) as unknown as typeof list);
    await shown.follow(at(ITEM));
    await waitFor(`${LOCAL}/deep`);
    await expectTold(() => writeFile(join(top, 'outside', 'a.md'), 'a'), []);
    await expectTold(() => writeFile(join(top, 'outside', 'under', 'a.md'), 'a'), []);
  });

  it('looks at its folders together, a few at a time, and only once at each', async () => {
    for (let index = 0; index < 100; index += 1) {
      await mkdir(at(`${LOCAL}/many/${index}`), { recursive: true });
    }
    const list = fs.promises.readdir;
    let isHeld = true;
    const held: (() => void)[] = [];
    const lists = vi.spyOn(fs.promises, 'readdir').mockImplementation((async (
      folder: string,
      options: object,
    ) => {
      if (isHeld && folder.startsWith(at(`${LOCAL}/many/`))) {
        await new Promise<void>((resolve) => held.push(resolve));
      }
      return list(folder, options);
    }) as unknown as typeof list);
    const lookups = vi.spyOn(fs.promises, 'realpath');
    const followed = shown.follow(at(ITEM));
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(1));
    await pause(50);
    expect(held.length).toBeLessThan(50);
    isHeld = false;
    held.forEach((resolve) => resolve());
    expect(await followed).toBe(true);
    // The project, `notes`, `local`, `many` and what is in it.
    expect(lists).toHaveBeenCalledTimes(104);
    expect(lookups.mock.calls.length).toBeLessThan(20);
  });

  it('has one watch for each folder, however many files are in it', async () => {
    for (let index = 0; index < 300; index += 1) await write(`${LOCAL}/deep/${index}.txt`);
    const watch = vi.spyOn(fs, 'watch');
    await shown.follow(at(ITEM));
    expect(watch.mock.calls.map(([folder]) => relative(root, String(folder))).sort()).toEqual(
      ['', 'projects', MONTH, ITEM, LOCAL, `${LOCAL}/deep`, `${ITEM}/notes`].sort(),
    );
  });

  it('tells a burst of 5,000 files in a few turns, each file once', async () => {
    await shown.follow(at(ITEM));
    await mkdir(at(`${LOCAL}/many`));
    await waitFor(`${LOCAL}/many`);
    const lists = vi.spyOn(fs.promises, 'readdir');
    told.length = 0;
    const longestBlock = measureBlocks();
    const names = Array.from({ length: 5000 }, (_, index) => `${LOCAL}/many/${index}.txt`);
    for (let index = 0; index < names.length; index += 100) {
      await Promise.all(names.slice(index, index + 100).map((name) => writeFile(at(name), 'x')));
    }
    await vi.waitFor(() => expect(new Set(told).size).toBe(5000), { timeout: 10_000 });
    expect(lists.mock.calls.length).toBeLessThan(100);
    expect(longestBlock()).toBeLessThan(500);
  });

  it('is not blocked by the end of 3,000 folders, and closes the watch of each', async () => {
    const names = Array.from(
      { length: 3000 },
      (_, index) => `${LOCAL}/many/${index % 60}/${index}`,
    );
    for (const name of names) fs.mkdirSync(at(name), { recursive: true });
    const open = countWatches();
    await shown.follow(at(ITEM));
    expect(open.size).toBeGreaterThan(3000);
    told.length = 0;
    const longestBlock = measureBlocks();
    // By another program, as a clean build does: here, it would block this one.
    await promisify(execFile)('rm', ['-rf', at(`${LOCAL}/many`)]);
    await waitFor(`${LOCAL}/many`);
    // A scan of all the watches for each folder took 30 s.
    expect(longestBlock()).toBeLessThan(1000);
    // The conception, `projects`, the month, the project, `notes` and `local`.
    await vi.waitFor(() => expect(open.size).toBe(6));
  });
});

it('a shallow one tells that a folder comes, goes or is replaced, and nothing that is in it', async () => {
  const shallow = createShownWatcher({
    root,
    isLeftOut: () => true,
    onChange: (path) => told.push(relative(root, path)),
    onError,
    isShallow: true,
  });
  try {
    const open = countWatches();
    await shallow.follow(at('projects'));
    await shallow.follow(at('.agents/skills'));
    expect(open.size).toBe(2);
    await expectTold(() => write(`${ITEM}/notes/02.md`), []);
    await expectTold(() => mkdir(at('projects/2027-01')), []);
    await expectTold(() => rm(at('projects'), { recursive: true }), ['projects']);
    await expectTold(() => write(`${ITEM}/notes/02.md`), ['projects']);
    await expectTold(() => write('.agents/skills/one/SKILL.md'), ['.agents/skills']);
    await write('new/2026-12/a.md');
    const replace = async (): Promise<void> => {
      await rename(at('projects'), at('old'));
      await rename(at('new'), at('projects'));
    };
    await expectTold(replace, ['projects']);
  } finally {
    shallow.releaseAll();
  }
});

describe('the users of a path', () => {
  it('are counted: the last one to go ends the watch', async () => {
    const path = `${LOCAL}/a.md`;
    await Promise.all([shown.follow(at(path)), shown.follow(at(path))]);
    shown.unfollow(at(path));
    await expectTold(() => write(path), [path]);
    shown.unfollow(at(path));
    await expectTold(() => write(path), []);
    shown.unfollow(at(path));
    await shown.follow(at(path));
    await expectTold(() => write(path), [path]);
  });

  it('close every watch when they go, also in the middle of the start', async () => {
    const open = countWatches();
    for (let index = 0; index < 20; index += 1) await mkdir(at(`${LOCAL}/${index}`));
    await shown.follow(at(ITEM));
    await shown.follow(at(`${LOCAL}/a.md`));
    expect(open.size).toBeGreaterThan(20);
    shown.releaseAll();
    await pause(50);
    expect(open.size).toBe(0);

    const started = shown.follow(at(ITEM));
    await pause(1);
    shown.unfollow(at(ITEM));
    await started;
    await pause(50);
    expect(open.size).toBe(0);
  });

  it('close thousands of watches in several turns, and are told nothing meanwhile', async () => {
    for (let index = 0; index < 2000; index += 1) {
      fs.mkdirSync(at(`${LOCAL}/many/${index}`), { recursive: true });
    }
    const open = countWatches();
    await shown.follow(at(ITEM));
    const closes = [...open].map((watcher) => vi.spyOn(watcher, 'close'));
    expect(closes.length).toBeGreaterThan(2000);
    shown.unfollow(at(ITEM));
    const closedAtOnce = closes.filter((spy) => spy.mock.calls.length > 0).length;
    expect(closedAtOnce).toBeLessThan(1000);
    await expectTold(() => write(`${LOCAL}/many/0/a.md`), []);
    expect(open.size).toBe(0);
  });

  it('keep their paths when the conception is another folder under the same path', async () => {
    const path = `${LOCAL}/a.md`;
    await shown.follow(at(path));
    await rename(root, join(top, 'before'));
    await write(path);
    told.length = 0;
    shown.restart();
    await waitFor(path);
    await expectTold(() => write(path), [path]);
    shown.unfollow(at(path));
    await expectTold(() => write(path), []);
  });
});

it('says once that the limit is reached, and tells what is not watched at each check until it is', async () => {
  const path = `${LOCAL}/a.md`;
  const watch = vi.spyOn(fs, 'watch').mockImplementation(() => {
    throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
  });
  expect(await shown.follow(at(path))).toBe(true);
  await shown.follow(at(ITEM));
  expect(onError).toHaveBeenCalledTimes(1);
  await expectTold(() => write(path), []);
  await expectTold(async () => shown.checkUnwatched(), [`${ITEM}/*`, path]);

  watch.mockRestore();
  await expectTold(async () => shown.checkUnwatched(), [`${ITEM}/*`, path]);
  await expectTold(async () => shown.checkUnwatched(), []);
  await expectTold(() => write(path), [path]);
  expect(onError).toHaveBeenCalledTimes(1);
});
