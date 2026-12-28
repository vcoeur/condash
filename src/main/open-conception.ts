import { promises as fs } from 'node:fs';
import { toPosix } from '../shared/path';

/** The conception on screen: the path it was opened under, and the folder that path led
 *  to at that moment. The path may be a symbolic link, which can lead elsewhere later. */
let current: { path: string; folder: string } | null = null;

const folderOf = (path: string): Promise<string | null> => fs.realpath(path).catch(() => null);

/** Record what the app shows from now on. */
export async function rememberOpenConception(path: string | null): Promise<void> {
  const folder = path === null ? null : await folderOf(path);
  current = path === null || folder === null ? null : { path: toPosix(path), folder };
}

/**
 * Whether a path, however it is spelled, leads to the conception on screen.
 *
 * False once the path of the open one leads to another folder: the files of its windows
 * are not those they were read from any more.
 */
export async function isConceptionOpen(path: string): Promise<boolean> {
  const shown = current;
  if (!shown) return false;
  const folders = await Promise.all([folderOf(path), folderOf(shown.path)]);
  return folders.every((folder) => folder === shown.folder);
}

/**
 * The path under which to open a folder, so that the renderer sees a new path exactly
 * when the conception is another one.
 *
 * @param path An existing folder.
 */
export async function pathToOpen(path: string): Promise<string> {
  if (current && (await isConceptionOpen(path))) return current.path;
  return path === current?.path ? toPosix(await fs.realpath(path)) : path;
}
