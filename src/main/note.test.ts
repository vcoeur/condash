import { mkdtempSync, rmSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConflictCopy } from './note';

describe('createConflictCopy', () => {
  const now = new Date(2026, 11, 30, 8, 45);
  let folder: string;
  beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'condash-conflict-'))));
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });
  const copyOf = (name: string, text = 'mine'): Promise<string> =>
    createConflictCopy(join(folder, name), text, undefined, now);

  it.each([
    ['02-plan.md', '02-plan-conflict-2026-12-30-0845.md'],
    ['02-plan.mdx', '02-plan-conflict-2026-12-30-0845.mdx'],
    ['02-plan.note.html', '02-plan-conflict-2026-12-30-0845.note.html'],
    ['a.b.md', 'a.b-conflict-2026-12-30-0845.md'],
    ['02-plan-conflict-2026-12-29-1200-3.md', '02-plan-conflict-2026-12-30-0845.md'],
  ])('names the copy of %s %s', async (name, copyName) => {
    const path = await copyOf(name);
    expect(path).toBe(join(folder, copyName));
    expect(await fs.readFile(path, 'utf8')).toBe('mine');
  });

  it('never writes over a file, also for copies made at the same time', async () => {
    await fs.writeFile(join(folder, '02-plan-conflict-2026-12-30-0845.md'), 'there before');
    const paths = await Promise.all(
      ['one', 'two', 'three'].map((text) => copyOf('02-plan.md', text)),
    );
    expect(new Set(paths).size).toBe(3);
    const texts = await Promise.all(paths.map((path) => fs.readFile(path, 'utf8')));
    expect(texts).toEqual(['one', 'two', 'three']);
    const first = join(folder, '02-plan-conflict-2026-12-30-0845.md');
    expect(await fs.readFile(first, 'utf8')).toBe('there before');
  });

  it('never takes the name of a copy that was just deleted', async () => {
    const [first, later, last] = [
      '02-plan-conflict-2026-12-30-0845.md',
      '02-plan-conflict-2026-12-30-0845-2.md',
      '02-plan-conflict-2026-12-30-0845-3.md',
    ];
    expect(await copyOf(first)).toBe(join(folder, later));
    await fs.rm(join(folder, later));
    expect(await copyOf(later)).toBe(join(folder, last));
  });

  it('leaves no copy behind once it was given up', async () => {
    const copy = createConflictCopy(join(folder, '02-plan.md'), 'mine', () => false, now);
    await expect(copy).rejects.toThrow('given up');
    expect(await fs.readdir(folder)).toEqual([]);
  });

  it('does not follow a link that has the name of the copy', async () => {
    const target = join(folder, 'elsewhere.md');
    await fs.symlink(target, join(folder, '02-plan-conflict-2026-12-30-0845.md'));
    expect(await copyOf('02-plan.md')).toBe(join(folder, '02-plan-conflict-2026-12-30-0845-2.md'));
    await expect(fs.stat(target)).rejects.toThrow('ENOENT');
  });

  it('leaves no half-written copy behind', async () => {
    const { open } = fs;
    vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const file = await open(...args);
      file.sync = () => Promise.reject(new Error('ENOSPC: no space left on device'));
      return file;
    });
    await expect(copyOf('02-plan.md')).rejects.toThrow('ENOSPC');
    expect(await fs.readdir(folder)).toEqual([]);
  });
});
