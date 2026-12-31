import {
  createReadStream,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageFiles } from '../shared/types';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import { contentMark } from './content-mark';
import { notePageFile, pathOfAddress } from './page-files';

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
  const webview = { id, isDestroyed: () => false, hostWebContents: app };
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
    const style = writeIn('page.css', 'h1 { color: red }');
    const image = writeIn('one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    notePageFile(webview, addressOf(page), true, conception);
    notePageFile(webview, addressOf(style), false, conception);
    notePageFile(webview, addressOf(image), false, conception);
    notePageFile(webview, addressOf(style), false, conception);

    const files = [
      { path: style, mark: await contentMark(style, conception) },
      { path: image, mark: await contentMark(image, conception) },
    ];
    const pageMark = await contentMark(page, conception);
    await vi.waitFor(() => expect(told.at(-1)).toEqual({ webContentsId: 7, pageMark, files }));
  });

  it('tells what the page was loaded from each time, null when it could not be read', async () => {
    const page = writeIn('page.html', '');
    const { webview, told } = webviewOf(7);
    const load = async (): Promise<unknown> => {
      notePageFile(webview, addressOf(page), true, conception);
      await vi.waitFor(() => expect(told.at(-1)?.pageMark).toBeDefined());
      return told.splice(0).at(-1)?.pageMark;
    };
    const empty = await load();
    writeFileSync(page, '<h1>page</h1>');
    const whole = await load();
    expect(whole).toBe(await contentMark(page, conception));
    expect(whole).not.toBe(empty);
    rmSync(page);
    expect(await load()).toBeNull();
  });

  it('gives a file the path that the events have, however the page writes it', async () => {
    mkdirSync(join(conception, 'parts'));
    const image = writeIn('parts/one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    for (const way of ['parts//one.svg', 'parts///one.svg', 'parts%2F.%2Fone.svg'])
      notePageFile(webview, `${addressOf(conception)}/${way}`, false, conception);
    await vi.waitFor(() => expect(told).not.toHaveLength(0));
    expect(told.at(-1)?.files.map(({ path }) => path)).toEqual([image]);
  });

  it('forgets the files of the page before when the page starts afresh', async () => {
    const style = writeIn('page.css', 'h1 { color: red }');
    const image = writeIn('one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    const paths = (): string[] | undefined => told.at(-1)?.files.map(({ path }) => path);
    notePageFile(webview, addressOf(style), false, conception);
    await vi.waitFor(() => expect(paths()).toEqual([style]));

    notePageFile(webview, addressOf(join(conception, 'page.html')), true, conception);
    notePageFile(webview, addressOf(image), false, conception);
    await vi.waitFor(() => expect(paths()).toEqual([image]));
  });

  it('notes 500 files of a page at most', async () => {
    const paths = Array.from({ length: 600 }, (_, index) => join(conception, `${index}.svg`));
    writeFileSync(paths[0], '<svg/>');
    const { webview, told } = webviewOf(7);
    for (const path of paths) notePageFile(webview, addressOf(path), false, conception);
    await vi.waitFor(() =>
      expect(told.at(-1)?.files.map(({ path }) => path)).toEqual(paths.slice(0, 500)),
    );

    // One that is already noted is no new file.
    writeFileSync(paths[0], '<svg />');
    notePageFile(webview, addressOf(paths[0]), false, conception);
    const mark = await contentMark(paths[0], conception);
    await vi.waitFor(() => expect(told.at(-1)?.files[0].mark).toBe(mark));
  });

  it('reads a file once for all the requests that come meanwhile', async () => {
    const image = writeIn('one.svg', 'x'.repeat(4_000_000));
    const { webview, told } = webviewOf(7);
    for (let count = 0; count < 300; count += 1) {
      notePageFile(webview, `${addressOf(image)}?${count}`, false, conception);
    }
    await vi.waitFor(() => expect(told.at(-1)?.files[0]?.mark).toMatch(/^[0-9a-f]{40}$/), {
      timeout: 10_000,
    });
    expect(createReadStream).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('reads a file again, and tells it, only once it has changed', async () => {
    const image = writeIn('one.svg', '<svg/>');
    const { webview, told } = webviewOf(7);
    const ask = (): void => notePageFile(webview, addressOf(image), false, conception);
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
      notePageFile(webview, address, false, conception);
    }
    await vi.waitFor(() => expect(told).not.toHaveLength(0));
    await pause(300);
    expect(told.at(-1)?.files).toEqual([{ path: inside, mark: null }]);
    expect(createReadStream).not.toHaveBeenCalled();
  });

  it('notes nothing while no conception is open', async () => {
    const style = writeIn('page.css', 'h1 { color: red }');
    const { webview, told } = webviewOf(7);
    notePageFile(webview, addressOf(join(conception, 'page.html')), true, null);
    notePageFile(webview, addressOf(style), false, null);

    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(told[0].files).toEqual([]);
  });
});
