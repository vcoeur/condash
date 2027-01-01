import { createRoot, createSignal } from 'solid-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentMark, PageFile, PageFiles, TreeEvent } from '@shared/types';
import { createChangedPageFiles } from './page-files';

const PAGE = '/tree/resources/page.html';
const STYLE = '/tree/resources/page.css';
const IMAGE = '/tree/resources/one.svg';

/** What the files hold now, and which were asked for. */
let disk: Record<string, ContentMark>;
let reads: string[];
let followed: Set<string>;
let tell: (loaded: PageFiles) => void;

beforeEach(() => {
  disk = { [STYLE]: 'style 1', [IMAGE]: 'image 1' };
  reads = [];
  followed = new Set();
  vi.stubGlobal('window', {
    condash: {
      onPageFiles: (callback: typeof tell) => {
        tell = callback;
        return () => undefined;
      },
      contentMark: async (path: string) => {
        reads.push(path);
        return disk[path];
      },
      followOnScreen: async (path: string) => {
        followed.add(path);
        return false;
      },
      unfollowOnScreen: async (path: string) => void followed.delete(path),
    },
  });
});

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
const LOADED: PageFile[] = [
  { path: STYLE, mark: 'style 1' },
  { path: IMAGE, mark: 'image 1' },
];

function setUp() {
  const [events, setEvents] = createSignal<TreeEvent[]>([]);
  const onChange = vi.fn();
  const files = createRoot(() =>
    createChangedPageFiles({ path: () => PAGE, events, shows: (id) => id === 7, onChange }),
  );
  const load = async (
    loaded: PageFile[],
    webContentsId = 7,
    pageMark?: ContentMark,
    isKept = false,
  ): Promise<void> => {
    reads.length = 0;
    tell({ webContentsId, pageMark, isKept, files: loaded });
    await nextTask();
  };
  const change = async (path: string, mark: ContentMark): Promise<void> => {
    disk[path] = mark;
    setEvents([{ kind: 'resources', op: 'change', path }]);
    await nextTask();
  };
  return { ...files, onChange, load, change };
}

describe('createChangedPageFiles', () => {
  it('reads again only the files that are new or whose mark changed', async () => {
    const { load, onChange } = setUp();
    await load(LOADED);
    expect(reads).toEqual([STYLE, IMAGE]);
    await load([...LOADED]);
    expect(reads).toEqual([]);
    await load([LOADED[0], { path: IMAGE, mark: 'image 0' }]);
    expect(reads).toEqual([IMAGE]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('tells the files that differ from what the page loaded, until they are the same', async () => {
    const { load, change, changedFiles, onChange } = setUp();
    await load(LOADED);
    await change(IMAGE, null);
    expect([...changedFiles]).toEqual([[IMAGE, null]]);
    await change(IMAGE, 'image 1');
    expect(changedFiles.size).toBe(0);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('compares the page with what it was loaded from, once that is known', async () => {
    const { load, isPageOld, startAfresh, onChange } = setUp();
    disk[PAGE] = 'whole';
    await load([], 7, 'whole');
    expect(await isPageOld()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    // Loaded while it was empty: it is old, though its file is as it was the time before.
    startAfresh();
    expect(await isPageOld()).toBe(false);
    await load([], 7, 'empty');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(await isPageOld()).toBe(true);
    await load([], 7, 'empty');
    expect(onChange).toHaveBeenCalledTimes(1);

    await load([], 7, null);
    expect(await isPageOld()).toBe(true);
    // Nothing better to load.
    for (const mark of [null, undefined]) {
      disk[PAGE] = mark;
      expect(await isPageOld()).toBe(false);
    }
  });

  it('gets back the changed files that it forgot for a load, when the page stays', async () => {
    const { load, change, changedFiles, isPageOld, startAfresh } = setUp();
    disk[PAGE] = 'whole';
    await load(LOADED, 7, 'whole');
    await change(IMAGE, 'image 2');
    startAfresh();
    expect(changedFiles.size).toBe(0);
    // It went meanwhile: the last thing known of a file counts.
    await change(STYLE, null);
    await load(LOADED, 7, 'whole', true);
    expect(new Map(changedFiles)).toEqual(
      new Map([
        [STYLE, null],
        [IMAGE, 'image 2'],
      ]),
    );
    expect(await isPageOld()).toBe(false);

    // The page is loaded for good: the files are those that it has now.
    startAfresh();
    const now = [{ path: IMAGE, mark: 'image 2' }];
    await load(now, 7, 'whole');
    expect(changedFiles.size).toBe(0);
    await load(now, 7, 'whole', true);
    expect(changedFiles.size).toBe(0);
  });

  it('takes the files of a new webview as they are when it starts, until it tells them', async () => {
    const { load, change, changedFiles, startAfresh, onChange } = setUp();
    await load(LOADED);
    await change(IMAGE, 'image 2');
    await change(STYLE, null);
    startAfresh(true);
    onChange.mockClear();
    await change(IMAGE, 'image 2');
    await change(STYLE, null);
    expect(changedFiles.size).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
    await change(IMAGE, 'image 1');
    expect([...changedFiles]).toEqual([[IMAGE, 'image 1']]);
  });

  it('leaves the page alone when a file cannot be read now', async () => {
    const { load, change, changedFiles, onChange } = setUp();
    await load(LOADED);
    await change(IMAGE, undefined);
    expect(changedFiles.size).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('follows nothing more once the page is gone, and nothing of another page', async () => {
    const { load, change, changedFiles, forgetFiles } = setUp();
    await load(LOADED, 8);
    expect(followed.size).toBe(0);
    await load(LOADED);
    await change(IMAGE, 'image 2');
    expect(followed).toEqual(new Set([STYLE, IMAGE]));
    forgetFiles();
    expect(followed.size).toBe(0);
    expect(changedFiles.size).toBe(0);
  });
});
