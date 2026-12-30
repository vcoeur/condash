import type { ElectronApplication } from '@playwright/test';

/**
 * Leave the window of condash for another one, and come back. The app hears one `focus`, once
 * `whileAway` is done.
 *
 * Electron tells the focus as soon as it asks for it. What the X server says of the leaving can
 * come after that, and gives a second `blur` and `focus` that nothing announces. That `focus` is
 * kept from the app, as is any other from the first call on; a `blur` always passes.
 */
export async function leaveAndComeBack(
  app: ElectronApplication,
  whileAway: () => Promise<unknown> = async () => undefined,
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }) => {
    const [main] = BrowserWindow.getAllWindows();
    const shared = globalThis as unknown as {
      otherWindow: Electron.BrowserWindow;
      nextFocus?: { isAwaited: boolean };
    };
    if (!shared.nextFocus) {
      const nextFocus = { isAwaited: false };
      shared.nextFocus = nextFocus;
      const emit = main.emit.bind(main);
      main.emit = (name, ...args) => {
        if (name === 'focus') {
          if (!nextFocus.isAwaited) return false;
          nextFocus.isAwaited = false;
        }
        return emit(name, ...args);
      };
    }
    main.focus();
    const left = new Promise((resolve) => main.once('blur', () => resolve(null)));
    shared.otherWindow = new BrowserWindow({ width: 200, height: 200 });
    shared.otherWindow.focus();
    await left;
  });
  await whileAway();
  await app.evaluate(async ({ BrowserWindow }) => {
    const { otherWindow, nextFocus } = globalThis as unknown as {
      otherWindow: Electron.BrowserWindow;
      nextFocus: { isAwaited: boolean };
    };
    const main = BrowserWindow.getAllWindows().find((window) => window !== otherWindow)!;
    const back = new Promise((resolve) => main.once('focus', () => resolve(null)));
    nextFocus.isAwaited = true;
    main.focus();
    await back;
    // Only now: Electron often crashes when the window that has the focus is destroyed.
    otherWindow.destroy();
  });
}
