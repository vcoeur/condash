import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveSlug } from './slug-resolver';
import { makeTmpConception, rmConception, writeProjectReadme } from './commands/test-helpers';

let conceptionPath: string;

beforeEach(async () => {
  conceptionPath = await makeTmpConception();
});

afterEach(async () => {
  await rmConception(conceptionPath);
});

describe('resolveSlug', () => {
  it('resolves a unique short slug and returns a POSIX relPath (C5)', async () => {
    await writeProjectReadme(conceptionPath, 'alpha', {
      date: '2026-05-01',
      kind: 'project',
      status: 'now',
      title: 'Alpha',
    });
    const candidate = await resolveSlug(conceptionPath, 'alpha');
    expect(candidate.slug).toBe('2026-05-01-alpha');
    expect(candidate.relPath).toBe('projects/2026-05/2026-05-01-alpha');
    expect(candidate.relPath).not.toContain('\\');
    expect(candidate.itemDir.startsWith(conceptionPath)).toBe(true);
  });

  it('resolves a month-qualified slug with a POSIX relPath', async () => {
    await writeProjectReadme(conceptionPath, 'alpha', {
      date: '2026-05-01',
      kind: 'project',
      status: 'now',
      title: 'Alpha',
    });
    const candidate = await resolveSlug(conceptionPath, '2026-05/2026-05-01-alpha');
    expect(candidate.relPath).toBe('projects/2026-05/2026-05-01-alpha');
  });

  it.each([
    '2026-05/./2026-05-01-alpha',
    '2026-05/../2026-05/2026-05-01-alpha',
    '2026-05//2026-05-01-alpha',
    '2026-05/2026-05-01-alpha/.',
    '2026-05/2026-05-01-alpha/notes/..',
    '2026-05/2026-05-01-alpha\\.',
    './2026-05/2026-05-01-alpha',
    '2026-05/../../outside',
    '../outside',
    '2026-05/.',
    '2026-05/..',
  ])('refuses a month or an item that is not a folder name: %s', async (slug) => {
    await writeProjectReadme(conceptionPath, 'alpha', { date: '2026-05-01' });
    // A README at each place that the odd parts could reach.
    for (const dir of ['outside', 'projects', 'projects/2026-05']) {
      await fs.mkdir(join(conceptionPath, dir), { recursive: true });
      await fs.writeFile(join(conceptionPath, dir, 'README.md'), '# Outside\n');
    }
    await expect(resolveSlug(conceptionPath, slug)).rejects.toMatchObject({ exitCode: 4 });
  });

  it('accepts any month folder that the plain form reaches', async () => {
    const itemDir = join(conceptionPath, 'projects/archive/2026-05-01-alpha');
    await fs.mkdir(itemDir, { recursive: true });
    await fs.writeFile(join(itemDir, 'README.md'), '# Alpha\n');
    const candidate = await resolveSlug(conceptionPath, 'archive/2026-05-01-alpha');
    expect(candidate).toEqual(await resolveSlug(conceptionPath, 'alpha'));
    expect(candidate.slug).toBe('2026-05-01-alpha');
  });

  it.each([
    'linked/2026-05-01-alpha',
    '2026-05/2026-05-02-linked',
    '.hidden/2026-05-01-alpha',
    '2026-05/.hidden',
  ])('refuses a folder that the plain form does not list: %s', async (slug) => {
    await writeProjectReadme(conceptionPath, 'alpha', { date: '2026-05-01' });
    const projects = join(conceptionPath, 'projects');
    const month = join(projects, '2026-05');
    await fs.symlink(month, join(projects, 'linked'));
    await fs.symlink(join(month, '2026-05-01-alpha'), join(month, '2026-05-02-linked'));
    for (const dir of [join(projects, '.hidden/2026-05-01-alpha'), join(month, '.hidden')]) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(join(dir, 'README.md'), '# Hidden\n');
    }
    await expect(resolveSlug(conceptionPath, slug)).rejects.toMatchObject({
      exitCode: 4,
      message: `No item is listed as projects/${slug}`,
    });
  });

  // Opens every path in any letter case, as the default disks of macOS and Windows do.
  it('refuses another letter case on a disk that ignores it', async () => {
    await writeProjectReadme(conceptionPath, 'alpha', { date: '2026-05-01' });
    const stat = fs.stat.bind(fs);
    const spy = vi
      .spyOn(fs, 'stat')
      .mockImplementation(((path: string) => stat(path.replace('-Alpha', '-alpha'))) as never);
    try {
      await expect(resolveSlug(conceptionPath, '2026-05/2026-05-01-Alpha')).rejects.toMatchObject({
        exitCode: 4,
      });
    } finally {
      spy.mockRestore();
    }
  });
});
