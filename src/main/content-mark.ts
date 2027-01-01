import { createHash } from 'node:crypto';
import { createReadStream, promises as fs, type Stats } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { ContentMark } from '../shared/types';
import { createJobLimiter } from './job-limiter';
import { locatePath } from './path-bounds';

/** Above this, reading the file each time would cost more than a page loaded for nothing. */
const MOST_BYTES_READ = 64 * 1024 * 1024;
/** A few hundred bytes each, and far more files than are ever on screen. */
const MOST_KNOWN = 2000;

/** A web page can name many large files, and the app must answer meanwhile. None is refused:
 *  the files that a page can name are counted before. */
const READ_LIMITS = { running: 4, waiting: Infinity };
const limitForApp = createJobLimiter(READ_LIMITS);
/** Apart, so that a PDF does not wait behind the photos of a web page. */
const limitForPages = createJobLimiter(READ_LIMITS);

/** By real path, the hash of a file as it was at its `stamp`, also while it is being read. */
const known = new Map<string, { stamp: string; mark: Promise<ContentMark> }>();

/** The date of change too: a program can put the other one back. */
const stampOf = ({ ino, size, mtimeMs, ctimeMs }: Stats): string =>
  [ino, size, mtimeMs, ctimeMs].join('-');

/** @returns The stamp in place of the hash when the file changes meanwhile: what is read may
 *  not be what the caller asked about. */
async function readMark(real: string, stamp: string): Promise<string> {
  const hash = createHash('sha1');
  await pipeline(createReadStream(real), hash);
  return stampOf(await fs.stat(real)) === stamp ? hash.digest('hex') : stamp;
}

function knownMark(real: string, stats: Stats, isOfPage: boolean): Promise<ContentMark> {
  const stamp = stampOf(stats);
  const last = known.get(real);
  if (last?.stamp === stamp) return last.mark;
  const limitReads = isOfPage ? limitForPages : limitForApp;
  const mark = limitReads(() => readMark(real, stamp));
  known.delete(real);
  known.set(real, { stamp, mark });
  if (known.size > MOST_KNOWN) known.delete(known.keys().next().value!);
  mark.catch(() => {
    if (known.get(real)?.mark === mark) known.delete(real);
  });
  return mark;
}

const markOfLarge = ({ size, mtimeMs }: Stats): string => `${size}-${mtimeMs}`;

const MISSING_CODES = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);
const markOfFailure = (error: unknown): ContentMark =>
  MISSING_CODES.has((error as NodeJS.ErrnoException).code ?? '') ? null : undefined;

/**
 * Something short that differs when the content of a file differs. A file is read again only
 * when its size or a date of it changed.
 *
 * @param path The file.
 * @param conception Nothing outside of it is read.
 * @param isOfPage A web page chose the file: it waits behind the others of web pages only.
 * @returns Null when there is no such file in the conception, undefined when it cannot be
 *   read now.
 */
export async function contentMark(
  path: string,
  conception: string,
  isOfPage = false,
): Promise<ContentMark> {
  try {
    const real = await fs.realpath(path);
    if ((await locatePath(real, conception)) !== 'inside') return null;
    const stats = await fs.stat(real);
    if (!stats.isFile()) return null;
    if (stats.size > MOST_BYTES_READ) return markOfLarge(stats);
    return await knownMark(real, stats, isOfPage);
  } catch (error) {
    return markOfFailure(error);
  }
}

/**
 * Read a file once, to serve it with the mark of these very bytes.
 *
 * @param real A real path that may be read: it is not checked here.
 * @returns The `contentMark` of the same content. No bytes for a file that is too large to be
 *   held whole, or that could not be read.
 */
export async function readWithMark(
  real: string,
): Promise<{ bytes?: NonSharedBuffer; mark: ContentMark }> {
  try {
    const stats = await fs.stat(real);
    if (!stats.isFile()) return { mark: null };
    if (stats.size > MOST_BYTES_READ) return { mark: markOfLarge(stats) };
    const bytes = await fs.readFile(real);
    // Out of the main thread, which a large page would hold.
    const hash = await crypto.subtle.digest('SHA-1', bytes);
    return { bytes, mark: Buffer.from(hash).toString('hex') };
  } catch (error) {
    return { mark: markOfFailure(error) };
  }
}
