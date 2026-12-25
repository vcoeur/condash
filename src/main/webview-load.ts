import type { Session, WebContents } from 'electron';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import { createFloodCounter } from './flood-counter';
import { createRequestQueue, type RequestQueue } from './request-queue';
import { safeSend } from './safe-send';

/** Far above what a busy page sends, far below what blocks the main process. */
const MAX_EVENTS_PER_SECOND = 1000;

/** A gallery asks for all its images at once: they wait, and all load. */
const REQUEST_LIMITS = { running: 50, waiting: 5000 };

interface WebviewLoad {
  countEvent: () => void;
  requests: RequestQueue;
}

const loads = new WeakMap<WebContents, WebviewLoad>();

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
    webview.forcefullyCrashRenderer();
    safeSend(hostWebContents, EVENT_CHANNELS.previewStopped, id);
  };
  const countEvent = createFloodCounter(MAX_EVENTS_PER_SECOND, stop);
  loads.set(webview, { countEvent, requests: createRequestQueue(REQUEST_LIMITS, stop) });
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

/**
 * Hold back the file requests of each webview, and let those of the app pass.
 * `protocol.handle` cannot do it: it does not know which page asks.
 */
export function limitWebviewRequests({ webRequest }: Session): void {
  const filter = { urls: ['condash-file://*/*'] };
  const requestsOf = (webContents?: WebContents): RequestQueue | undefined =>
    webContents && loads.get(webContents)?.requests;
  webRequest.onBeforeRequest(filter, ({ id, webContents }, answer) => {
    const requests = requestsOf(webContents);
    if (requests) requests.add(id, () => answer({}));
    else answer({});
  });
  webRequest.onCompleted(filter, ({ id, webContents }) => requestsOf(webContents)?.end(id));
  webRequest.onErrorOccurred(filter, ({ id, webContents }) => requestsOf(webContents)?.end(id));
}
