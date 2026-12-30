import type { ElectronApplication } from '@playwright/test';

/** Leave the window of condash for another one, and come back. */
export async function leaveAndComeBack(
  app: ElectronApplication,
  whileAway: () => Promise<unknown> = async () => undefined,
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }) => {
    const [main] = BrowserWindow.getAllWindows();
    main.focus();
    const left = new Promise((resolve) => main.once('blur', () => resolve(null)));
    const other = new BrowserWindow({ width: 200, height: 200 });
    Object.assign(globalThis, { otherWindow: other });
    other.focus();
    await left;
  });
  await whileAway();
  await app.evaluate(async ({ BrowserWindow }) => {
    const { otherWindow } = globalThis as unknown as { otherWindow: Electron.BrowserWindow };
    const main = BrowserWindow.getAllWindows().find((window) => window !== otherWindow)!;
    const back = new Promise((resolve) => main.once('focus', () => resolve(null)));
    main.focus();
    await back;
    // Only now: Electron often crashes when the window that has the focus is destroyed.
    otherWindow.destroy();
  });
}
