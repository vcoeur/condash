import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MAX_OUTSIDE_DOCUMENT_BYTES, resolveTerminalDocument } from './terminal-document';

const fixtures: string[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('resolveTerminalDocument', () => {
  it('resolves relative and absolute documents, and leaves the reading of those inside to the note verbs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'terminal-document-'));
    fixtures.push(root);
    const cwd = join(root, 'notes');
    await mkdir(cwd);
    const guide = join(root, 'guide.md');
    await writeFile(guide, '# Guide');
    await expect(resolveTerminalDocument('../guide.md', cwd, root)).resolves.toEqual({
      path: guide,
    });
    await expect(resolveTerminalDocument(guide, cwd, root)).resolves.toEqual({ path: guide });
    await expect(resolveTerminalDocument('file://' + guide, cwd, root)).resolves.toEqual({
      path: guide,
    });
    await expect(
      resolveTerminalDocument('https://example.com/guide.md', cwd, root),
    ).rejects.toThrow('Not a local');
    const note = join(cwd, '01-design.note.html');
    await writeFile(note, '<p>Design</p>');
    await expect(resolveTerminalDocument('01-design.note.html', cwd, root)).resolves.toEqual({
      path: note,
    });
    await writeFile(join(cwd, 'page.html'), '<p>Page</p>');
    await expect(resolveTerminalDocument('page.html', cwd, root)).rejects.toThrow('Not a local');
    await expect(resolveTerminalDocument('missing.md', cwd, root)).rejects.toThrow(
      'does not resolve',
    );
    await mkdir(join(cwd, 'directory.mdx'));
    await expect(resolveTerminalDocument('directory.mdx', cwd, root)).rejects.toThrow(
      'must resolve',
    );
  });

  it('rejects a link with a disguised target extension', async () => {
    const root = await mkdtemp(join(tmpdir(), 'terminal-document-'));
    fixtures.push(root);
    await writeFile(join(root, 'other.txt'), 'not a document');
    await symlink(join(root, 'other.txt'), join(root, 'disguised.md'));
    await expect(resolveTerminalDocument('disguised.md', root, root)).rejects.toThrow(
      'must resolve',
    );
  });
});

describe('a document outside the conception', () => {
  async function conceptionInFolder(): Promise<{ outer: string; root: string }> {
    const outer = await realpath(await mkdtemp(join(tmpdir(), 'terminal-document-')));
    fixtures.push(outer);
    const root = join(outer, 'conception');
    await mkdir(root);
    return { outer, root };
  }

  it('comes with its text and real path, through `..`, an absolute path or a link', async () => {
    const { outer, root } = await conceptionInFolder();
    const path = join(outer, 'outside.md');
    await writeFile(path, '# Outside é');
    await symlink(path, join(root, 'escape.md'));
    const document = { path, outsideText: '# Outside é' };
    for (const uri of ['../outside.md', path, `file://${path}`, 'escape.md']) {
      await expect(resolveTerminalDocument(uri, root, root)).resolves.toEqual(document);
    }
    await writeFile(path, '');
    await expect(resolveTerminalDocument(path, root, root)).resolves.toEqual({
      path,
      outsideText: '',
    });
  });

  it('must be a document once links are followed', async () => {
    const { outer, root } = await conceptionInFolder();
    await writeFile(join(outer, 'secret'), 'secret');
    await symlink(join(outer, 'secret'), join(outer, 'disguised.md'));
    await symlink('/dev/zero', join(outer, 'device.md'));
    await mkdir(join(outer, 'folder.md'));
    for (const name of ['disguised.md', 'device.md', 'folder.md']) {
      await expect(resolveTerminalDocument(`../${name}`, root, root)).rejects.toThrow(
        'must resolve',
      );
    }
    await expect(resolveTerminalDocument('../missing.md', root, root)).rejects.toThrow(
      'does not resolve',
    );
  });

  it.skipIf(process.platform === 'win32')('may not be a pipe, which would never end', async () => {
    const { outer, root } = await conceptionInFolder();
    execFileSync('mkfifo', [join(outer, 'pipe.md')]);
    await expect(resolveTerminalDocument('../pipe.md', root, root)).rejects.toThrow('must resolve');
  });

  it('may be 5 MB, and not one byte more', async () => {
    const { outer, root } = await conceptionInFolder();
    const path = join(outer, 'large.md');
    await writeFile(path, 'x'.repeat(MAX_OUTSIDE_DOCUMENT_BYTES));
    const { outsideText } = await resolveTerminalDocument(path, root, root);
    expect(outsideText).toHaveLength(MAX_OUTSIDE_DOCUMENT_BYTES);
    await writeFile(path, 'x'.repeat(MAX_OUTSIDE_DOCUMENT_BYTES + 1));
    await expect(resolveTerminalDocument(path, root, root)).rejects.toThrow('larger than 5 MB');
  });
});
