import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findExportTargetProblem } from './note-export-target';

describe('findExportTargetProblem', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await fs.mkdtemp(join(tmpdir(), 'condash-export-target-'));
  });
  afterEach(async () => {
    await fs.rm(folder, { recursive: true, force: true });
  });

  async function kindOf(name: string): Promise<string | undefined> {
    return (await findExportTargetProblem(join(folder, name)))?.kind;
  }

  it('accepts a new file, an existing one, and a link to one', async () => {
    await fs.writeFile(join(folder, 'old.html'), 'old');
    await fs.symlink('old.html', join(folder, 'link.html'));
    await fs.symlink('gone.html', join(folder, 'dangling.html'));
    for (const name of ['new.html', 'old.html', 'link.html', 'dangling.html']) {
      expect(await kindOf(name), name).toBeUndefined();
    }
  });

  it('refuses a note, also through links to one that does not exist yet', async () => {
    await fs.mkdir(join(folder, 'deep', 'notes'), { recursive: true });
    await fs.symlink(join('deep', 'notes'), join(folder, 'short'));
    await fs.symlink(join(folder, 'gone.note.html'), join(folder, 'absolute.html'));
    await fs.symlink('gone.note.html', join(folder, 'relative.html'));
    await fs.symlink('relative.html', join(folder, 'twice.html'));
    // Leads to deep/next.html, which a path cleaned as text would miss.
    await fs.symlink('short/../next.html', join(folder, 'through-folder.html'));
    await fs.symlink('gone.note.html', join(folder, 'deep', 'next.html'));
    const links = ['absolute.html', 'relative.html', 'twice.html', 'through-folder.html'];
    for (const name of ['new.note.html', ...links]) expect(await kindOf(name), name).toBe('note');
  });

  it('refuses the other notes, and a file that is being exported', async () => {
    await fs.writeFile(join(folder, 'plan.svg'), '');
    await fs.symlink('plan.svg', join(folder, 'link.html'));
    await fs.link(join(folder, 'plan.svg'), join(folder, 'hard.html'));
    await fs.symlink('README.md', join(folder, 'readme.html'));
    for (const name of ['README.md', 'new.MDX', 'readme.html']) {
      expect(await kindOf(name), name).toBe('note');
    }
    const problemOf = (name: string) =>
      findExportTargetProblem(join(folder, name), [join(folder, 'gone'), join(folder, 'plan.svg')]);
    expect((await problemOf('plan.svg'))?.message).toContain('is made from this file');
    expect((await problemOf('link.html'))?.kind).toBe('note');
    expect(await problemOf('hard.html')).toBeNull();
    expect(await problemOf('new.html')).toBeNull();
  });

  it('refuses a folder, and a file in no folder', async () => {
    await fs.mkdir(join(folder, 'folder.html'));
    await fs.writeFile(join(folder, 'file'), '');
    expect(await kindOf('folder.html')).toBe('not-a-file');
    expect(await kindOf('gone/new.html')).toBe('no-folder');
    expect(await kindOf('file/new.html')).toBe('no-folder');
  });

  it('survives links that go round', async () => {
    await fs.symlink('b.html', join(folder, 'a.html'));
    await fs.symlink('a.html', join(folder, 'b.html'));
    expect(await kindOf('a.html')).toBeUndefined();
  });
});
