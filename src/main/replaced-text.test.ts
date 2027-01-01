import { mkdtempSync, promises as fs, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepReplacedText } from './replaced-text';

describe('keepReplacedText', () => {
  let root: string;
  let folder: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'condash-replaced-'));
    folder = join(root, 'replaced-notes');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const at = (second: number): Date => new Date(2027, 0, 1, 8, 45, second);
  const keep = (text: string, second = 7, note = '/notes/02-plan.md'): Promise<string> =>
    keepReplacedText(folder, note, text, at(second));

  it('names the file after the note and the time, in a folder that it creates', async () => {
    const path = await keep('mine');
    expect(path).toBe(join(folder, '02-plan-2027-01-01-084507.md'));
    expect(await fs.readFile(path, 'utf8')).toBe('mine');
  });

  it('never writes over a file, also for texts kept at the same time', async () => {
    const paths = await Promise.all(['one', 'two', 'three'].map((text) => keep(text)));
    expect(new Set(paths).size).toBe(3);
    const texts = await Promise.all(paths.map((path) => fs.readFile(path, 'utf8')));
    expect(texts).toEqual(['one', 'two', 'three']);
  });

  it('keeps the newest 100 of all notes, and leaves other files alone', async () => {
    await fs.mkdir(folder);
    await fs.writeFile(join(folder, 'README.md'), 'not ours');
    const old = Array.from({ length: 101 }, (_, count) => `a-2026-12-31-${100000 + count}.md`);
    await Promise.all(old.map((name) => fs.writeFile(join(folder, name), 'old')));
    await keep('mine');
    const names = await fs.readdir(folder);
    expect(names).toHaveLength(101);
    expect(names).toEqual(expect.arrayContaining(['README.md', '02-plan-2027-01-01-084507.md']));
    expect(old.filter((name) => !names.includes(name))).toEqual(old.slice(0, 2));
  });

  it('keeps what it has just written when the clock was set back', async () => {
    await fs.mkdir(folder);
    for (let count = 0; count < 100; count += 1)
      await fs.writeFile(join(folder, `a-2028-01-01-${100000 + count}.md`), 'later');
    const path = await keep('mine');
    expect(await fs.readFile(path, 'utf8')).toBe('mine');
    expect(await fs.readdir(folder)).toHaveLength(100);
  });

  it('fails when the folder cannot be made', async () => {
    await fs.writeFile(folder, 'a file in its place');
    await expect(keep('mine')).rejects.toThrow();
  });
});
