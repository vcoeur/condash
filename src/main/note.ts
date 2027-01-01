import { promises as fs } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { isHtmlNote } from '../shared/file-category';
import { toPosix } from '../shared/path';

export async function readNote(path: string): Promise<string> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      // Surface an empty file for editor flows (preferences) where the file may
      // not exist yet; the writeNote drift check uses the same empty string as
      // the "expected on disk" baseline so a first-save creates the file.
      return '';
    }
    throw err;
  }
}

/** Sanitise a user-provided slug into the lowercase-hyphen shape used by
 * `notes/NN-<slug>.md`. */
function sanitiseSlug(slug: string): string {
  const cleaned = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'note';
}

/** Find the next free `NN-` prefix in `notes/`. Files are scanned for a leading
 * two-or-more-digit prefix; counter is `max(found) + 1`, starting from `01`.
 * Width is dynamic: stays at 2 digits up to `99`, widens to match the current
 * max once the count crosses the next decade (so a project's hundredth note
 * lands as `100-…`, with the prior `01-…` filenames left alone). */
async function nextNotePrefix(notesDir: string): Promise<string> {
  let entries: string[] = [];
  try {
    entries = await fs.readdir(notesDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  let maxIndex = 0;
  for (const name of entries) {
    const match = /^(\d{2,})-/.exec(name);
    if (!match) continue;
    const idx = Number(match[1]);
    if (Number.isFinite(idx) && idx > maxIndex) maxIndex = idx;
  }
  const next = maxIndex + 1;
  const width = Math.max(2, String(next).length);
  return next.toString().padStart(width, '0');
}

/** Create a new note file under `<projectPath>/notes/NN-<slug>.md`. The
 * project README path may also be passed; we coerce to its parent folder.
 * Returns the absolute path written. */
export async function createProjectNote(projectPath: string, slug: string): Promise<string> {
  // Accepts either the project directory or the README inside it. Use
  // `path.dirname` rather than slicing a fixed `'/README.md'.length` so
  // Windows separators (`\README.md`) don't throw off the slice.
  const projectDir =
    basename(projectPath).toLowerCase() === 'readme.md' ? dirname(projectPath) : projectPath;
  const notesDir = join(projectDir, 'notes');
  await fs.mkdir(notesDir, { recursive: true });
  const cleaned = sanitiseSlug(slug);
  const prefix = await nextNotePrefix(notesDir);
  const filename = `${prefix}-${cleaned}.md`;
  const path = join(notesDir, filename);
  // Title-case the slug for the H1 heading.
  const title = cleaned
    .split('-')
    .filter((s) => s.length > 0)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(' ');
  const projectName = basename(projectDir);
  const body = `# ${prefix} — ${title}\n\n> Created in ${projectName}.\n\n`;
  // `wx` create — covered by the create-path exemption to the tmp→rename
  // invariant (internals.md §2): exclusivity (EEXIST on a prefix race) is
  // the point, and the target didn't exist before, so a crash can't corrupt
  // an existing file.
  await fs.writeFile(path, body, { encoding: 'utf8', flag: 'wx' });
  return toPosix(path);
}

const CONFLICT_MARK = /-conflict-\d{4}-\d{2}-\d{2}-\d{4}(?:-(\d+))?$/;
const MAX_CONFLICTS_A_MINUTE = 100;

/**
 * Keep the user's version of a note that somebody else changed or deleted: in a new file
 * beside it, where its images and links still work.
 *
 * @param path The note, which may be gone. Its folder must exist.
 * @param isWanted Whether the caller still wants the copy.
 * @returns The path of the new file.
 */
export async function createConflictCopy(
  path: string,
  content: string,
  isWanted: () => boolean = () => true,
  now = new Date(),
): Promise<string> {
  const name = basename(path);
  const extension = isHtmlNote(name) ? name.slice(-'.note.html'.length) : extname(name);
  // The copy of a copy takes its place in the same row of names.
  const fullStem = name.slice(0, name.length - extension.length);
  const stem = fullStem.replace(CONFLICT_MARK, '');
  const copyName = `${stem}-conflict-${timeStamp(now).slice(0, -2)}`;
  // After a copy made this minute, which may just have been deleted: under its name, whoever
  // deleted it would delete this one too.
  const lastNumber = fullStem.startsWith(copyName) ? CONFLICT_MARK.exec(fullStem)?.[1] : '0';
  const first = Number(lastNumber ?? 1) + 1;
  for (let count = first; count < first + MAX_CONFLICTS_A_MINUTE; count += 1) {
    const copyPath = join(
      dirname(path),
      `${copyName}${count === 1 ? '' : `-${count}`}${extension}`,
    );
    if (await createWith(copyPath, content, isWanted)) return toPosix(copyPath);
  }
  throw new Error(`there are too many copies of ${name}`);
}

/** The local time as `YYYY-MM-DD-HHMMSS`, for the name of a file. */
export function timeStamp(time: Date): string {
  const [year, month, day, hours, minutes, seconds] = [
    time.getFullYear(),
    time.getMonth() + 1,
    time.getDate(),
    time.getHours(),
    time.getMinutes(),
    time.getSeconds(),
  ].map((part) => String(part).padStart(2, '0'));
  return `${year}-${month}-${day}-${hours}${minutes}${seconds}`;
}

/** @returns False when there is already a file of that name, which is left as it is. */
export async function createWith(
  path: string,
  content: string,
  isWanted: () => boolean = () => true,
): Promise<boolean> {
  let file: fs.FileHandle;
  try {
    file = await fs.open(path, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    await file.writeFile(content, 'utf8');
    await file.sync();
    if (!isWanted()) throw new Error('this copy was given up');
  } catch (error) {
    // Half a text would pass for the user's version.
    await fs.unlink(path).catch(() => undefined);
    throw error;
  } finally {
    await file.close();
  }
  return true;
}
