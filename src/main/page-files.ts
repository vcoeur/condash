import { posix } from 'node:path';
import type { WebContents } from 'electron';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import type { ContentMark, PageFiles } from '../shared/types';
import { contentMark } from './content-mark';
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
 *
 * @param isPage The file is the page itself: it starts afresh. The app follows that one by
 *   itself, and is told what it held.
 */
export function notePageFile(
  webview: WebContents,
  address: string,
  isPage: boolean,
  conception: string | null,
): void {
  let files = loadedFiles.get(webview);
  if (isPage || !files) {
    clearTimeout(files?.timer ?? undefined);
    files = { pageMark: undefined, noted: new Map(), timer: null };
    loadedFiles.set(webview, files);
  }
  if (isPage) {
    tellSoon(webview, files);
    void notePage(webview, files, address, conception);
  } else if (conception && address.length <= MOST_ADDRESS_LENGTH) {
    const path = pathOfAddress(address);
    // No `..` is answered, so the page has loaded nothing there.
    if (!path || path.split(/[\\/]/).includes('..')) return;
    // As the events name it: a page can write `parts//one.svg`.
    const plain = posix.normalize(path);
    if (isUnder(plain, conception)) void noteFile(webview, files, plain, conception);
  }
}

async function notePage(
  webview: WebContents,
  files: LoadedFiles,
  address: string,
  conception: string | null,
): Promise<void> {
  const path = pathOfAddress(address);
  if (!path || !conception) return;
  files.pageMark = (await contentMark(path, conception)) ?? null;
  tellSoon(webview, files);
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
    // The page may have gone, or started afresh.
    if (webview.isDestroyed() || loadedFiles.get(webview) !== files) return;
    const { hostWebContents, id } = webview;
    const loaded: PageFiles = {
      webContentsId: id,
      pageMark: files.pageMark,
      files: [...files.noted].flatMap(([path, { isKnown, mark }]) =>
        isKnown ? [{ path, mark }] : [],
      ),
    };
    if (hostWebContents) safeSend(hostWebContents, EVENT_CHANNELS.pageFiles, loaded);
  }, TOLD_AFTER_MS);
}
