import { promises as fs } from 'node:fs';
import { toPosix } from '../shared/path';
import { readSettings } from './settings';

/** The real folder that main was last set up for. No path can tell it later: a
 *  symbolic link can come to lead elsewhere, and the settings file can be edited. */
let openedFolder: string | null = null;

const folderOf = (path: string): Promise<string | null> => fs.realpath(path).catch(() => null);

/** Record the folder of the conception that main now watches. */
export async function rememberOpenConception(path: string | null): Promise<void> {
  openedFolder = path === null ? null : await folderOf(path);
}

/**
 * Whether a path, however it is spelled, leads to the conception the whole app is on:
 * the one the renderer shows, the settings file names, and main was set up for.
 *
 * @param shown The path the renderer shows, null for none.
 */
export async function isConceptionOpen(path: string, shown: string | null): Promise<boolean> {
  const { lastConceptionPath } = await readSettings();
  if (openedFolder === null || shown === null || lastConceptionPath === null) return false;
  const folders = await Promise.all([path, shown, lastConceptionPath].map(folderOf));
  return folders.every((folder) => folder === openedFolder);
}

/**
 * The path under which to open a folder: the one shown if it is already open, and never
 * a link that is shown but may lead to another folder than before.
 *
 * @param path An existing folder.
 * @param shown The path the renderer shows, null for none.
 */
export async function pathToOpen(path: string, shown: string | null): Promise<string> {
  if (shown !== null && (await isConceptionOpen(path, shown))) return shown;
  return path === shown ? toPosix(await fs.realpath(path)) : path;
}
