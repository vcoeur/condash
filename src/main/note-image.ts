import { promises as fs } from 'node:fs';
import { extname } from 'node:path';
import type { NoteImage } from '../shared/html-note/export/limits';
import { requirePathUnder } from './path-bounds';

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

/**
 * Read an image that an HTML note shows, to put it in an export.
 *
 * @param room most characters that its `data:` address may have
 * @returns the image, `missing` when the path leads to no image inside the
 *   conception, symbolic links followed, or `too-large`
 */
export async function readNoteImage(
  path: string,
  conceptionPath: string,
  room: number,
): Promise<NoteImage> {
  try {
    const file = await requirePathUnder(path, conceptionPath);
    const type = IMAGE_TYPES[extname(file).toLowerCase()];
    if (!type) return { problem: 'missing' };
    const stats = await fs.stat(file);
    // Reading a named pipe would wait for ever.
    if (!stats.isFile()) return { problem: 'missing' };
    const start = `data:${type};base64,`;
    const length = start.length + Math.ceil(stats.size / 3) * 4;
    if (length > room) return { problem: 'too-large' };
    return { data: start + (await fs.readFile(file, 'base64')) };
  } catch {
    return { problem: 'missing' };
  }
}
