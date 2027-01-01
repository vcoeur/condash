import { webContents, type Session, type WebContents } from 'electron';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import { createFloodCounter } from './flood-counter';
import { createJobLimiter } from './job-limiter';
import { notePageFile } from './page-files';
import { safeSend } from './safe-send';

/** Far above what a busy page sends, far below what blocks the main process. */
const MAX_EVENTS_PER_SECOND = 1000;

/** Higher, because a gallery asks for all its images at once. */
const MAX_FILE_REQUESTS_PER_SECOND = 2000;

interface WebviewLoad {
  countEvent: () => void;
  countFileRequest: () => void;
  stop: () => void;
}

const loads = new WeakMap<WebContents, WebviewLoad>();

/**
 * End the process of a page from outside. `forcefullyCrashRenderer()` makes the
 * page crash itself, and its process can then stay behind while the system
 * writes a crash report.
 */
function killPage(webview: WebContents): void {
  const processId = webview.getOSProcessId();
  // 0 means no process, but would signal condash's own process group.
  if (processId <= 0) return;
  try {
    process.kill(processId, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/**
 * Bound what the page in a webview can make the main process do: each event,
 * permission call and file request is handled here, so enough of them freeze
 * the whole app. A page over a limit is ended.
 */
export function limitWebviewLoad(webview: WebContents): void {
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    const { hostWebContents, id } = webview;
    killPage(webview);
    if (hostWebContents) safeSend(hostWebContents, EVENT_CHANNELS.previewStopped, id);
  };
  const countEvent = createFloodCounter(MAX_EVENTS_PER_SECOND, stop);
  const countFileRequest = createFloodCounter(MAX_FILE_REQUESTS_PER_SECOND, stop);
  loads.set(webview, { countEvent, countFileRequest, stop });
  webview.on('console-message', countEvent);
  webview.on('page-title-updated', countEvent);
  webview.on('page-favicon-updated', countEvent);
  webview.on('did-change-theme-color', countEvent);
  webview.on('did-navigate-in-page', countEvent);
  webview.on('will-navigate', countEvent);
}

/** Count a call that a page made outside the events of its webview. */
export function countWebviewCall(webview: WebContents): void {
  loads.get(webview)?.countEvent();
}

/** Says who asks for a file, and whether as its page. The protocol handler is not told, and two
 *  webviews can ask for one address. A page cannot write it: its policy lets no `fetch` out. */
const ASKER_HEADER = 'X-Condash-Asker';

/**
 * Count the file requests of each webview, without delaying any, and tell the
 * protocol handler, which comes next, who asks.
 */
export function watchFileRequests({ webRequest }: Session, conception: () => string | null): void {
  webRequest.onBeforeSendHeaders(
    { urls: ['condash-file://*/*'] },
    ({ url, webContents: asker, resourceType, requestHeaders }, send) => {
      // None for a frame that is already gone.
      if (!asker) return send({});
      const isPage = resourceType === 'mainFrame';
      send({ requestHeaders: { ...requestHeaders, [ASKER_HEADER]: `${asker.id} ${isPage}` } });
      const load = loads.get(asker);
      load?.countFileRequest();
      if (load && !isPage) notePageFile(asker, url, conception());
    },
  );
}

/** Few at a time: more load no faster, and delay the files of the app. */
const FILE_REQUEST_LIMITS = { running: 8, waiting: 2000 };
const limitForApp = createJobLimiter(FILE_REQUEST_LIMITS);
const limitForPages = createJobLimiter(FILE_REQUEST_LIMITS);

/**
 * Answer a file request once few enough others are being answered. The app's own
 * files do not wait behind those of a previewed page, and a page that asks faster
 * than it is answered is ended.
 *
 * A place covers the work until the answer is ready, not the reading of its
 * content, so a paused video holds none.
 *
 * @param request What is asked for.
 * @param answer Does the work. It is given the webview that asks for its page.
 * @returns The answer, or `undefined` when too many wait or the page has ended.
 */
export async function limitFileRequest(
  request: Request,
  answer: (loadedIn?: WebContents) => Promise<Response>,
): Promise<Response | undefined> {
  const [id, isPage] = request.headers.get(ASKER_HEADER)?.split(' ') ?? [];
  const asker = id === undefined ? undefined : webContents.fromId(Number(id));
  if (id !== undefined && !asker) return undefined;
  const hasEnded = (): boolean => !!asker && (asker.isDestroyed() || asker.isCrashed());
  if (hasEnded()) return undefined;
  if (asker?.getType() === 'window') return limitForApp(() => answer());
  const result = await limitForPages(async () =>
    hasEnded() ? undefined : answer(isPage === 'true' ? asker : undefined),
  );
  // Too many wait. A busy main process counts too few in a second to notice.
  if (!result && asker && !hasEnded()) loads.get(asker)?.stop();
  return result;
}
