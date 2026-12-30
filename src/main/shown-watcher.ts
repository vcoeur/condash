// Follows what is on screen where the tree watcher does not look, such as in `local/`.
// chokidar keeps an entry and a watch for each file, and these folders can hold most of the
// files of the tree. Here there is one watch per folder, and only while the page shows
// something of it.

import fs from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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

const isFile = (path: string): Promise<boolean> =>
  fs.promises.stat(path).then(
    (stats) => stats.isFile(),
    () => false,
  );

/** Stands for whatever is in a folder, when no name is known. */
const anythingIn = (folder: string): string => join(folder, '*');

export interface ShownWatcherOptions {
  /** The conception. Nothing outside of it is watched, not even through a link. */
  root: string;
  /** Whether the tree watcher does not follow a path, so that it is told from here. */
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

/** A watched folder. Those watched in it hang from it, so that one that goes takes along only
 *  its own. */
interface Folder {
  path: string;
  watcher: fs.FSWatcher | null;
  /** On the way to what is on screen, the only names that count. Null in a list: all do. */
  names: Set<string> | null;
  folders: Map<string, Folder>;
  isClosed: boolean;
}

interface Change {
  at: number;
  /** The folder that told it. */
  folder: Folder;
  /** The folder to look at again, when something came, went or was replaced in it. */
  again: Folder | null;
}

const createFolder = (path: string, names: Folder['names']): Folder => ({
  path,
  watcher: null,
  names,
  folders: new Map(),
  isClosed: false,
});

const close = (folder: Folder): void => {
  folder.isClosed = true;
  folder.watcher?.close();
  folder.folders.forEach(close);
};

const closeIn = (parent: Folder, name: string): void => {
  const folder = parent.folders.get(name);
  if (!folder) return;
  parent.folders.delete(name);
  close(folder);
};

/** The folders that a list shows: neither the hidden ones nor what a link leads to. */
const listFolders = async (folder: string): Promise<string[]> => {
  const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name);
};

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

  /**
   * Follow one path. Every folder on the way to it is watched for the next name only, from the
   * conception down, so that any of them can go and come back. In a list, so is every folder
   * below, for all its names. A folder is always watched before what is in it is looked at:
   * what comes after that look is told by the watch.
   */
  const createFollowed = (path: string) => {
    let top = createFolder(dirname(root), new Set());
    /** Where the path leads, when it is a link. */
    let place = path;
    let isList = false;
    let isIncomplete = false;
    let isEnded = false;
    const changes = new Map<string, Change>();
    let timer: NodeJS.Timeout | null = null;

    const wholePath = (): string => (isList ? anythingIn(path) : path);

    const fail = (error: unknown): void => {
      if (isGone(error)) return;
      isIncomplete = true;
      if (!hasReported) options.onError(error);
      hasReported = true;
    };

    const note = (folder: Folder, name: string | null, isRename: boolean): void => {
      let changed = wholePath();
      let again = isRename || name === null ? top : null;
      if (folder.names === null && name !== null) {
        changed = join(folder.path, name);
        if (name.startsWith('.') || (!isRename && !isLeftOut(changed))) return;
        // The watch stays on the folder that had this name, wherever it went.
        if (isRename) closeIn(folder, name);
        again = isRename ? folder : null;
      } else if (name !== null && !folder.names?.has(name)) return;
      again ??= changes.get(changed)?.again ?? null;
      changes.set(changed, { at: performance.now(), folder, again });
      timer ??= setTimeout(() => void tellQuiet(), QUIET_MS);
    };

    /** Watch a folder in a watched one. Null when there is none, or when it cannot be. */
    const enter = async (
      parent: Folder,
      name: string,
      names: Folder['names'],
    ): Promise<Folder | null> => {
      const folder = createFolder(join(parent.path, name), names);
      const isInside = (await placeOf(folder.path)) !== null;
      const known = parent.folders.get(name);
      if (known || !isInside || parent.isClosed) return known ?? null;
      try {
        folder.watcher = fs.watch(folder.path, { persistent: false });
      } catch (error) {
        fail(error);
        return null;
      }
      parent.folders.set(name, folder);
      folder.watcher.on('change', (type, changedName) =>
        note(folder, changedName === null ? null : String(changedName), type === 'rename'),
      );
      folder.watcher.on('error', (error) => {
        closeIn(parent, name);
        fail(error);
      });
      return folder;
    };

    /** Watch the way to a path, as far as it exists. Returns the folder that holds the path. */
    const watchWayTo = async (from: Folder, target: string): Promise<Folder | null> => {
      const names = relative(from.path, target).split(sep);
      const last = names.pop()!;
      let folder: Folder | null = from;
      for (const name of names) {
        folder.names?.add(name);
        folder = await enter(folder, name, new Set());
        if (folder === null) return null;
      }
      folder.names?.add(last);
      return folder;
    };

    /** Watch the folders of a list that are not yet. Returns those with something in them that
     *  is told from here. */
    const watchFoldersIn = async (folder: Folder): Promise<string[]> => {
      const found: string[] = [];
      for (const name of await listFolders(folder.path)) {
        if (folder.folders.has(name)) continue;
        const child = await enter(folder, name, null);
        if (child === null) continue;
        const inside = await watchFoldersIn(child);
        if (inside.length > 0 || isLeftOut(anythingIn(child.path))) found.push(child.path);
      }
      return found;
    };

    /** Watch it from nothing. Returns whether something of it is told from here only. */
    const watchAll = async (): Promise<boolean> => {
      close(top);
      const from = (top = createFolder(dirname(root), new Set()));
      isIncomplete = false;
      if (!isLeftOut(path) && (await isFile(path))) return false;

      const parent = await watchWayTo(from, path);
      // A link shows what it leads to, which can go and come back too.
      place = (await placeOf(path)) ?? place;
      if (place !== path) await watchWayTo(from, place);
      const stats = await fs.promises.stat(path).catch(() => null);
      isList = stats?.isDirectory() ?? isList;

      const list = isList && parent ? await enter(parent, basename(path), null) : null;
      const inside = list ? await watchFoldersIn(list) : [];
      return isIncomplete || isLeftOut(path) || isLeftOut(wholePath()) || inside.length > 0;
    };
    const watchAgain = async (): Promise<void> => {
      if ((await watchAll()) && !isEnded) onChange(wholePath());
    };

    const tellQuiet = async (): Promise<void> => {
      const now = performance.now();
      const quiet = [...changes].filter(([, { at }]) => now - at >= QUIET_MS);
      for (const [changed] of quiet) changes.delete(changed);
      if (quiet.some(([, { again }]) => again === top)) {
        await watchAgain();
      } else {
        // What was in a folder that went is told with that folder.
        const current = quiet.filter(([, { folder }]) => !folder.isClosed);
        const told = new Set(current.map(([changed]) => changed).filter(isLeftOut));
        for (const folder of new Set(current.map(([, { again }]) => again))) {
          if (folder === null) continue;
          for (const found of await watchFoldersIn(folder)) told.add(anythingIn(found));
        }
        if (!isEnded) told.forEach(onChange);
      }
      timer = changes.size > 0 && !isEnded ? setTimeout(() => void tellQuiet(), CHECK_MS) : null;
    };

    return {
      users: 0,
      ready: watchAll(),
      watchAgain,
      checkUnwatched: async (): Promise<void> => {
        if (isIncomplete) await watchAgain();
      },
      end: (): void => {
        isEnded = true;
        if (timer !== null) clearTimeout(timer);
        close(top);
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
      for (const shown of followed.values()) void shown.watchAgain();
    },
    checkUnwatched: () => {
      for (const shown of followed.values()) void shown.checkUnwatched();
    },
  };
}
