import { app, BrowserWindow, dialog } from 'electron';
import type { LeaveAction } from '../shared/api';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import { safeSend } from './safe-send';

/** What Chromium gave a busy page to answer and then to close, before the switch below. */
const SIGNAL_GRACE_MS = 1000;
/** How long a page that is asked to close can be busy before the user is told. */
const PATIENCE_MS = 5000;

let isQuitting = false;
let mustLeave = false;
/** Asked by the menu, and not answered yet. */
let isReloading = false;

// Without it, Chromium takes 500 ms without an answer for a yes, and a page that is only busy
// loses its unsaved text. Nothing else ends the wait: see `askWhetherToWait` and `obeySignals`.
app.commandLine.appendSwitch('disable-hang-monitor');

app.on('before-quit', () => {
  isQuitting = true;
});

/**
 * Quit without asking the page when a signal ends the session: nobody may be there to
 * answer. Call it once the app is ready, since Electron installs its own handlers before.
 * A busy page has a moment to end, and a frozen one does not hold the app.
 * Only the first signal is caught, so a second one ends an app that does not manage to quit.
 */
export function obeySignals(): void {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.once(signal, () => {
      mustLeave = true;
      app.quit();
      setTimeout(() => {
        for (const window of BrowserWindow.getAllWindows()) window.destroy();
      }, SIGNAL_GRACE_MS);
    });
  }
}

/** Reload the page, unless it refuses. A close asked meanwhile comes after it. */
export function reloadPage(window: BrowserWindow): void {
  isReloading = true;
  window.reload();
}

/**
 * Tell the page what it refused, so that it asks about its unsaved text and then does it
 * again. The page alone decides, in its `beforeunload`, however late it answers. The user
 * can stop waiting for a page that does not answer a close or a quit; one that has crashed
 * refuses nothing.
 */
export function reportRefusedLeave(window: BrowserWindow): void {
  let isClosing = false;
  let patience: NodeJS.Timeout | undefined;
  let question: AbortController | null = null;
  const stopWaiting = (): void => {
    isClosing = false;
    isReloading = false;
    clearTimeout(patience);
    patience = undefined;
    question?.abort();
  };
  /** A question would not be seen in a window that is minimised, hidden or elsewhere. */
  const bringForward = (): void => {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  const askWhetherToWait = async (): Promise<void> => {
    patience = undefined;
    if (mustLeave || question) return;
    question = new AbortController();
    bringForward();
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      title: 'condash',
      message: 'condash is not responding',
      detail:
        'It may only be busy. If you wait, it closes when it can, and asks first about ' +
        'unsaved text. If you do not wait, unsaved text is lost.',
      buttons: ['Wait', isQuitting ? 'Quit anyway' : 'Close anyway'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: question.signal,
    });
    question = null;
    // The page can have answered at the same moment.
    if (response === 1 && isClosing) window.destroy();
  };
  window.on('close', (event) => {
    // Asked again a moment later, Electron closes a page without the answer it waits for.
    if ((isClosing || isReloading) && !mustLeave) event.preventDefault();
    isClosing = true;
    patience ??= setTimeout(() => void askWhetherToWait(), PATIENCE_MS);
  });
  window.on('closed', () => {
    stopWaiting();
    // A close that was prevented has made Electron forget the quit.
    if (isQuitting) app.quit();
  });
  window.webContents.on('did-navigate', () => {
    if (!isReloading) return;
    const wasAskedToClose = isClosing;
    stopWaiting();
    if (wasAskedToClose) window.close();
  });
  // It crashed before it answered, and loads again: nothing is asked of the new page.
  window.webContents.on('render-process-gone', () => {
    isQuitting = false;
    stopWaiting();
  });
  window.webContents.on('will-prevent-unload', (event) => {
    if (mustLeave) {
      event.preventDefault();
      return;
    }
    const refused: LeaveAction = isQuitting ? 'quit' : isClosing ? 'close' : 'reload';
    isQuitting = false;
    stopWaiting();
    bringForward();
    safeSend(window.webContents, EVENT_CHANNELS.leaveRefused, refused);
  });
}
