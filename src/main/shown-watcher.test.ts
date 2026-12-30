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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShownWatcher, type ShownWatcher } from './shown-watcher';

const ITEM = 'projects/2026-12/2026-12-30-item';
const LOCAL = `${ITEM}/local`;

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

beforeEach(async () => {
  top = await realpath(await mkdtemp(join(tmpdir(), 'condash-shown-')));
  root = join(top, 'tree');
  await write(`${LOCAL}/a.md`);
  await write(`${ITEM}/notes/01.md`);
  told = [];
  onError = vi.fn();
  shown = createShownWatcher({
    root,
    isLeftOut: (path) => /[\\/]local[\\/]/.test(path),
    onChange: (path) => told.push(relative(root, path)),
    onError,
  });
});
afterEach(async () => {
  shown.releaseAll();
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
    await shown.follow(at(`${LOCAL}/a.md`));
    for (let count = 0; count < 10; count += 1) {
      await appendFile(at(`${LOCAL}/a.md`), 'more');
      await pause(30);
    }
    expect(told).toEqual([]);
    await waitFor(`${LOCAL}/a.md`);
    expect(told).toHaveLength(1);
  });

  it('is followed again after its folders went and came back', async () => {
    await write(`${LOCAL}/deep/er/a.md`);
    await shown.follow(at(`${LOCAL}/deep/er/a.md`));
    for (const folder of [`${LOCAL}/deep/er`, `${LOCAL}/deep`, LOCAL]) {
      const only = [`${LOCAL}/deep/er/a.md`];
      await expectTold(() => rm(at(folder), { recursive: true }), only);
      await expectTold(() => write(`${LOCAL}/deep/er/a.md`), only);
      await expectTold(() => write(`${LOCAL}/deep/er/a.md`), only);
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

  it('does not go through a link', async () => {
    await mkdir(join(top, 'outside'));
    await symlink(join(top, 'outside'), at(`${LOCAL}/out`));
    const watch = vi.spyOn(fs, 'watch');
    await shown.follow(at(ITEM));
    expect(watch.mock.calls.map(([folder]) => folder)).not.toContain(at(`${LOCAL}/out`));
    await expectTold(() => writeFile(join(top, 'outside', 'a.md'), 'a'), []);
  });

  it('has one watch for each folder, however many files are in it', async () => {
    for (let index = 0; index < 300; index += 1) await write(`${LOCAL}/deep/${index}.txt`);
    const watch = vi.spyOn(fs, 'watch');
    await shown.follow(at(ITEM));
    expect(watch.mock.calls.map(([folder]) => relative(root, String(folder))).sort()).toEqual(
      ['projects/2026-12', ITEM, LOCAL, `${LOCAL}/deep`, `${ITEM}/notes`].sort(),
    );
  });

  it('tells a burst of 5,000 files in a few turns, each file once', async () => {
    await shown.follow(at(ITEM));
    await mkdir(at(`${LOCAL}/many`));
    await waitFor(`${LOCAL}/many`);
    const lists = vi.spyOn(fs.promises, 'readdir');
    told.length = 0;
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 5);
    const names = Array.from({ length: 5000 }, (_, index) => `${LOCAL}/many/${index}.txt`);
    for (let index = 0; index < names.length; index += 100) {
      await Promise.all(names.slice(index, index + 100).map((name) => writeFile(at(name), 'x')));
    }
    await vi.waitFor(() => expect(new Set(told).size).toBe(5000), { timeout: 10_000 });
    clearInterval(beat);
    expect(lists.mock.calls.length).toBeLessThan(100);
    expect(longest).toBeLessThan(500);
  });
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
    const open = new Set<fs.FSWatcher>();
    const actual = fs.watch;
    vi.spyOn(fs, 'watch').mockImplementation(((
      folder: string,
      options: { persistent: boolean },
    ) => {
      const watcher = actual(folder, options);
      open.add(watcher);
      watcher.once('close', () => open.delete(watcher));
      return watcher;
    }) as typeof fs.watch);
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
