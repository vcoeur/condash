import { createEffect, on, onCleanup, untrack } from 'solid-js';
import type { TreeEvent } from '@shared/types';
import { toPosix } from '@shared/path';

/**
 * Whether a file, or something in a folder, may have changed.
 *
 * @param events What the watcher sent.
 * @param path The file or the folder.
 * @returns Also true for an event without a path that can concern it: a lost watcher, or
 *   for something under `projects/`, a folder that came or went.
 */
export function mayHaveChanged(events: readonly TreeEvent[], path: string): boolean {
  const target = toPosix(path);
  return events.some((event) => {
    if (event.kind === 'unknown') return true;
    if (event.kind === 'projects-reload') return target.includes('/projects/');
    if (event.kind === 'ignore') return false;
    const changed = toPosix((event.kind === 'project' && event.changedPath) || event.path);
    return changed === target || changed.startsWith(`${target}/`);
  });
}

/** Folders that the watcher skips: `local/` of the resources, builds, packages, dot folders. */
const UNWATCHED = /\/(local|node_modules|dist|target|\.[^/]+)\//;

export interface PathFollower {
  events: () => readonly TreeEvent[] | undefined;
  /** The file or folder on show, null when the watcher does not know it. */
  path: () => string | null;
  /** False while the surface is hidden or busy. The read waits until it is true. */
  mayRead: () => boolean;
  /** Read again. Never two at once: changes during a read lead to one more. */
  read: () => Promise<unknown>;
  /** False when a read shows the file again even if it is the same. */
  isCheckedOnFocus?: boolean;
}

/**
 * Read a surface again when what it shows changes on disk. What the watcher skips is
 * checked when the window gets the focus.
 *
 * @returns Marks the surface as out of date, for a reason the watcher does not tell.
 */
export function followPath(follower: PathFollower): () => void {
  let isOutOfDate = false;
  let isReading = false;
  let isDisposed = false;
  onCleanup(() => (isDisposed = true));

  const readIfNeeded = async (): Promise<void> => {
    if (!isOutOfDate || isReading || isDisposed || !untrack(follower.mayRead)) return;
    isOutOfDate = false;
    isReading = true;
    try {
      await untrack(follower.read);
    } finally {
      isReading = false;
    }
    void readIfNeeded();
  };
  const markOutOfDate = (): void => {
    isOutOfDate = true;
    void readIfNeeded();
  };

  createEffect(
    on(
      follower.events,
      (events) => {
        const path = follower.path();
        if (events && path !== null && mayHaveChanged(events, path)) markOutOfDate();
      },
      { defer: true },
    ),
  );
  if (follower.isCheckedOnFocus !== false) {
    onCleanup(
      window.condash.onWindowFocus(() => {
        const path = untrack(follower.path);
        if (path !== null && UNWATCHED.test(toPosix(path))) markOutOfDate();
      }),
    );
  }
  createEffect(() => {
    if (follower.mayRead()) void readIfNeeded();
  });
  return markOutOfDate;
}
