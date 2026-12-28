import { promises as fs } from 'node:fs';
import { toPosix } from '../shared/path';
import type { OpenedConception } from '../shared/types';
import { readSettings, setSessionConception } from './settings';

/** The real folder of the conception of the session when it was opened. Its path cannot
 *  tell it later: a symbolic link can come to lead elsewhere. */
let openedFolder: string | null = null;

const folderOf = (path: string): Promise<string | null> => fs.realpath(path).catch(() => null);

/** Make a conception the one of the session: at the start of the app and in a switch,
 *  nowhere else. Every handler serves it from then on, and so does the variable, when it
 *  is set, for each process started later: a `condash` run in a new terminal reads it. */
export async function setOpenConception(path: string | null): Promise<void> {
  openedFolder = path === null ? null : await folderOf(path);
  setSessionConception(path);
  if (process.env.CONDASH_CONCEPTION_PATH && path !== null) {
    process.env.CONDASH_CONCEPTION_PATH = path;
  }
}

/** The page in the window, counted from the start of the app: a reload makes a new one. */
let page = 0;
let lastSwitch: Promise<unknown> = Promise.resolve();

export const currentPage = (): number => page;

/**
 * Called when a page starts, before it reads which conception is open. The switches that
 * the page before asked for and that have not started are given up; those that have are
 * waited for. So the new page always shows the conception that main serves.
 */
export async function startPage(): Promise<void> {
  page += 1;
  let awaited: Promise<unknown>;
  do {
    awaited = lastSwitch;
    await awaited;
  } while (awaited !== lastSwitch);
}

/**
 * Run a switch once those before it have ended.
 *
 * @param askedBy The `currentPage()` when the switch was asked for.
 * @returns Null, with nothing done, when that page has gone since.
 */
export function switchFrom<Result>(
  askedBy: number,
  change: () => Promise<Result>,
): Promise<Result | null> {
  const ended = lastSwitch.then(() => (askedBy === page ? change() : null));
  lastSwitch = ended.catch(() => undefined);
  return ended;
}

/** Whether a path, however it is spelled, leads to the conception already open. False
 *  for all when the path it was opened under now leads to another folder. */
export async function isConceptionOpen(path: string): Promise<boolean> {
  const { lastConceptionPath } = await readSettings();
  if (openedFolder === null || lastConceptionPath === null) return false;
  const folders = await Promise.all([path, lastConceptionPath].map(folderOf));
  return folders.every((folder) => folder === openedFolder);
}

/**
 * The path under which to open a folder: the one in use if it is already open, and never
 * a link in use that has come to lead to another folder.
 *
 * @param path An existing folder.
 */
export async function conceptionToOpen(path: string): Promise<OpenedConception> {
  const { lastConceptionPath } = await readSettings();
  const current = lastConceptionPath === null ? null : toPosix(lastConceptionPath);
  if (current !== null && (await isConceptionOpen(path)))
    return { path: current, isAnother: false };
  return { path: path === current ? toPosix(await fs.realpath(path)) : path, isAnother: true };
}
