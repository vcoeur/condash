import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readProjectForExport, readProjectImage } from './project-export';

const FOLDER = 'projects/2026-01/2026-01-31-example';

let conception: string;
let project: string;

beforeEach(async () => {
  conception = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'condash-project-export-')));
  project = join(conception, FOLDER);
  await write(`${FOLDER}/README.md`, '# R');
});
afterEach(() => fs.rm(conception, { recursive: true, force: true }));

async function write(path: string, content: string): Promise<void> {
  await fs.mkdir(dirname(join(conception, path)), { recursive: true });
  await fs.writeFile(join(conception, path), content);
}

async function link(target: string, path: string): Promise<void> {
  await fs.mkdir(dirname(join(conception, path)), { recursive: true });
  await fs.symlink(target, join(conception, path));
}

describe('readProjectForExport', () => {
  it('reads the README, then the notes by file name, and names the other files', async () => {
    for (const name of ['02-b.mdx', '01 é#.md', '03-c.note.html', 'plan.pdf', '.#01.md']) {
      await write(`${FOLDER}/notes/${name}`, name);
    }
    await write(`${FOLDER}/notes/deep/x.md`, 'x');
    await write(`${FOLDER}/local/secret.md`, 'secret');
    await write(`${FOLDER}/notes/Local/secret.png`, 'secret');
    const source = await readProjectForExport(project, conception);
    expect(source).toEqual({
      folder: FOLDER,
      notes: [
        { file: 'README.md', content: '# R', isUtf8: true },
        { file: 'notes/01 é#.md', content: '01 é#.md', isUtf8: true },
        { file: 'notes/02-b.mdx', content: '02-b.mdx', isUtf8: true },
        { file: 'notes/03-c.note.html', content: '03-c.note.html', isUtf8: true },
      ],
      leftOut: [],
      files: ['notes/deep/x.md', 'notes/plan.pdf'],
    });
  });

  it('reads a project without notes, and says when a file is not UTF-8', async () => {
    await fs.writeFile(join(project, 'README.md'), Buffer.from([0x23, 0xe9]));
    const { notes, files } = await readProjectForExport(project, conception);
    expect(notes).toEqual([{ file: 'README.md', content: '#\ufffd', isUtf8: false }]);
    expect(files).toEqual([]);
  });

  it('leaves out a note that leads out of the project, into local/ or nowhere', async () => {
    await write(`${FOLDER}/local/secret.md`, 'secret');
    await write('knowledge/a.md', 'a');
    await write(`${FOLDER}/kept.md`, 'kept');
    await link('../local/secret.md', `${FOLDER}/notes/1.md`);
    await link(join(conception, 'knowledge/a.md'), `${FOLDER}/notes/2.md`);
    await link('gone.md', `${FOLDER}/notes/3.md`);
    await fs.mkdir(join(project, 'notes/4.md'));
    await link('../kept.md', `${FOLDER}/notes/5.md`);
    const { notes, leftOut } = await readProjectForExport(project, conception);
    expect(notes.map(({ content }) => content)).toEqual(['# R', 'kept']);
    expect(leftOut).toEqual([
      { file: 'notes/1.md', reason: 'a link into local/, which an export never reads' },
      { file: 'notes/2.md', reason: 'a link to a file outside the project' },
      { file: 'notes/3.md', reason: 'not found' },
      { file: 'notes/4.md', reason: 'not a file' },
    ]);
  });

  it('refuses a README in local/, and a project outside the conception', async () => {
    await fs.rm(join(project, 'README.md'));
    await write(`${FOLDER}/local/README.md`, 'secret');
    await link('local/README.md', `${FOLDER}/README.md`);
    await expect(readProjectForExport(project, conception)).rejects.toThrow('local/');
    await expect(readProjectForExport(tmpdir(), conception)).rejects.toThrow('outside');
  });
});

describe('readProjectImage', () => {
  const read = (path: string, room = 1000): ReturnType<typeof readProjectImage> =>
    readProjectImage(project, path, conception, room);

  it('reads an image, and says when it comes from outside the project', async () => {
    await write(`${FOLDER}/notes/a b.png`, 'in');
    await write('resources/b.png', 'out');
    await link(join(conception, 'resources/b.png'), `${FOLDER}/notes/c.png`);
    expect(await read(`${FOLDER}/notes/a b.png`)).toEqual({
      data: `data:image/png;base64,${Buffer.from('in').toString('base64')}`,
      isOutside: false,
    });
    expect(await read('resources/b.png')).toMatchObject({ isOutside: true });
    expect(await read(`${FOLDER}/notes/c.png`)).toMatchObject({ isOutside: true });
    expect(await read('resources/b.png', 5)).toEqual({ problem: 'too-large' });
  });

  it('never reads local/, by name or through a link', async () => {
    await write(`${FOLDER}/local/a.png`, 'secret');
    await write('resources/local/a.png', 'secret');
    await link('../local/a.png', `${FOLDER}/notes/file.png`);
    await link('../local', `${FOLDER}/notes/folder`);
    await link(join(conception, 'resources/local'), `${FOLDER}/notes/far`);
    for (const path of [
      `${FOLDER}/local/a.png`,
      `${FOLDER}/LOCAL/a.png`,
      'resources/local/a.png',
      `${FOLDER}/notes/file.png`,
      `${FOLDER}/notes/folder/a.png`,
      `${FOLDER}/notes/far/a.png`,
    ]) {
      expect(await read(path), path).toEqual({ problem: 'local' });
    }
  });

  it('misses a file that is outside the conception, gone or not an image', async () => {
    await write(`${FOLDER}/a.txt`, 'x');
    for (const path of ['../x.png', `${FOLDER}/gone.png`, `${FOLDER}/a.txt`]) {
      expect(await read(path), path).toEqual({ problem: 'missing' });
    }
  });
});
