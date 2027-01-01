import { EventEmitter } from 'node:events';
import {
  createReadStream,
  mkdirSync,
  mkdtempSync,
  promises,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageFiles } from '../shared/types';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import { contentMark } from './content-mark';
import { answerPage, notePageFile, pathOfAddress } from './page-files';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

let root: string;
let conception: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'condash-page-files-'));
  conception = join(root, 'conception');
  mkdirSync(conception);
  vi.mocked(createReadStream).mockClear();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const addressOf = (path: string): string => `condash-file://${encodeURI(path)}`;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A webview and what the app was told of its files, one entry for each time. */
function webviewOf(id: number): { webview: WebContents; told: PageFiles[] } {
  const told: PageFiles[] = [];
  const app = {
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (channel: string, files: PageFiles) => {
      expect(channel).toBe(EVENT_CHANNELS.pageFiles);
      told.push(files);
    },
  };
  const webview = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    hostWebContents: app,
  });
  return { webview: webview as unknown as WebContents, told };
}

function writeIn(name: string, content: string): string {
  const path = join(conception, name);
  writeFileSync(path, content);
  return path;
}

describe('pathOfAddress', () => {
  it('gives the path of an address, whose first folder Chromium takes for a host', () => {
    expect(pathOfAddress('condash-file://home/me/a%20page/one.svg')).toBe(
      '/home/me/a page/one.svg',
    );
    expect(pathOfAddress('condash-file:///home/me/one.svg?v=2#top')).toBe('/home/me/one.svg');
  });

  it('gives null for what is no address', () => {
    expect(pathOfAddress('one.svg')).toBeNull();
    expect(pathOfAddress('condash-file://home/%E0%A4%A')).toBeNull();
  });
});

describe('notePageFile', () => {
  it('tells the app the files of a page, each with its mark, and that of the page', async () => {
    const page = writeIn('page.html', '<h1>page</h1>');
    const pageMark = await contentMark(page, conception);
    const style = writeIn('page.css', 'h1 { color: red }');
    const image = writeIn('one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    await answerPage(webview, page, page);
    notePageFile(webview, addressOf(style), conception);
    notePageFile(webview, addressOf(image), conception);
    notePageFile(webview, addressOf(style), conception);

    const files = [
      { path: style, mark: await contentMark(style, conception) },
      { path: image, mark: await contentMark(image, conception) },
    ];
    await vi.waitFor(() =>
      expect(told.at(-1)).toEqual({ webContentsId: 7, pageMark, isKept: false, files }),
    );
  });

  it('gives a file the path that the events have, however the page writes it', async () => {
    mkdirSync(join(conception, 'parts'));
    const image = writeIn('parts/one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    for (const way of ['parts//one.svg', 'parts///one.svg', 'parts%2F.%2Fone.svg'])
      notePageFile(webview, `${addressOf(conception)}/${way}`, conception);
    await vi.waitFor(() => expect(told).not.toHaveLength(0));
    expect(told.at(-1)?.files.map(({ path }) => path)).toEqual([image]);
  });

  it('forgets the files of the page before when the page starts afresh', async () => {
    const style = writeIn('page.css', 'h1 { color: red }');
    const image = writeIn('one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    const paths = (): string[] | undefined => told.at(-1)?.files.map(({ path }) => path);
    notePageFile(webview, addressOf(style), conception);
    await vi.waitFor(() => expect(paths()).toEqual([style]));

    const page = writeIn('page.html', '<h1>page</h1>');
    await answerPage(webview, page, page);
    notePageFile(webview, addressOf(image), conception);
    await vi.waitFor(() => expect(paths()).toEqual([image]));
  });

  it('notes 500 files of a page at most', async () => {
    const paths = Array.from({ length: 600 }, (_, index) => join(conception, `${index}.svg`));
    writeFileSync(paths[0], '<svg/>');
    const { webview, told } = webviewOf(7);
    for (const path of paths) notePageFile(webview, addressOf(path), conception);
    await vi.waitFor(() =>
      expect(told.at(-1)?.files.map(({ path }) => path)).toEqual(paths.slice(0, 500)),
    );

    // One that is already noted is no new file.
    writeFileSync(paths[0], '<svg />');
    notePageFile(webview, addressOf(paths[0]), conception);
    const mark = await contentMark(paths[0], conception);
    await vi.waitFor(() => expect(told.at(-1)?.files[0].mark).toBe(mark));
  });

  it('reads a file once for all the requests that come meanwhile', async () => {
    const image = writeIn('one.svg', 'x'.repeat(4_000_000));
    const { webview, told } = webviewOf(7);
    for (let count = 0; count < 300; count += 1) {
      notePageFile(webview, `${addressOf(image)}?${count}`, conception);
    }
    await vi.waitFor(() => expect(told.at(-1)?.files[0]?.mark).toMatch(/^[0-9a-f]{40}$/), {
      timeout: 10_000,
    });
    expect(createReadStream).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('reads a file again, and tells it, only once it has changed', async () => {
    const image = writeIn('one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    const ask = (): void => notePageFile(webview, addressOf(image), conception);
    ask();
    await vi.waitFor(() => expect(told).toHaveLength(1));
    ask();
    await pause(300);
    expect(told).toHaveLength(1);
    expect(createReadStream).toHaveBeenCalledTimes(1);

    writeFileSync(`${image}.tmp`, '<svg >');
    renameSync(`${image}.tmp`, image);
    ask();
    await vi.waitFor(() => expect(told).toHaveLength(2));
    expect(createReadStream).toHaveBeenCalledTimes(2);
    expect(told[1].files[0].mark).not.toBe(told[0].files[0].mark);
  });

  it('neither keeps nor tells a path outside the conception, or a very long one', async () => {
    const outside = join(root, 'outside.svg');
    writeFileSync(outside, '<svg/>');
    symlinkSync(outside, join(conception, 'link.svg'));
    const inside = join(conception, 'missing.svg');
    const { webview, told } = webviewOf(7);
    for (const address of [
      addressOf(outside),
      addressOf(join(conception, 'link.svg')),
      `${addressOf(conception)}%2F..%2Foutside.svg`,
      `${addressOf(conception)}/parts%2F..%2Fmissing.svg`,
      `${addressOf(conception)}-other/one.svg`,
      `${addressOf(conception)}/${'long/'.repeat(4000)}one.svg`,
      addressOf('/etc/passwd'),
      addressOf(inside),
    ]) {
      notePageFile(webview, address, conception);
    }
    await vi.waitFor(() => expect(told).not.toHaveLength(0));
    await pause(300);
    expect(told.at(-1)?.files).toEqual([{ path: inside, mark: null }]);
    expect(createReadStream).not.toHaveBeenCalled();
  });

  it('notes nothing while no conception is open', async () => {
    const style = writeIn('page.css', 'h1 { color: red }');
    const { webview, told } = webviewOf(7);
    notePageFile(webview, addressOf(style), null);
    await pause(300);
    expect(told).toEqual([]);
  });
});

describe('answerPage', () => {
  const TEXT = '<h1>page</h1>';

  /** A webview, and what it gets when it loads a page. */
  function pageIn(id = 7) {
    const { webview, told } = webviewOf(id);
    const load = async (path: string, real: string | null | undefined = path) => {
      const answer = await answerPage(webview, path, real);
      // As Chromium does, which stays where it is for a 204.
      if (answer?.status === 200) (webview as unknown as EventEmitter).emit('did-navigate');
      return answer && { status: answer.status, text: await answer.text() };
    };
    /** What the app is told next. */
    const next = async (): Promise<PageFiles> => {
      await vi.waitFor(() => expect(told).not.toHaveLength(0));
      return told.splice(0).at(-1)!;
    };
    return { webview, told, load, next };
  }

  it('serves the page and tells the mark of what it served, empty or not', async () => {
    const page = writeIn('page.html', '');
    const { load, next } = pageIn();
    expect(await load(page)).toEqual({ status: 200, text: '' });
    const empty = await next();
    expect(empty).toMatchObject({ isKept: false, files: [] });
    expect(empty.pageMark).toBe(await contentMark(page, conception));

    writeFileSync(page, TEXT);
    expect(await load(page)).toEqual({ status: 200, text: TEXT });
    const whole = await next();
    expect(whole.pageMark).toBe(await contentMark(page, conception));
    expect(whole.pageMark).not.toBe(empty.pageMark);
  });

  it('keeps a page whose file is empty or missing as it loads again, with its files', async () => {
    const page = writeIn('page.html', TEXT);
    const style = writeIn('page.css', 'h1 { color: red }');
    const { webview, load, next } = pageIn();
    await load(page);
    notePageFile(webview, addressOf(style), conception);
    await vi.waitFor(async () => expect((await next()).files).toHaveLength(1));
    const kept = {
      webContentsId: 7,
      pageMark: await contentMark(page, conception),
      isKept: true,
      files: [{ path: style, mark: await contentMark(style, conception) }],
    };

    writeFileSync(page, '');
    for (let count = 0; count < 3; count += 1) {
      expect(await load(page)).toEqual({ status: 204, text: '' });
      expect(await next()).toEqual(kept);
    }
    rmSync(page);
    // Missing before its real path is looked for, or after.
    for (const real of [null, page]) {
      expect(await load(page, real)).toEqual({ status: 204, text: '' });
      expect(await next()).toEqual(kept);
    }
    writeFileSync(page, `${TEXT}!`);
    expect(await load(page)).toEqual({ status: 200, text: `${TEXT}!` });
    expect(await next()).toMatchObject({ isKept: false, files: [] });
  });

  it('keeps nothing in a webview that does not show the text of this page', async () => {
    const page = writeIn('page.html', TEXT);
    const other = writeIn('other.html', '');
    const { load } = pageIn();
    await load(page);
    expect(await load(other)).toEqual({ status: 200, text: '' });

    // Another webview shows it.
    await load(page);
    writeFileSync(page, '');
    const second = pageIn(8);
    expect(await second.load(page)).toEqual({ status: 200, text: '' });
    // It shows the empty page now, which is nothing to keep.
    expect(await second.load(page)).toEqual({ status: 200, text: '' });
    expect(await load(page)).toEqual({ status: 204, text: '' });

    // Its load was answered, but gave way before the page came.
    writeFileSync(page, TEXT);
    const third = pageIn(9);
    await answerPage(third.webview, page, page);
    writeFileSync(page, '');
    expect(await third.load(page)).toEqual({ status: 200, text: '' });
  });

  it('leaves to others a page that is missing at first, or leads outside', async () => {
    const page = writeIn('page.html', TEXT);
    const { webview, load, next } = pageIn();
    expect(await load(page, null)).toBeUndefined();
    expect((await next()).pageMark).toBeNull();

    await load(page);
    await next();
    expect(await answerPage(webview, page, undefined)).toBeUndefined();
    expect(await next()).toMatchObject({ pageMark: null, isKept: false });
    // That page is no longer on show.
    writeFileSync(page, '');
    expect(await load(page)).toEqual({ status: 200, text: '' });
  });

  it('takes a file that cannot be read now neither for a missing nor for an empty one', async () => {
    const page = writeIn('page.html', TEXT);
    const { load, next } = pageIn();
    await load(page);
    await next();
    const readFile = vi.spyOn(promises, 'readFile');
    readFile.mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EBUSY' }));
    expect(await load(page)).toBeUndefined();
    expect(await next()).toMatchObject({ pageMark: null, isKept: false });
    readFile.mockRestore();
  });

  it('does not hold a page above 64 MB, and keeps it when it is emptied', async () => {
    const page = writeIn('page.html', '');
    truncateSync(page, 64 * 1024 * 1024 + 1);
    const { webview, load, next } = pageIn();
    expect(await load(page)).toBeUndefined();
    (webview as unknown as EventEmitter).emit('did-navigate');
    const { pageMark } = await next();
    expect(pageMark).toMatch(/^67108865-/);
    expect(pageMark).toBe(await contentMark(page, conception));
    truncateSync(page, 0);
    expect(await load(page)).toEqual({ status: 204, text: '' });
    expect(await next()).toMatchObject({ pageMark, isKept: true });
  });
});
