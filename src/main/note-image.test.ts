import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exec } from './exec';
import { readNoteImage } from './note-image';

describe('readNoteImage', () => {
  let folder: string;
  let conception: string;

  beforeEach(async () => {
    folder = await fs.mkdtemp(join(tmpdir(), 'condash-note-image-'));
    conception = join(folder, 'conception');
    await fs.mkdir(conception);
    await fs.writeFile(join(folder, 'secret.png'), 'secret');
  });
  afterEach(async () => {
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('gives an image of the conception as data', async () => {
    await fs.writeFile(join(conception, 'A.JPG'), 'abc');
    expect(await readNoteImage(join(conception, 'A.JPG'), conception, 1000)).toEqual({
      data: 'data:image/jpeg;base64,YWJj',
    });
  });

  it('measures an image before it reads it', async () => {
    const small = join(conception, 'small.png');
    await fs.writeFile(small, 'abcd');
    const data = 'data:image/png;base64,YWJjZA==';
    expect(await readNoteImage(small, conception, data.length)).toEqual({ data });

    const large = join(conception, 'large.png');
    await fs.writeFile(large, '');
    // Sparse: it takes no room on the disk.
    await fs.truncate(large, 23_000_000);
    const readFile = vi.spyOn(fs, 'readFile');
    const tooLarge = { problem: 'too-large' };
    expect(await readNoteImage(small, conception, data.length - 1)).toEqual(tooLarge);
    expect(await readNoteImage(large, conception, 30_000_000)).toEqual(tooLarge);
    expect(readFile).not.toHaveBeenCalled();
    readFile.mockRestore();
  });

  it('reads nothing outside, missing, or of another type', async () => {
    await fs.symlink(join(folder, 'secret.png'), join(conception, 'link.png'));
    await fs.writeFile(join(conception, 'secret.txt'), 'secret');
    await fs.symlink(join(conception, 'secret.txt'), join(conception, 'text.png'));
    await fs.mkdir(join(conception, 'folder.png'));
    const paths = ['../secret.png', 'link.png', 'gone.png', 'secret.txt', 'text.png', 'folder.png'];
    for (const path of paths) {
      expect(await readNoteImage(join(conception, path), conception, 1000), path).toEqual({
        problem: 'missing',
      });
    }
  });

  it.skipIf(process.platform === 'win32')('does not wait on a named pipe', async () => {
    await exec('mkfifo', [join(conception, 'pipe.png')]);
    expect(await readNoteImage(join(conception, 'pipe.png'), conception, 1000)).toEqual({
      problem: 'missing',
    });
  });
});
