import { posix } from 'node:path';
import type { WebContents } from 'electron';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import type { ContentMark, PageFiles } from '../shared/types';
import { contentMark, readWithMark } from './content-mark';
import { locatePath } from './path-bounds';
import { safeSend } from './safe-send';
import { isUnder } from './shown-watcher';

/** A page is not trusted: it cannot make the app follow more files than this. */
const MOST_FILES = 500;
/** The longest path of Linux, when each byte of it is encoded. */
const MOST_ADDRESS_LENGTH = 3 * 4096;
/** A page asks for its files in groups. */
const TOLD_AFTER_MS = 100;

interface NotedFile {
  isBeingRead: boolean;
  /** False until `mark` says what the file held when the page last asked for it. */
  isKnown: boolean;
  mark: ContentMark;
}
/** The files of one page, by path. Another page in the same webview has its own. */
interface LoadedFiles {
  /** As in `PageFiles`. */
  pageMark: ContentMark;
  /** The path of the page, once the webview shows it with a text. */
  shownPath: string | null;
  noted: Map<string, NotedFile>;
  timer: NodeJS.Timeout | null;
}
const loadedFiles = new WeakMap<WebContents, LoadedFiles>();

/** @returns The path that a `condash-file:` address names, null when it is not a valid one. */
export function pathOfAddress(address: string): string | null {
  try {
    // Chromium takes the first folder of `condash-file:///home/…` for a host.
    const { host, pathname } = new URL(address);
    const path = decodeURIComponent(pathname);
    return host ? `/${decodeURIComponent(host)}${path}` : path;
  } catch {
    return null;
  }
}

/**
 * Note a file that a page loads, and tell the app the files of the page, so that it can
 * follow them. A path outside the conception is not kept.
 */
export function notePageFile(
  webview: WebContents,
  address: string,
  conception: string | null,
): void {
  if (!conception || address.length > MOST_ADDRESS_LENGTH) return;
  const path = pathOfAddress(address);
  // No `..` is answered, so the page has loaded nothing there.
  if (!path || path.split(/[\\/]/).includes('..')) return;
  // As the events name it: a page can write `parts//one.svg`.
  const plain = posix.normalize(path);
  if (!isUnder(plain, conception)) return;
  const files = loadedFiles.get(webview) ?? startFiles(webview, undefined);
  void noteFile(webview, files, plain, conception);
}

/** The page of a webview is loaded: what the one before had loaded is forgotten. */
function startFiles(webview: WebContents, pageMark: ContentMark): LoadedFiles {
  clearTimeout(loadedFiles.get(webview)?.timer ?? undefined);
  const files: LoadedFiles = { pageMark, shownPath: null, noted: new Map(), timer: null };
  loadedFiles.set(webview, files);
  return files;
}

/**
 * Answer a webview that loads its page, from one reading of the file, and tell the app what the
 * page was loaded from. A file that is empty or missing is most often being written: a webview
 * that shows this page with a text keeps it, since Chromium drops a load that is answered 204.
 *
 * @param path The page, as its address names it.
 * @param real Its real path, null when it is missing, undefined when it may not be read.
 * @returns Undefined when the file is to be answered as any other: refused, or too large to be
 *   held whole.
 */
export async function answerPage(
  webview: WebContents,
  path: string,
  real: string | null | undefined,
): Promise<Response | undefined> {
  const { bytes, mark } = real ? await readWithMark(real) : { mark: null };
  const isGone = real !== undefined && mark === null;
  const shown = loadedFiles.get(webview);
  if (shown?.shownPath === path && (isGone || bytes?.length === 0)) {
    tell(webview, shown, true);
    return new Response(null, { status: 204 });
  }
  const files = startFiles(webview, mark ?? null);
  tellSoon(webview, files);
  const hasText = typeof mark === 'string' && bytes?.length !== 0;
  // Not before: a load can fail, or give way to the next one.
  if (hasText) webview.once('did-navigate', () => (files.shownPath = path));
  return bytes && new Response(bytes, { headers: { 'Content-Type': 'text/html' } });
}

async function noteFile(
  webview: WebContents,
  files: LoadedFiles,
  path: string,
  conception: string,
): Promise<void> {
  const { noted } = files;
  const file = noted.get(path) ?? { isBeingRead: false, isKnown: false, mark: undefined };
  // What asks for a file that is being read shares the answer.
  if (file.isBeingRead || (!noted.has(path) && noted.size >= MOST_FILES)) return;
  file.isBeingRead = true;
  noted.set(path, file);
  const mark = await contentMark(path, conception, true);
  // Its text is inside, but a link can lead out.
  const isOutside = mark === null && (await locatePath(path, conception)) === 'outside';
  file.isBeingRead = false;
  if (isOutside) noted.delete(path);
  if (isOutside || (file.isKnown && file.mark === mark)) return;
  file.isKnown = true;
  file.mark = mark;
  tellSoon(webview, files);
}

function tellSoon(webview: WebContents, files: LoadedFiles): void {
  files.timer ??= setTimeout(() => {
    files.timer = null;
    // The page may have started afresh.
    if (loadedFiles.get(webview) === files) tell(webview, files, false);
  }, TOLD_AFTER_MS);
}

function tell(webview: WebContents, files: LoadedFiles, isKept: boolean): void {
  if (webview.isDestroyed()) return;
  const { hostWebContents, id } = webview;
  const loaded: PageFiles = {
    webContentsId: id,
    pageMark: files.pageMark,
    isKept,
    files: [...files.noted].flatMap(([path, { isKnown, mark }]) =>
      isKnown ? [{ path, mark }] : [],
    ),
  };
  if (hostWebContents) safeSend(hostWebContents, EVENT_CHANNELS.pageFiles, loaded);
}
