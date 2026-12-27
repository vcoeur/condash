import { app, type Input, type WebContents } from 'electron';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import type { PageKey } from '../shared/api';
import { safeSend } from './safe-send';

/** Press Escape in the app instead, which closes its top dialog. */
function pressEscapeInApp(host: WebContents): void {
  host.focus();
  host.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
}

/** Keys that move the focus or the caret, or edit text. Main cannot know whether a field
 *  of the page has the focus. */
const KEPT_BY_PAGE = new Set([
  'Tab',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Backspace',
  'Delete',
  'Enter',
]);

/**
 * Let the app hear the keys that it may answer while a page has the keyboard, the PDF
 * viewer included. Main hears them before the page, which may block keys or hang, and
 * only those really pressed: a script of the page cannot make one.
 *
 * Escape is taken from the page. A key pressed with Ctrl, Alt or Cmd goes to both, since
 * main cannot tell a shortcut of the app from one of the page, except those of
 * `KEPT_BY_PAGE`. No other key is passed.
 */
export function shareKeysOfWebview(webview: WebContents): void {
  const passedDown = new Set<string>();
  const isPassed = ({ type, key, code, control, alt, meta, isAutoRepeat }: Input): boolean => {
    // Its release may come after that of Ctrl.
    if (type === 'keyUp') return passedDown.delete(code);
    // Once Ctrl is up, a key still held repeats without it.
    if (!isAutoRepeat) passedDown.delete(code);
    if (type !== 'keyDown' || KEPT_BY_PAGE.has(key) || !(control || alt || meta)) return false;
    passedDown.add(code);
    return true;
  };
  webview.on('before-input-event', (event, input) => {
    const host = webview.hostWebContents;
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault();
      if (host) pressEscapeInApp(host);
    } else if (isPassed(input) && host) {
      const pageKey: PageKey = {
        type: input.type === 'keyUp' ? 'keyup' : 'keydown',
        key: input.key,
        code: input.code,
        ctrlKey: input.control,
        shiftKey: input.shift,
        altKey: input.alt,
        metaKey: input.meta,
        repeat: input.isAutoRepeat,
      };
      safeSend(host, EVENT_CHANNELS.pageKey, pageKey);
    }
  });
}

/** Tell a window that it lost the keyboard: its own page is not told while a webview has
 *  the focus, and would wait for the release of a held key. */
export function reportLostKeyboard(): void {
  app.on('browser-window-blur', (_event, { webContents }) => {
    safeSend(webContents, EVENT_CHANNELS.pageKey, null);
  });
}
