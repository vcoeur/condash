import { createEffect, createSignal, mapArray, onCleanup } from 'solid-js';
import type { ContentMark, PageFile, TreeEvent } from '@shared/types';
import { followPath } from './path-changes';

/**
 * Follow the files that the page of a webview has loaded, such as its images.
 *
 * @param page.path Its own file, which is not followed here.
 * @param page.shows Whether a webview is the one of the page.
 * @returns `changedFiles`, those that differ now from what the page loaded, null for one that
 *   is gone; `isPageOld`, whether its own file differs from what it was loaded from;
 *   `startAfresh`, for when it is loaded again, in the same webview or in a new one; and
 *   `forgetFiles`, for when the page goes.
 */
export function createChangedPageFiles(page: {
  path: () => string;
  events: () => readonly TreeEvent[] | undefined;
  shows: (webContentsId: number) => boolean;
  onChange: () => void;
}): {
  changedFiles: Map<string, string | null>;
  isPageOld: () => Promise<boolean>;
  startAfresh: (isNewWebview?: boolean) => void;
  forgetFiles: () => void;
} {
  const [files, setFiles] = createSignal<PageFile[]>([]);
  const changedFiles = new Map<string, string | null>();
  /** What the last `startAfresh` took away, for a page that stays after all. */
  let forgotten: [string, string | null][] = [];
  const followed = new Map<string, () => void>();
  let pageMark: ContentMark;
  /** `isPageOld` was asked before main had told what the page was loaded from. */
  let isAskedTooSoon = false;
  onCleanup(
    window.condash.onPageFiles(({ webContentsId, pageMark: loadedMark, isKept, files: loaded }) => {
      if (!page.shows(webContentsId)) return;
      pageMark = loadedMark;
      for (const [path, mark] of isKept ? forgotten : [])
        if (!changedFiles.has(path)) changedFiles.set(path, mark);
      forgotten = [];
      const paths = new Set(loaded.map(({ path }) => path));
      for (const path of changedFiles.keys()) if (!paths.has(path)) changedFiles.delete(path);
      const marks = new Map(files().map(({ path, mark }) => [path, mark]));
      setFiles(loaded);
      // The page can have many files, and main tells them all each time. A new one is read
      // as it starts to be followed.
      for (const { path, mark } of loaded)
        if (marks.has(path) && marks.get(path) !== mark) followed.get(path)?.();
      if (isAskedTooSoon && pageMark !== undefined) page.onChange();
    }),
  );

  const follow = (path: string): void => {
    const read = async (): Promise<void> => {
      const mark = await window.condash.contentMark(path, true);
      const loaded = files().find((file) => file.path === path);
      // One that cannot be read now is no reason to load the page again.
      if (!loaded || mark === undefined) return;
      const isSame = loaded.mark === mark;
      if (isSame && !changedFiles.delete(path)) return;
      if (!isSame) changedFiles.set(path, mark);
      page.onChange();
    };
    const markOutOfDate = followPath({
      events: page.events,
      path: () => path,
      mayRead: () => true,
      read,
    });
    followed.set(path, markOutOfDate);
    onCleanup(() => followed.delete(path));
    // It may have changed since the page asked for it.
    markOutOfDate();
  };
  createEffect(mapArray(() => files().map(({ path }) => path), follow));

  const isPageOld = async (): Promise<boolean> => {
    const mark = await window.condash.contentMark(page.path());
    isAskedTooSoon = pageMark === undefined;
    return typeof mark === 'string' && !isAskedTooSoon && mark !== pageMark;
  };
  const startAfresh = (isNewWebview = false): void => {
    // It can be stopped before main tells its files: until then, they are as it finds them.
    if (isNewWebview)
      setFiles((old) =>
        old.map((file) =>
          changedFiles.has(file.path) ? { ...file, mark: changedFiles.get(file.path) } : file,
        ),
      );
    forgotten = [...changedFiles];
    changedFiles.clear();
    pageMark = undefined;
  };
  const forgetFiles = (): void => {
    startAfresh();
    forgotten = [];
    setFiles([]);
  };
  return { changedFiles, isPageOld, startAfresh, forgetFiles };
}
