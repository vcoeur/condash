import chokidar, { type FSWatcher } from 'chokidar';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearScreen, followOnScreen, setWatchedConception, unfollowOnScreen } from './watcher';
import { applyIndexFsEvent, clearSearchIndex, rebuildSearchIndex } from './search/index-cache';
import { safeSend } from './safe-send';

const watchers = vi.hoisted(
  () =>
    [] as { callbacks: Map<string, (...args: any[]) => void>; close: ReturnType<typeof vi.fn> }[],
);
vi.mock('chokidar', () => ({
  default: {
    watch: vi.fn(() => {
      const watcher = {
        callbacks: new Map(),
        close: vi.fn().mockResolvedValue(undefined),
        on(name: string, callback: (...args: any[]) => void) {
          this.callbacks.set(name, callback);
          return this;
        },
        once(name: string, callback: (...args: any[]) => void) {
          return this.on(name, callback);
        },
        add: vi.fn(),
      };
      watchers.push(watcher);
      return watcher;
    }),
  },
}));
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: {} }] },
}));
vi.mock('./safe-send', () => ({ safeSend: vi.fn() }));
vi.mock('./watcher-status', () => ({ reportWatcherError: vi.fn() }));
vi.mock('./condash-dir-migrate', () => ({
  migrateLegacyConfig: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./scope-partition-migrate', () => ({
  partitionScopesAndReport: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./conception-paths', () => ({
  resolveConceptionPaths: () => ({ resources: 'resources', skills: '.agents/skills' }),
}));
vi.mock('./search/index-cache', () => ({
  applyIndexFsEvent: vi.fn().mockResolvedValue(undefined),
  clearSearchIndex: vi.fn(),
  rebuildSearchIndex: vi.fn().mockResolvedValue(undefined),
  isReadmePath: () => false,
}));
vi.mock('./tab-mentions-source', () => ({
  clearMentionNeedles: vi.fn(),
  invalidateMentionNeedles: vi.fn(),
}));
vi.mock('./parse-cache', () => ({ clearReadmeCache: vi.fn(), invalidateReadmeCache: vi.fn() }));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.mocked(applyIndexFsEvent).mockReset().mockResolvedValue(undefined);
  await setWatchedConception('/c', { deferIndexBuild: true });
  vi.mocked(safeSend).mockClear();
  vi.mocked(clearSearchIndex).mockClear();
});
afterEach(async () => {
  await setWatchedConception(null);
  vi.useRealTimers();
});
const emit = (path: string) => watchers.at(-1)!.callbacks.get('all')!('change', path);
const delivered = () =>
  vi
    .mocked(safeSend)
    .mock.calls.flatMap((call) => call[2] as import('../shared/types').TreeEvent[]);

const RESOURCE_CHANGE = { kind: 'resources', op: 'change', path: '/c/resources/one.txt' };

it('does not watch the task files of the removed Automations', () => {
  const watched = vi.mocked(chokidar.watch).mock.calls.at(-1)![0];
  expect(watched).toContain('/c/projects');
  expect(watched).not.toContain('/c/tasks');
});

it('watches nothing in the local/ folders of a project, but sees them and the project move', async () => {
  vi.useRealTimers();
  const root = await mkdtemp(join(tmpdir(), 'condash-watcher-'));
  const month = join(root, 'projects', '2026-10');
  const item = join(month, '2026-10-01-one');
  const local = join(item, 'local');
  const waitForEvent = (event: object): Promise<void> =>
    vi.waitFor(() => expect(delivered()).toContainEqual(event), { timeout: 5000 });
  const noteChange = (folder: string, name: string): object => ({
    kind: 'project',
    op: 'change',
    path: join(folder, 'README.md'),
    changedPath: join(folder, 'notes', name),
  });
  try {
    await mkdir(join(local, 'shots'), { recursive: true });
    await mkdir(join(item, 'notes', 'local'), { recursive: true });
    await writeFile(join(item, 'README.md'), '# One\n');
    await writeFile(join(local, 'before.md'), 'before\n');
    const { default: actual } = await vi.importActual<typeof import('chokidar')>('chokidar');
    let watcher!: FSWatcher;
    vi.mocked(chokidar.watch).mockImplementationOnce(
      (paths, options) => (watcher = actual.watch(paths, options)),
    );
    await setWatchedConception(root, { deferIndexBuild: true });
    await new Promise<void>((resolve) => watcher.once('ready', () => resolve()));
    // chokidar can miss what is written just after that: write until it tells.
    await vi.waitFor(
      async () => {
        await writeFile(join(item, 'notes', '00.md'), `${Date.now()}`);
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(delivered()).toContainEqual(noteChange(item, '00.md'));
      },
      { timeout: 10_000 },
    );

    await writeFile(join(local, 'before.md'), 'after\n');
    await writeFile(join(local, 'new.md'), 'new\n');
    await writeFile(join(local, 'shots', 'new.md'), 'new\n');
    await writeFile(join(item, 'notes', 'local', 'new.md'), 'new\n');
    for (const name of ['01.md', '02.md']) {
      await writeFile(join(item, 'notes', name), 'note\n');
      await waitForEvent(noteChange(item, name));
    }
    const seen = vi.mocked(applyIndexFsEvent).mock.calls.map(([, , path]) => path);
    expect(seen.filter((path) => path.includes('/local/'))).toEqual([]);
    expect(watcher.getWatched()[local]).toEqual([]);
    expect(Object.keys(watcher.getWatched())).not.toContain(join(local, 'shots'));

    vi.mocked(safeSend).mockClear();
    await rm(local, { recursive: true });
    await waitForEvent({ kind: 'projects-reload' });
    vi.mocked(safeSend).mockClear();
    await mkdir(local);
    await waitForEvent({ kind: 'projects-reload' });

    await writeFile(join(local, 'last.md'), 'last\n');
    const renamed = join(month, '2026-10-01-renamed');
    await rename(item, renamed);
    await waitForEvent({ kind: 'project', op: 'unlink', path: join(item, 'README.md') });
    await waitForEvent({ kind: 'project', op: 'add', path: join(renamed, 'README.md') });
    await rm(renamed, { recursive: true });
    await waitForEvent({ kind: 'project', op: 'unlink', path: join(renamed, 'README.md') });
  } finally {
    await setWatchedConception(null);
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it('tells what is on screen in the folders it leaves out, until it leaves or the conception changes', async () => {
  vi.useRealTimers();
  const root = await mkdtemp(join(tmpdir(), 'condash-on-screen-'));
  const item = join(root, 'projects', '2026-10', '2026-10-01-one');
  const document = join(item, 'local', 'a.md');
  const sheet = join(root, 'resources', 'local', 'sheet.pdf');
  const note = join(item, 'notes', '01.md');
  const documentChange = {
    kind: 'project',
    op: 'change',
    path: join(item, 'README.md'),
    changedPath: document,
  };
  const sheetChange = { kind: 'resources', op: 'change', path: sheet };
  const deliveredBy = async (...paths: string[]): Promise<object[]> => {
    vi.mocked(safeSend).mockClear();
    for (const path of paths) await writeFile(path, `${Math.random()}`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    return delivered();
  };
  try {
    for (const path of [document, sheet, note]) {
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, 'old');
    }
    await setWatchedConception(root, { deferIndexBuild: true });
    expect(await deliveredBy(document, sheet)).toEqual([]);
    expect(await followOnScreen(note)).toBe(false);
    expect(await followOnScreen(document)).toBe(true);
    expect(await followOnScreen(sheet)).toBe(true);
    const both = await deliveredBy(document, sheet);
    expect(both).toHaveLength(2);
    expect(both).toEqual(expect.arrayContaining([documentChange, sheetChange]));
    // Search leaves these folders out.
    expect(applyIndexFsEvent).not.toHaveBeenCalled();

    // A file that the watcher follows by its own path is seen when it comes back.
    const settings = join(root, '.condash', 'settings.json');
    await mkdir(join(root, '.condash'));
    await writeFile(settings, '{}');
    expect(await followOnScreen(settings)).toBe(true);
    await rm(settings);
    expect(await deliveredBy(settings)).toContainEqual({ kind: 'config', path: settings });
    unfollowOnScreen(settings);

    // So is any other file that chokidar is not given, by its name: no pane is reloaded.
    for (const name of ['README.md', 'docs/guide.md', 'local/x.md', 'tools/local/y.md']) {
      const path = join(root, name);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, 'old');
      expect(await followOnScreen(path)).toBe(true);
      expect(await deliveredBy(path)).toEqual([{ kind: 'file', path }]);
      unfollowOnScreen(path);
    }

    // Nothing tells that resources/local/ went while the pane was hidden.
    await rm(join(root, 'resources', 'local'), { recursive: true });
    expect(await followOnScreen(join(root, 'resources'))).toBe(true);
    unfollowOnScreen(join(root, 'resources'));
    await mkdir(join(sheet, '..'));

    // The repair of the watcher keeps them.
    const before = watchers.length;
    watchers.at(-1)!.callbacks.get('error')!(new Error('local watcher failure'));
    await vi.waitFor(() => expect(watchers).toHaveLength(before + 1));
    expect(await deliveredBy(document)).toContainEqual(documentChange);

    unfollowOnScreen(document);
    expect(await deliveredBy(document, sheet)).toEqual([sheetChange]);
    clearScreen();
    expect(await deliveredBy(sheet)).toEqual([]);

    await followOnScreen(sheet);
    await setWatchedConception('/other', { deferIndexBuild: true });
    expect(await deliveredBy(sheet)).toEqual([]);
    expect(await followOnScreen(sheet)).toBe(false);
  } finally {
    await setWatchedConception(null);
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it('follows again the folders it was given, once they are back and whole', async () => {
  vi.useRealTimers();
  const root = await mkdtemp(join(tmpdir(), 'condash-return-'));
  const away = await mkdtemp(join(tmpdir(), 'condash-away-'));
  const items = Array.from({ length: 60 }, (_, index) => `projects/2026-10/2026-10-01-n${index}`);
  const files = [
    ...items.flatMap((item) => [`${item}/README.md`, `${item}/notes/01.md`]),
    'knowledge/topics/a.md',
    'resources/one.txt',
    '.agents/skills/one/SKILL.md',
  ];
  const writeAll = async (text: string): Promise<void> => {
    for (const file of files) {
      await mkdir(join(root, file, '..'), { recursive: true });
      await writeFile(join(root, file), text);
    }
  };
  const { default: actual } = await vi.importActual<typeof import('chokidar')>('chokidar');
  const mocked = vi.mocked(chokidar.watch).getMockImplementation();
  const attached = vi.mocked(chokidar.watch).mock.calls;
  let isReady = false;
  const told = (): Set<string> =>
    new Set(
      delivered().flatMap((event) =>
        event.kind === 'project'
          ? [event.changedPath ?? event.path]
          : 'path' in event
            ? [event.path]
            : [],
      ),
    );
  /** Write until each file is told: chokidar can miss what is written while it settles. */
  const expectAllFollowed = (): Promise<void> =>
    vi.waitFor(
      async () => {
        vi.mocked(safeSend).mockClear();
        await writeAll(`${Math.random()}`);
        const all = files.map((file) => join(root, file)).sort();
        await vi.waitFor(() => expect([...told()].sort()).toEqual(all), { timeout: 3000 });
      },
      { timeout: 20_000 },
    );
  try {
    await writeAll('old');
    vi.mocked(chokidar.watch).mockImplementation((paths, options) => {
      const watcher = actual.watch(paths, options);
      watcher.on('ready', () => (isReady = true));
      return watcher;
    });
    await setWatchedConception(root, { deferIndexBuild: true });
    await vi.waitFor(() => expect(isReady).toBe(true), { timeout: 5000 });
    await expectAllFollowed();
    vi.mocked(rebuildSearchIndex).mockClear();
    vi.mocked(safeSend).mockClear();
    const before = attached.length;

    for (const folder of ['projects', 'knowledge', 'resources', '.agents/skills'])
      await rename(join(root, folder), join(away, folder.replace('/', '-')));
    await writeAll('back');
    await vi.waitFor(() => expect(attached.length).toBeGreaterThan(before), { timeout: 10_000 });
    await vi.waitFor(
      () => {
        // A folder that goes can also be told as unknown, before the repair.
        expect(rebuildSearchIndex).toHaveBeenLastCalledWith(root);
        expect(delivered()).toContainEqual({ kind: 'unknown' });
      },
      { timeout: 10_000 },
    );

    // It is attached again until nothing comes: then each file is followed. Twice, since what
    // was written before can still be told the first time.
    await expectAllFollowed();
    await expectAllFollowed();
  } finally {
    vi.mocked(chokidar.watch).mockImplementation(mocked!);
    await setWatchedConception(null);
    for (const folder of [root, away]) await rm(folder, { recursive: true, force: true });
  }
}, 60_000);

it('ends a repair whose watcher is never ready, or whose tree never settles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'condash-never-ready-'));
  await mkdir(join(root, 'resources'));
  try {
    await setWatchedConception(root, { deferIndexBuild: true });
    const before = watchers.length;
    watchers.at(-1)!.callbacks.get('error')!(new Error('local watcher failure'));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(watchers).toHaveLength(before + 1);
    expect(delivered()).toEqual([]);
    // From here something comes all the time: the repair is made again, five times at most.
    const writing = setInterval(
      () => watchers.at(-1)!.callbacks.get('all')!('add', join(root, 'resources', 'one.txt')),
      200,
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(delivered()).toContainEqual({ kind: 'unknown' });
    expect(rebuildSearchIndex).toHaveBeenLastCalledWith(root);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(watchers).toHaveLength(before + 5);
    clearInterval(writing);
  } finally {
    await setWatchedConception(null);
    await rm(root, { recursive: true, force: true });
  }
});

it('retains exact pending note/resource events across same-root configuration edits', async () => {
  emit('/c/projects/2026-10/one/notes/a.md');
  emit('/c/resources/one.txt');
  emit('/c/.condash/settings.json');
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(250);
  expect(delivered()).toContainEqual({
    kind: 'project',
    op: 'change',
    path: '/c/projects/2026-10/one/README.md',
    changedPath: '/c/projects/2026-10/one/notes/a.md',
  });
  expect(delivered()).toContainEqual(RESOURCE_CHANGE);
});

it('keeps the same watcher and search index alive across repeated configuration edits', async () => {
  const first = watchers.at(-1)!;
  const count = watchers.length;
  emit('/c/.condash/settings.json');
  emit('/c/.condash/settings.json');
  await vi.advanceTimersByTimeAsync(250);
  expect(first.close).not.toHaveBeenCalled();
  expect(watchers).toHaveLength(count);
  expect(clearSearchIndex).not.toHaveBeenCalled();
  expect(delivered().every((event) => event.kind === 'config')).toBe(true);
});

it('keeps receiving exact note/resource callbacks delivered after a configuration batch', async () => {
  const first = watchers.at(-1)!;
  emit('/c/.condash/settings.json');
  await vi.advanceTimersByTimeAsync(250);
  first.callbacks.get('all')!('change', '/c/resources/one.txt');
  first.callbacks.get('all')!('change', '/c/projects/2026-10/one/notes/later.md');
  await vi.advanceTimersByTimeAsync(250);
  expect(first.close).not.toHaveBeenCalled();
  expect(delivered()).toContainEqual(RESOURCE_CHANGE);
  expect(delivered()).toContainEqual({
    kind: 'project',
    op: 'change',
    path: '/c/projects/2026-10/one/README.md',
    changedPath: '/c/projects/2026-10/one/notes/later.md',
  });
});

it('retains a captured held batch across configuration edits, with later batches ordered', async () => {
  let release!: () => void;
  vi.mocked(applyIndexFsEvent).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  emit('/c/projects/2026-10/one/notes/a.md');
  emit('/c/resources/one.txt');
  await vi.advanceTimersByTimeAsync(250);
  expect(safeSend).not.toHaveBeenCalled();
  emit('/c/.condash/settings.json');
  await vi.advanceTimersByTimeAsync(0);
  emit('/c/projects/2026-10/one/notes/b.md');
  await vi.advanceTimersByTimeAsync(250);
  expect(delivered().filter((event) => event.kind === 'project')).toEqual([]);
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(
    delivered()
      .filter((event) => event.kind === 'project')
      .map((event) => event.changedPath),
  ).toEqual(['/c/projects/2026-10/one/notes/a.md', '/c/projects/2026-10/one/notes/b.md']);
  expect(delivered()).toContainEqual(RESOURCE_CHANGE);
});

it('retains received exact note/resource events on the same-root error re-arm route', async () => {
  const first = watchers.at(-1)!;
  emit('/c/projects/2026-10/one/notes/error.md');
  emit('/c/resources/one.txt');
  first.callbacks.get('error')!(new Error('local watcher failure'));
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(250);
  expect(delivered()).toContainEqual({
    kind: 'project',
    op: 'change',
    path: '/c/projects/2026-10/one/README.md',
    changedPath: '/c/projects/2026-10/one/notes/error.md',
  });
  expect(delivered()).toContainEqual(RESOURCE_CHANGE);
});

it('watches again a path that now leads to another folder, and only then', async () => {
  const first = watchers.at(-1)!;
  const count = watchers.length;
  await setWatchedConception('/c', { isAnother: false });
  expect(watchers).toHaveLength(count);
  emit('/c/resources/one.txt');
  await setWatchedConception('/c', { isAnother: true });
  await vi.advanceTimersByTimeAsync(250);
  expect(first.close).toHaveBeenCalled();
  expect(watchers).toHaveLength(count + 1);
  expect(rebuildSearchIndex).toHaveBeenLastCalledWith('/c');
  // What the folder before had reported is not told of the new one.
  expect(safeSend).not.toHaveBeenCalled();
});

it('a queued same-root re-arm cannot retarget itself to a genuinely new root', async () => {
  await setWatchedConception('/queued-repair', { deferIndexBuild: true });
  const before = watchers.length;
  watchers.at(-1)!.callbacks.get('error')!(new Error('queued watcher failure'));
  await setWatchedConception('/other', { deferIndexBuild: true });
  await vi.advanceTimersByTimeAsync(250);
  expect(watchers).toHaveLength(before + 1);
  expect(safeSend).not.toHaveBeenCalled();
});

it('a root departure during held re-arm close cannot attach or publish the old root', async () => {
  await setWatchedConception('/closing-repair', { deferIndexBuild: true });
  const first = watchers.at(-1)!;
  const before = watchers.length;
  let release!: () => void;
  first.close.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  emit('/closing-repair/projects/2026-10/one/notes/a.md');
  emit('/closing-repair/resources/one.txt');
  first.callbacks.get('error')!(new Error('held close watcher failure'));
  await vi.advanceTimersByTimeAsync(0);
  await setWatchedConception('/other', { deferIndexBuild: true });
  release();
  await vi.advanceTimersByTimeAsync(250);
  expect(watchers).toHaveLength(before + 1);
  expect(safeSend).not.toHaveBeenCalled();
});

it('waits for captured index completion and retains paths beside unknown', async () => {
  let release!: () => void;
  vi.mocked(applyIndexFsEvent).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  emit('/c/projects/2026-10/one/notes/a.md');
  emit('/c/resources/one.txt');
  emit('/c/knowledge/random.txt');
  emit('/c/projects/2026-10/one/notes/b.md');
  await vi.advanceTimersByTimeAsync(250);
  expect(safeSend).not.toHaveBeenCalled();
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(safeSend).mock.calls[0][2]).toEqual([
    {
      kind: 'project',
      op: 'change',
      path: '/c/projects/2026-10/one/README.md',
      changedPath: '/c/projects/2026-10/one/notes/a.md',
    },
    RESOURCE_CHANGE,
    {
      kind: 'project',
      op: 'change',
      path: '/c/projects/2026-10/one/README.md',
      changedPath: '/c/projects/2026-10/one/notes/b.md',
    },
    { kind: 'unknown' },
  ]);
});
it('serializes batches and drops publication when the root departs', async () => {
  let release!: () => void;
  vi.mocked(applyIndexFsEvent).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  emit('/c/knowledge/one.md');
  await vi.advanceTimersByTimeAsync(250);
  emit('/c/knowledge/two.md');
  await vi.advanceTimersByTimeAsync(250);
  expect(safeSend).not.toHaveBeenCalled();
  await setWatchedConception('/other', { deferIndexBuild: true });
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(safeSend).not.toHaveBeenCalled();
});
it('clears failed incremental RAM before publishing, but not a replacement root', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.mocked(applyIndexFsEvent).mockRejectedValueOnce(new Error('index failure'));
  emit('/c/knowledge/one.md');
  await vi.advanceTimersByTimeAsync(250);
  expect(clearSearchIndex).toHaveBeenCalledTimes(1);
  expect(safeSend).toHaveBeenCalledTimes(1);
  let reject!: (error: Error) => void;
  vi.mocked(applyIndexFsEvent).mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  emit('/c/knowledge/two.md');
  await setWatchedConception('/other', { deferIndexBuild: true });
  vi.mocked(clearSearchIndex).mockClear();
  reject(new Error('departed failure'));
  await vi.advanceTimersByTimeAsync(250);
  expect(clearSearchIndex).not.toHaveBeenCalled();
  error.mockRestore();
});
