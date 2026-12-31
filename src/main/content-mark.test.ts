import {
  createReadStream,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contentMark } from './content-mark';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

let root: string;
let conception: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'condash-content-mark-'));
  conception = join(root, 'conception');
  mkdirSync(conception);
  vi.mocked(createReadStream).mockClear();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('contentMark', () => {
  it('is the same for the same content, whatever the date, and differs with the content', async () => {
    const file = join(conception, 'page.css');
    writeFileSync(file, 'h1 { color: red }');
    const first = await contentMark(file, conception);
    utimesSync(file, new Date(0), new Date(0));
    expect(await contentMark(file, conception)).toBe(first);

    writeFileSync(file, 'h1 { color: tan }');
    const second = await contentMark(file, conception);
    expect(second).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    expect(second).toMatch(/^[0-9a-f]{40}$/);
  });

  it('reads a file once until it changes, also when its date is put back', async () => {
    const file = join(conception, 'page.css');
    writeFileSync(file, 'old');
    utimesSync(file, new Date(0), new Date(0));
    const [first, second] = await Promise.all([
      contentMark(file, conception),
      contentMark(file, conception),
    ]);
    expect(second).toBe(first);
    expect(await contentMark(file, conception)).toBe(first);
    expect(createReadStream).toHaveBeenCalledTimes(1);

    writeFileSync(file, 'new');
    utimesSync(file, new Date(0), new Date(0));
    expect(await contentMark(file, conception)).not.toBe(first);
  });

  it('is not the hash of a file that changes while it is read', async () => {
    const file = join(conception, 'page.css');
    writeFileSync(file, 'old');
    const { createReadStream: read } = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(createReadStream).mockImplementationOnce((path) => {
      writeFileSync(file, 'the new text');
      return read(path);
    });
    const meanwhile = await contentMark(file, conception);
    expect(meanwhile).toMatch(/^[\d.-]+$/);
    expect(await contentMark(file, conception)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('is undefined for a file that cannot be read now, and read again after', async () => {
    const file = join(conception, 'page.css');
    writeFileSync(file, 'h1 { color: red }');
    vi.mocked(createReadStream).mockImplementationOnce(() => {
      throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    });
    expect(await contentMark(file, conception)).toBeUndefined();
    expect(await contentMark(file, conception)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('does not wait behind the files of a web page, which are read four at a time', async () => {
    const { createReadStream: read } = await vi.importActual<typeof import('node:fs')>('node:fs');
    const held: PassThrough[] = [];
    vi.mocked(createReadStream).mockImplementation((path) => {
      if (!String(path).includes('photo')) return read(path);
      const stream = new PassThrough();
      held.push(stream);
      return stream as unknown as ReturnType<typeof read>;
    });
    try {
      const photos = Array.from({ length: 20 }, (_, index) => join(conception, `photo-${index}`));
      for (const photo of photos) writeFileSync(photo, photo);
      const marks = Promise.all(photos.map((photo) => contentMark(photo, conception, true)));
      await vi.waitFor(() => expect(held).toHaveLength(4));
      const file = join(conception, 'sheet.pdf');
      writeFileSync(file, 'sheet');
      expect(await contentMark(file, conception)).toMatch(/^[0-9a-f]{40}$/);
      expect(held).toHaveLength(4);
      const ending = setInterval(() => held.forEach((stream) => stream.end()));
      expect(await marks).toHaveLength(20);
      clearInterval(ending);
    } finally {
      vi.mocked(createReadStream).mockImplementation(read);
    }
  });

  it('is null for a file that is missing and for a folder', async () => {
    mkdirSync(join(conception, 'parts'));
    expect(await contentMark(join(conception, 'none.css'), conception)).toBeNull();
    expect(await contentMark(join(conception, 'parts'), conception)).toBeNull();
  });

  it('reads nothing outside the conception, not even through a link', async () => {
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'not for a page');
    symlinkSync(outside, join(conception, 'link.txt'));
    expect(await contentMark(outside, conception)).toBeNull();
    expect(await contentMark(join(conception, 'link.txt'), conception)).toBeNull();
    expect(await contentMark(join(conception, '..', 'outside.txt'), conception)).toBeNull();
  });

  it('is the size and the date of a file above 64 MB, which is not read', async () => {
    const file = join(conception, 'film.bin');
    writeFileSync(file, '');
    // A hole: no block is written.
    truncateSync(file, 64 * 1024 * 1024 + 1);
    const { size, mtimeMs } = statSync(file);
    expect(await contentMark(file, conception)).toBe(`${size}-${mtimeMs}`);

    utimesSync(file, new Date(0), new Date(0));
    expect(await contentMark(file, conception)).toBe(`${size}-0`);
  });
});
