import { createEffect, createMemo, on, onCleanup, untrack } from 'solid-js';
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

export interface PathFollower {
  events: () => readonly TreeEvent[] | undefined;
  /** The file or folder on show, null when the watcher does not know it. */
  path: () => string | null;
  /** False while the surface is hidden. It is on screen by default. */
  isOnScreen?: () => boolean;
  /** False while the surface is hidden or busy. The read waits until it is true. */
  mayRead: () => boolean;
  /** Read again. Never two at once: changes during a read lead to one more. */
  read: () => Promise<unknown>;
}

/**
 * Read a surface again when what it shows changes on disk. Main is told what is on screen:
 * it follows that also in the folders that its watcher leaves out, and only meanwhile.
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
  const pathOnScreen = createMemo(() =>
    follower.isOnScreen?.() === false ? null : follower.path(),
  );
  createEffect(
    on(pathOnScreen, (path) => {
      if (path === null) return;
      let isFollowed = true;
      onCleanup(() => {
        isFollowed = false;
        void window.condash.unfollowOnScreen(path).catch(() => undefined);
      });
      window.condash.followOnScreen(path).then(
        // It may have changed between its last read and now.
        (mustReadAgain) => {
          if (mustReadAgain && isFollowed) markOutOfDate();
        },
        () => undefined,
      );
    }),
  );
  createEffect(() => {
    if (follower.mayRead()) void readIfNeeded();
  });
  return markOutOfDate;
}
