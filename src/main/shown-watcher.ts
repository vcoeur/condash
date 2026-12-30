// Follows what is on screen in the folders that the tree watcher leaves out, such as
// `local/`. chokidar keeps an entry and a watch for each file, and these folders can hold
// most of the files of the tree. Here there is one watch per folder, and only while the
// page shows something of it.

import fs from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** A file is told once nothing has touched it for this long, so that it is whole. */
const QUIET_MS = 100;
const CHECK_MS = 50;

/** What the watch of a missing, replaced or closed folder answers: none of them is a fault. */
const GONE_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP']);

const isGone = (error: unknown): boolean =>
  GONE_CODES.has((error as NodeJS.ErrnoException).code ?? '');

const isUnder = (path: string, root: string): boolean => {
  const below = relative(root, path);
  return below !== '..' && !/^\.\.[\\/]/.test(below) && !isAbsolute(below);
};

/** Stands for whatever is in a folder, when no name is known. */
const anythingIn = (folder: string): string => join(folder, '*');

export interface ShownWatcherOptions {
  /** The conception. Nothing outside of it is watched, not even through a link. */
  root: string;
  /** Whether the tree watcher leaves a path out, so that it is told from here. */
  isLeftOut: (path: string) => boolean;
  /** A path may have changed, come or gone. */
  onChange: (path: string) => void;
  /** Something on screen cannot be watched. Called once. */
  onError: (error: unknown) => void;
}

export interface ShownWatcher {
  /**
   * Follow a file or a folder until each `follow` has had its `unfollow`.
   *
   * @returns Once it is watched, whether its changes are told from here. The caller then
   *   reads it again: it may have changed since it was read.
   */
  follow(path: string): Promise<boolean>;
  unfollow(path: string): void;
  /** Forget every user: their page is gone. */
  releaseAll(): void;
  /** The path of the conception leads to another folder: follow the same paths there. */
  restart(): void;
  /** Try again what could not be watched, and tell it as changed. */
  checkUnwatched(): void;
}

/** One path on screen. */
interface Target {
  /** Watch what is not watched yet. True when something of it is told from here. */
  watch(): Promise<boolean>;
  /** Watch again after files or folders came or went. Returns what to tell. */
  update(changes: Map<string, Change>): Promise<string[]>;
  /** What an event of a watched folder is about, null for nothing of this target. */
  pathOf(folder: string, name: string | null, isRename: boolean): string | null;
  /** What to tell when its state is not known. */
  anyChange: string;
}

interface Change {
  at: number;
  /** It came, went or was replaced, rather than written. */
  isRename: boolean;
}

interface FolderWatches {
  has(folder: string): boolean;
  add(folder: string): Promise<void>;
  closeUnder(folder: string): void;
  closeAll(): void;
}

export function createShownWatcher(options: ShownWatcherOptions): ShownWatcher {
  const { isLeftOut, onChange } = options;
  const root = resolve(options.root);
  const findRealRoot = (): Promise<string> => fs.promises.realpath(root).catch(() => root);
  let realRoot = findRealRoot();
  let hasReported = false;

  /** The place in the conception that a path leads to, null when it is outside or missing. */
  const placeOf = async (path: string): Promise<string | null> => {
    const real = await fs.promises.realpath(path).catch(() => null);
    if (real === null || !isUnder(real, await realRoot)) return null;
    return join(root, relative(await realRoot, real));
  };

  /** A file, whatever kind of save replaces it. Its folders are watched up to the first one
   *  that the tree watcher sees, since any of them can go and come back. */
  const createDocument = (path: string, watches: FolderWatches): Target => {
    let names = new Map<string, Set<string>>();
    const watchFoldersOf = async (file: string): Promise<void> => {
      for (let child = file; child !== root; child = dirname(child)) {
        const folder = dirname(child);
        names.set(folder, (names.get(folder) ?? new Set()).add(basename(child)));
        await watches.add(folder);
        if (!isLeftOut(child)) return;
      }
    };
    const watch = async (): Promise<boolean> => {
      if (!isLeftOut(path)) return false;
      await watchFoldersOf(path);
      // A link shows the text of the file it leads to.
      const place = await placeOf(path);
      if (place !== null && place !== path) await watchFoldersOf(place);
      return true;
    };
    return {
      watch,
      update: async (changes) => {
        if (changes.get(path)?.isRename) {
          watches.closeAll();
          names = new Map();
          await watch();
        }
        return [path];
      },
      pathOf: (folder, name) => (name === null || names.get(folder)?.has(name) ? path : null),
      anyChange: path,
    };
  };

  /** A folder, with all that its list shows: neither hidden files nor what a link leads to. */
  const createFolder = (path: string, watches: FolderWatches, isEnded: () => boolean): Target => {
    const foldersIn = async (folder: string): Promise<string[]> => {
      const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
      return entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => join(folder, entry.name));
    };
    const watchTree = async (folder: string): Promise<boolean> => {
      if (isEnded()) return false;
      // Before its list is read, or a folder that comes in between would be missed.
      if (!watches.has(folder)) await watches.add(folder);
      let isToldFromHere = isLeftOut(anythingIn(folder));
      for (const child of await foldersIn(folder)) {
        if (await watchTree(child)) isToldFromHere = true;
      }
      return isToldFromHere;
    };
    return {
      watch: async () => {
        // To see another folder take its place.
        await watches.add(dirname(path));
        return watchTree(path);
      },
      update: async (changes) => {
        const parents = new Set(
          [...changes].filter(([, { isRename }]) => isRename).map(([changed]) => dirname(changed)),
        );
        const told = new Set([...changes.keys()].filter(isLeftOut));
        for (const parent of parents) {
          if (!watches.has(parent)) {
            if (parent === path && (await watchTree(path))) told.add(anythingIn(path));
            continue;
          }
          for (const child of await foldersIn(parent)) {
            if (!watches.has(child) && (await watchTree(child))) told.add(anythingIn(child));
          }
        }
        return [...told];
      },
      pathOf: (folder, name, isRename) => {
        if (folder === dirname(path)) {
          if (!isRename || (name !== null && name !== basename(path))) return null;
          watches.closeUnder(path);
          return anythingIn(path);
        }
        if (name === null) return anythingIn(folder);
        if (name.startsWith('.')) return null;
        const child = join(folder, name);
        // The watch stays on the folder that had this name, wherever it went.
        if (isRename && watches.has(child)) watches.closeUnder(child);
        return isRename || isLeftOut(child) ? child : null;
      },
      anyChange: anythingIn(path),
    };
  };

  const createFollowed = (path: string) => {
    let isEnded = false;
    let isIncomplete = false;
    const open = new Map<string, fs.FSWatcher>();
    const changes = new Map<string, Change>();
    let timer: NodeJS.Timeout | null = null;

    const fail = (error: unknown): void => {
      if (isGone(error)) return;
      isIncomplete = true;
      if (!hasReported) options.onError(error);
      hasReported = true;
    };
    const watches: FolderWatches = {
      has: (folder) => open.has(folder),
      add: async (folder) => {
        if ((await placeOf(folder)) === null || isEnded || open.has(folder)) return;
        try {
          const watcher = fs.watch(folder, { persistent: false });
          open.set(folder, watcher);
          watcher.on('change', (type, name) =>
            note(folder, name === null ? null : String(name), type === 'rename'),
          );
          watcher.on('error', (error) => {
            watcher.close();
            if (open.get(folder) === watcher) open.delete(folder);
            fail(error);
          });
        } catch (error) {
          fail(error);
        }
      },
      closeUnder: (folder) => {
        for (const [other, watcher] of open) {
          if (!isUnder(other, folder)) continue;
          watcher.close();
          open.delete(other);
        }
      },
      closeAll: () => {
        for (const watcher of open.values()) watcher.close();
        open.clear();
      },
    };

    let target: Target | null = null;
    const note = (folder: string, name: string | null, isRename: boolean): void => {
      const changed = target?.pathOf(folder, name, isRename) ?? null;
      if (changed === null || isEnded) return;
      changes.set(changed, {
        at: performance.now(),
        isRename: isRename || name === null || changes.get(changed)?.isRename === true,
      });
      timer ??= setTimeout(() => void tellQuiet(), QUIET_MS);
    };
    const tellQuiet = async (): Promise<void> => {
      const now = performance.now();
      const quiet = new Map([...changes].filter(([, { at }]) => now - at >= QUIET_MS));
      for (const changed of quiet.keys()) changes.delete(changed);
      const told = target && quiet.size > 0 ? await target.update(quiet) : [];
      if (isEnded) return;
      timer = changes.size > 0 ? setTimeout(() => void tellQuiet(), CHECK_MS) : null;
      told.forEach(onChange);
    };

    const start = async (): Promise<boolean> => {
      const stats = await fs.promises.stat(path).catch(() => null);
      target = stats?.isDirectory()
        ? createFolder(path, watches, () => isEnded)
        : createDocument(path, watches);
      return target.watch();
    };
    const tellAll = (): void => {
      if (!isEnded && target !== null) onChange(target.anyChange);
    };
    return {
      users: 0,
      ready: start(),
      tellAll,
      checkUnwatched: async (): Promise<void> => {
        if (!isIncomplete || target === null) return;
        isIncomplete = false;
        await target.watch();
        tellAll();
      },
      end: (): void => {
        isEnded = true;
        if (timer !== null) clearTimeout(timer);
        watches.closeAll();
      },
    };
  };

  const followed = new Map<string, ReturnType<typeof createFollowed>>();
  return {
    follow: async (path) => {
      const key = resolve(path);
      if (!isUnder(key, root)) return false;
      const shown = followed.get(key) ?? createFollowed(key);
      followed.set(key, shown);
      shown.users += 1;
      return shown.ready;
    },
    unfollow: (path) => {
      const key = resolve(path);
      const shown = followed.get(key);
      if (!shown) return;
      shown.users -= 1;
      if (shown.users > 0) return;
      followed.delete(key);
      shown.end();
    },
    releaseAll: () => {
      for (const shown of followed.values()) shown.end();
      followed.clear();
    },
    restart: () => {
      realRoot = findRealRoot();
      for (const [path, shown] of followed) {
        shown.end();
        const next = createFollowed(path);
        next.users = shown.users;
        followed.set(path, next);
        void next.ready.then((isToldFromHere) => {
          if (isToldFromHere) next.tellAll();
        });
      }
    },
    checkUnwatched: () => {
      for (const shown of followed.values()) void shown.checkUnwatched();
    },
  };
}
