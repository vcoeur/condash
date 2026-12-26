/** What an export of a whole project reads from the disk, for the app and the command line. */
import { isUtf8 } from 'node:buffer';
import { promises as fs } from 'node:fs';
import { join, relative } from 'node:path';
import { MAX_EXPORT_CHARACTERS } from '../shared/html-note/export/limits';
import type {
  LeftOutNote,
  ProjectImage,
  ProjectNoteSource,
  ProjectSource,
} from '../shared/html-note/export/project-notes';
import { toPosix } from '../shared/path';
import { listProjectFiles } from './files';
import { readNoteImage } from './note-image';
import { locatePath, requirePathUnder } from './path-bounds';
import { listNoteNames } from './project-notes';

const README = 'README.md';

/**
 * Read the README and the notes of a project once, so that the file and its list
 * agree even when somebody writes to a note meanwhile.
 *
 * @param itemDir absolute path of the project
 * @throws when the project or its README cannot be read
 */
export async function readProjectForExport(
  itemDir: string,
  conceptionPath: string,
): Promise<ProjectSource> {
  await requirePathUnder(itemDir, conceptionPath);
  const readme = await readNote(itemDir, README);
  if ('reason' in readme) throw new Error(`cannot export ${README}: ${readme.reason}`);
  const notes = [readme];
  const leftOut: LeftOutNote[] = [];
  for (const name of await listNoteNames(itemDir)) {
    // Editors keep files of their own there, and the app does not list them.
    if (name.startsWith('.')) continue;
    const note = await readNote(itemDir, `notes/${name}`);
    if ('reason' in note) leftOut.push(note);
    else notes.push(note);
  }
  const named = new Set([...notes, ...leftOut].map(({ file }) => file));
  const entries = await listProjectFiles(join(itemDir, README), isLocalFolder);
  return {
    folder: toPosix(relative(conceptionPath, itemDir)),
    notes,
    leftOut,
    files: entries
      .filter(({ kind, relPath }) => kind === 'file' && !named.has(relPath))
      .map(({ relPath }) => relPath),
  };
}

async function readNote(itemDir: string, file: string): Promise<ProjectNoteSource | LeftOutNote> {
  let path: string;
  try {
    path = await fs.realpath(join(itemDir, file));
  } catch {
    return { file, reason: 'not found' };
  }
  if ((await locatePath(path, itemDir)) !== 'inside') {
    return { file, reason: 'a link to a file outside the project' };
  }
  if (isInLocal(relative(await fs.realpath(itemDir), path))) {
    return { file, reason: 'a link into local/, which an export never reads' };
  }
  try {
    const stats = await fs.stat(path);
    // Reading a named pipe would wait for ever.
    if (!stats.isFile()) return { file, reason: 'not a file' };
    if (stats.size > MAX_EXPORT_CHARACTERS) return { file, reason: 'larger than 30 MB' };
    const content = await fs.readFile(path);
    return { file, content: content.toString('utf8'), isUtf8: isUtf8(content) };
  } catch (error) {
    return { file, reason: `cannot be read: ${(error as NodeJS.ErrnoException).code}` };
  }
}

/**
 * Read an image that a note of a project shows.
 *
 * @param path from the conception, with `/` between the folders
 * @param room most characters that its `data:` address may have
 */
export async function readProjectImage(
  itemDir: string,
  path: string,
  conceptionPath: string,
  room: number,
): Promise<ProjectImage> {
  // As written, then with symbolic links followed: either can lead into local/.
  if (isInLocal(path)) return { problem: 'local' };
  let real: string;
  try {
    real = await requirePathUnder(join(conceptionPath, path), conceptionPath);
    if (isInLocal(relative(await fs.realpath(conceptionPath), real))) return { problem: 'local' };
  } catch {
    return { problem: 'missing' };
  }
  const image = await readNoteImage(real, conceptionPath, room);
  if ('problem' in image) return image;
  return { ...image, isOutside: (await locatePath(real, itemDir)) !== 'inside' };
}

function isInLocal(path: string): boolean {
  return path.split(/[\\/]/).some(isLocalFolder);
}

/** In any case: some disks take `Local` and `local` for one folder. */
function isLocalFolder(name: string): boolean {
  return name.toLowerCase() === 'local';
}
