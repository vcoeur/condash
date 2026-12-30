import { describe, expect, it } from 'vitest';
import type { ProjectFileEntry } from '@shared/types';
import {
  buildFileTree,
  defaultExpanded,
  isInOrNamedLocal,
  isLocalScratch,
  listedFiles,
  projectDay,
  stepProgress,
  withKeys,
  type FileTreeNode,
} from './data';

function entry(relPath: string, kind: 'file' | 'dir'): ProjectFileEntry {
  const name = relPath.split('/').pop()!;
  return { relPath, name, kind, path: `/proj/${relPath}` };
}

function names(nodes: FileTreeNode[]): string[] {
  return nodes.map((n) => n.name);
}

describe('stepProgress', () => {
  const counts = { todo: 0, doing: 0, done: 0, blocked: 0, dropped: 0 };

  it('counts dropped steps as done', () => {
    expect(stepProgress({ todo: 2, doing: 1, done: 2, blocked: 1, dropped: 1 })).toEqual({
      resolved: 3,
      total: 7,
      segmented: true,
    });
  });

  it('gives up segments from 20 steps', () => {
    expect(stepProgress({ ...counts, todo: 19 }).segmented).toBe(true);
    expect(stepProgress({ ...counts, todo: 20 }).segmented).toBe(false);
  });
});

describe('projectDay', () => {
  it('names the year only when it is not the current one', () => {
    const today = new Date(2026, 11, 24);
    expect(projectDay('2026-12-03-current', today)).toMatch(/3/);
    expect(projectDay('2026-12-03-current', today)).not.toMatch(/2026/);
    expect(projectDay('2025-12-03-older', today)).toMatch(/2025/);
  });
});

describe('listedFiles', () => {
  it('counts neither folders nor the top-level README.md', () => {
    const entries = [
      entry('README.md', 'file'),
      entry('notes', 'dir'),
      entry('notes/README.md', 'file'),
      entry('extra.md', 'file'),
    ];
    expect(listedFiles(entries).map((file) => file.relPath)).toEqual([
      'notes/README.md',
      'extra.md',
    ]);
  });
});

describe('isInOrNamedLocal', () => {
  it('finds the folders that the watcher skips, at any depth', () => {
    for (const relPath of ['local', 'local/shots', 'notes/local', 'notes/local/deep']) {
      expect(isInOrNamedLocal(relPath), relPath).toBe(true);
    }
    for (const relPath of ['notes', 'locale', 'notes/not-local', 'local.d/shots']) {
      expect(isInOrNamedLocal(relPath), relPath).toBe(false);
    }
  });
});

describe('buildFileTree', () => {
  it('excludes the top-level README.md', () => {
    const tree = buildFileTree([entry('README.md', 'file'), entry('extra.md', 'file')]);
    expect(names(tree)).toEqual(['extra.md']);
  });

  it('keeps a nested README.md (only the top-level one is special)', () => {
    const tree = buildFileTree([entry('notes', 'dir'), entry('notes/README.md', 'file')]);
    expect(names(tree[0].children)).toEqual(['README.md']);
  });

  it('nests files under their dir entries, including empty dirs', () => {
    const tree = buildFileTree([
      entry('notes', 'dir'),
      entry('notes/01-design.md', 'file'),
      entry('scripts', 'dir'),
    ]);
    expect(names(tree)).toEqual(['notes', 'scripts']);
    expect(names(tree[0].children)).toEqual(['01-design.md']);
    expect(tree[1].children).toEqual([]);
  });

  it('builds deep nesting with dir entries at every level', () => {
    const tree = buildFileTree([
      entry('local', 'dir'),
      entry('local/candidates', 'dir'),
      entry('local/candidates/a.png', 'file'),
    ]);
    const local = tree[0];
    expect(local.name).toBe('local');
    expect(names(local.children)).toEqual(['candidates']);
    expect(names(local.children[0].children)).toEqual(['a.png']);
  });

  it('synthesizes a missing parent dir node instead of dropping the file', () => {
    const tree = buildFileTree([entry('notes/01.md', 'file')]);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ name: 'notes', kind: 'dir', path: '/proj/notes' });
    expect(names(tree[0].children)).toEqual(['01.md']);
  });

  it('sorts dirs before files, alphabetical within each group', () => {
    const tree = buildFileTree([
      entry('zebra.md', 'file'),
      entry('notes', 'dir'),
      entry('alpha.md', 'file'),
      entry('assets', 'dir'),
    ]);
    expect(names(tree)).toEqual(['assets', 'notes', 'alpha.md', 'zebra.md']);
  });

  it('sorts local/ last among top-level dirs but before files', () => {
    const tree = buildFileTree([
      entry('local', 'dir'),
      entry('assets', 'dir'),
      entry('notes', 'dir'),
      entry('todo.md', 'file'),
    ]);
    expect(names(tree)).toEqual(['assets', 'notes', 'local', 'todo.md']);
  });

  it('does not treat a nested dir named local specially', () => {
    const tree = buildFileTree([
      entry('notes', 'dir'),
      entry('notes/local', 'dir'),
      entry('notes/archive', 'dir'),
    ]);
    expect(names(tree[0].children)).toEqual(['archive', 'local']);
  });
});

describe('withKeys', () => {
  it('names an item by its text, and tells two that say the same apart', () => {
    const keys = withKeys([{ text: 'a' }, { text: 'b' }, { text: 'a' }], ({ text }) => text);
    expect(keys.map(({ key }) => key)).toEqual(['1 a', '1 b', '2 a']);
  });
});

describe('defaultExpanded', () => {
  const dir = (name: string, relPath = name): FileTreeNode => ({
    name,
    relPath,
    path: `/proj/${relPath}`,
    kind: 'dir',
    children: [],
  });

  it('expands top-level dirs', () => {
    expect(defaultExpanded(dir('notes'), 0)).toBe(true);
  });

  it('collapses local/ by default', () => {
    expect(defaultExpanded(dir('local'), 0)).toBe(false);
  });

  it('collapses nested dirs by default', () => {
    expect(defaultExpanded(dir('candidates', 'local/candidates'), 1)).toBe(false);
  });
});

describe('isLocalScratch', () => {
  it('matches the local dir and its contents, not lookalikes', () => {
    expect(isLocalScratch({ relPath: 'local', kind: 'dir' })).toBe(true);
    expect(isLocalScratch({ relPath: 'local/a.png', kind: 'file' })).toBe(true);
    expect(isLocalScratch({ relPath: 'localize.md', kind: 'file' })).toBe(false);
    expect(isLocalScratch({ relPath: 'notes/local', kind: 'dir' })).toBe(false);
  });

  it('does not dim a top-level file that happens to be named local', () => {
    expect(isLocalScratch({ relPath: 'local', kind: 'file' })).toBe(false);
  });
});
