import { describe, expect, it } from 'vitest';
import type { ProjectFileEntry } from '@shared/types';
import {
  buildFileTree,
  defaultExpanded,
  isLocalScratch,
  listedFiles,
  projectDay,
  reconcileFileTree,
  stepProgress,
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

describe('reconcileFileTree', () => {
  const byName = (nodes: FileTreeNode[], name: string): FileTreeNode =>
    nodes.find((n) => n.name === name)!;

  it('returns next as-is when there is no previous tree', () => {
    const next = buildFileTree([entry('a.md', 'file')]);
    expect(reconcileFileTree(undefined, next)).toBe(next);
  });

  it('returns the previous tree itself for an identical rebuild', () => {
    const entries = [
      entry('notes', 'dir'),
      entry('notes/01.md', 'file'),
      entry('assets', 'dir'),
      entry('assets/logo.png', 'file'),
      entry('todo.md', 'file'),
    ];
    const previous = buildFileTree(entries);
    expect(reconcileFileTree(previous, buildFileTree(entries))).toBe(previous);
  });

  it('renews the parent chain of an added file but keeps untouched subtrees', () => {
    const base = [
      entry('notes', 'dir'),
      entry('notes/01.md', 'file'),
      entry('assets', 'dir'),
      entry('assets/logo.png', 'file'),
    ];
    const previous = buildFileTree(base);
    const next = buildFileTree([...base, entry('notes/02.md', 'file')]);
    const reconciled = reconcileFileTree(previous, next);

    expect(reconciled).not.toBe(previous);
    // The changed dir gets a new node…
    expect(byName(reconciled, 'notes')).not.toBe(byName(previous, 'notes'));
    // …but its untouched child and the untouched sibling subtree keep identity.
    expect(byName(byName(reconciled, 'notes').children, '01.md')).toBe(
      byName(byName(previous, 'notes').children, '01.md'),
    );
    expect(byName(reconciled, 'assets')).toBe(byName(previous, 'assets'));
  });

  it('replaces a node whose absolute path changed, keeping its siblings', () => {
    const previous = buildFileTree([entry('a.md', 'file'), entry('b.md', 'file')]);
    const moved: ProjectFileEntry = {
      relPath: 'a.md',
      name: 'a.md',
      kind: 'file',
      path: '/elsewhere/a.md',
    };
    const reconciled = reconcileFileTree(previous, buildFileTree([moved, entry('b.md', 'file')]));

    expect(reconciled).not.toBe(previous);
    expect(byName(reconciled, 'a.md')).not.toBe(byName(previous, 'a.md'));
    expect(byName(reconciled, 'a.md').path).toBe('/elsewhere/a.md');
    expect(byName(reconciled, 'b.md')).toBe(byName(previous, 'b.md'));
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
