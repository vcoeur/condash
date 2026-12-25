import { promises as fs } from 'node:fs';
import { dirname, isAbsolute, sep } from 'node:path';
import { isHtmlNote } from '../shared/file-category';

export interface ExportTargetProblem {
  kind: 'note' | 'not-a-file' | 'no-folder';
  message: string;
}

/** As many as Linux follows. */
const MAX_LINKS = 40;

/** Why an export cannot be written to this path, or null when it can. */
export async function findExportTargetProblem(path: string): Promise<ExportTargetProblem | null> {
  if ((await namesOf(path)).some(isHtmlNote)) {
    return {
      kind: 'note',
      message: 'an export cannot replace a note: choose a name without ".note.html"',
    };
  }
  const folder = await fs.stat(dirname(path)).catch(() => null);
  if (!folder?.isDirectory()) {
    return { kind: 'no-folder', message: `no such folder: ${dirname(path)}` };
  }
  const existing = await fs.stat(path).catch(() => null);
  if (existing && !existing.isFile()) {
    const what = existing.isDirectory() ? 'this is a directory' : 'this is not a regular file';
    return { kind: 'not-a-file', message: `${what}, not a place for an export: ${path}` };
  }
  return null;
}

/** The path and each symbolic link target after it, the last of which may not exist yet. */
async function namesOf(path: string): Promise<string[]> {
  const names = [path];
  let current = path;
  while (names.length <= MAX_LINKS) {
    const target = await fs.readlink(current).catch(() => null);
    if (target === null) break;
    // Not resolve(): it would drop a ".." that follows a linked folder.
    current = isAbsolute(target) ? target : `${dirname(current)}${sep}${target}`;
    names.push(current);
  }
  return names;
}
