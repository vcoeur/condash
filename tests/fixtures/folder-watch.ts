import type { ElectronApplication } from '@playwright/test';

/**
 * Change what happens when main watches one more folder: `refused`, as when the system has no
 * watch left, or `silent`, watched without ever a word of what changes.
 */
export async function breakFolderWatch(
  app: ElectronApplication,
  how: 'refused' | 'silent',
): Promise<void> {
  await app.evaluate((_electron, how) => {
    const { EventEmitter } = process.getBuiltinModule('node:events');
    process.getBuiltinModule('node:fs').watch = (() => {
      if (how === 'refused') {
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      }
      return Object.assign(new EventEmitter(), { close: () => undefined });
    }) as unknown as typeof import('node:fs').watch;
  }, how);
}

/** Count from now on the folders that main watches one by one, and no longer does. */
export async function countFolderWatches(app: ElectronApplication): Promise<() => Promise<number>> {
  await app.evaluate(() => {
    const fs = process.getBuiltinModule('node:fs');
    const slot = globalThis as unknown as { openWatches: number };
    slot.openWatches = 0;
    const watch = fs.watch as (...args: unknown[]) => import('node:fs').FSWatcher;
    fs.watch = ((...args: unknown[]) => {
      const watcher = watch(...args);
      slot.openWatches += 1;
      watcher.once('close', () => (slot.openWatches -= 1));
      return watcher;
    }) as unknown as typeof fs.watch;
  });
  return () => app.evaluate(() => (globalThis as unknown as { openWatches: number }).openWatches);
}
