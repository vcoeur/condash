import { app, type BrowserWindow } from 'electron';
import type { LeaveAction } from '../shared/api';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import { safeSend } from './safe-send';

let isQuitting = false;
let mustLeave = false;

app.on('before-quit', () => {
  isQuitting = true;
});

/**
 * Quit without asking the page when a signal ends the session: nobody may be there to
 * answer. Call it once the app is ready, since Electron installs its own handlers before.
 * Only the first signal is caught, so a second one ends an app that does not manage to quit.
 */
export function obeySignals(): void {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.once(signal, () => {
      mustLeave = true;
      app.quit();
    });
  }
}

/**
 * Tell the page what it refused, so that it asks about its unsaved text and then does it
 * again. The page alone decides, in its `beforeunload`: one that is frozen or has crashed
 * refuses nothing.
 */
export function reportRefusedLeave(window: BrowserWindow): void {
  let isClosing = false;
  window.on('close', () => {
    isClosing = true;
  });
  // It crashed before it answered, and loads again: nothing is asked of the new page.
  window.webContents.on('render-process-gone', () => {
    isQuitting = false;
    isClosing = false;
  });
  window.webContents.on('will-prevent-unload', (event) => {
    if (mustLeave) {
      event.preventDefault();
      return;
    }
    const refused: LeaveAction = isQuitting ? 'quit' : isClosing ? 'close' : 'reload';
    isQuitting = false;
    isClosing = false;
    // Its question would not be seen in a window that is minimised, hidden or elsewhere.
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    safeSend(window.webContents, EVENT_CHANNELS.leaveRefused, refused);
  });
}
