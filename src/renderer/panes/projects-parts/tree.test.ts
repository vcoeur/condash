import { describe, expect, it } from 'vitest';
import type { Project } from '../../../shared/types';
import { applyProjectFilter, EMPTY_PROJECT_FILTER, groupByStatus } from './data';
import { buildFamilyIndex, buildSectionTree, otherChildrenLabel, type SectionTree } from './tree';

function item(slug: string, status: string, parent: string | null = null): Project {
  return { slug, path: slug, title: slug, status, parent, apps: [] } as unknown as Project;
}

/** The tree as nested text: a card is its slug, an absent parent is `^slug`, and
 *  the fold ends its family as `+slug+slug`. */
function outline(tree: SectionTree, keys = tree.rootKeys): unknown[] {
  return keys.map((key) => {
    const node = tree.nodes.get(key)!;
    const name = node.project
      ? node.project.slug
      : `${node.absentParent!.project ? '^' : '^missing:'}${node.absentParent!.slug}`;
    const inner = outline(tree, node.childKeys);
    if (node.otherChildren.length > 0) {
      inner.push(node.otherChildren.map((child) => `+${child.slug}`).join(''));
    }
    return inner.length > 0 ? [name, inner] : name;
  });
}

function section(
  items: Project[],
  status: string,
  options: { starred?: string[]; visible?: (project: Project) => boolean } = {},
): SectionTree {
  const buckets = groupByStatus(items, new Set(options.starred));
  const shown = buckets.get(status)!.filter(options.visible ?? (() => true));
  return buildSectionTree(shown, buildFamilyIndex(buckets));
}

/** Slugs of the cards, in display order. */
function cards(tree: SectionTree, keys = tree.rootKeys): string[] {
  return keys.flatMap((key) => {
    const node = tree.nodes.get(key)!;
    return [...(node.project ? [node.project.slug] : []), ...cards(tree, node.childKeys)];
  });
}

describe('buildSectionTree', () => {
  it('puts children under their parent at any depth', () => {
    const items = [item('1', 'now'), item('2', 'now', '1'), item('3', 'now', '2')];
    expect(outline(section(items, 'now'))).toEqual([['1', [['2', ['3']]]]]);
  });

  it('folds the direct children of other sections, in section order then newest first', () => {
    const items = [
      item('1', 'now'),
      item('2', 'done', '1'),
      item('3', 'review', '1'),
      item('4', 'review', '1'),
      item('5', 'review', '2'),
    ];
    expect(outline(section(items, 'now'))).toEqual([['1', ['+4+3+2']]]);
  });

  it('groups the children of an absent parent under one link, with its other children', () => {
    const items = [
      item('1', 'review'),
      item('2', 'now', '1'),
      item('3', 'now', '1'),
      item('4', 'done', '1'),
    ];
    expect(outline(section(items, 'now'))).toEqual([['^1', ['3', '2', '+4']]]);
  });

  it('never hangs a child from its grandparent when the middle is absent', () => {
    const items = [item('1', 'now'), item('2', 'review', '1'), item('3', 'now', '2')];
    expect(outline(section(items, 'now'))).toEqual([
      ['^2', ['3']],
      ['1', ['+2']],
    ]);
  });

  it('gives a family the place of its best-placed member, at every level', () => {
    const items = [
      item('1', 'now'),
      item('2', 'now', '1'),
      item('3', 'now', '1'),
      item('4', 'now'),
      item('5', 'now', '2'),
      item('6', 'now'),
    ];
    expect(outline(section(items, 'now'))).toEqual(['6', ['1', [['2', ['5']], '3']], '4']);
    expect(cards(section(items, 'now', { starred: ['3'] }))).toEqual([
      '1',
      '3',
      '2',
      '5',
      '6',
      '4',
    ]);
  });

  it('ignores members of other sections when placing a family', () => {
    const items = [item('1', 'now'), item('2', 'now'), item('3', 'review', '1')];
    expect(cards(section(items, 'now'))).toEqual(['2', '1']);
  });

  it('treats a filtered-out project as absent, parent or child', () => {
    const items = [
      item('1', 'now'),
      item('2', 'now', '1'),
      item('3', 'now', '1'),
      item('4', 'done', '1'),
    ];
    const hiding = (slug: string) => ({ visible: (project: Project) => project.slug !== slug });
    expect(outline(section(items, 'now', hiding('1')))).toEqual([['^1', ['3', '2', '+4']]]);
    expect(outline(section(items, 'now', hiding('3')))).toEqual([['1', ['2', '+3+4']]]);
  });

  it('treats a picked status like any other filter', () => {
    const buckets = groupByStatus([item('1', 'now'), item('2', 'review', '1')]);
    const filter = { ...EMPTY_PROJECT_FILTER, status: 'now' };
    const shown = applyProjectFilter(buckets, filter, new Set(), null, new Set()).get('now')!;
    expect(outline(buildSectionTree(shown, buildFamilyIndex(buckets)))).toEqual([['1', ['+2']]]);
  });

  it('keeps a slug that no project has, and groups its children', () => {
    const items = [item('2', 'now', 'gone'), item('3', 'now', 'gone'), item('4', 'done', 'gone')];
    expect(outline(section(items, 'now'))).toEqual([['^missing:gone', ['3', '2', '+4']]]);
  });

  it('nests two unknown statuses, which share one section', () => {
    const items = [item('1', 'wip'), item('2', 'paused', '1')];
    expect(outline(section(items, '?'))).toEqual([['1', ['2']]]);
  });

  it('opens a loop at its oldest member, and shows each project once', () => {
    const loop = [item('1', 'now', '3'), item('2', 'now', '1'), item('3', 'now', '2')];
    const tail = item('4', 'now', '2');
    expect(outline(section([...loop, tail], 'now'))).toEqual([['1', [['2', ['4', '3']]]]]);
    expect(cards(section([item('1', 'now', '1')], 'now'))).toEqual(['1']);
  });

  it('survives a loop spread over sections', () => {
    const items = [item('1', 'now', '3'), item('2', 'review', '1'), item('3', 'now', '2')];
    expect(outline(section(items, 'now'))).toEqual([['^2', [['3', [['1', ['+2']]]]]]]);
    expect(outline(section(items, 'review'))).toEqual([['^1', [['2', ['+3']]]]]);
  });

  it('shows two projects of the same slug', () => {
    const twin = { ...item('1', 'now'), path: 'elsewhere/1' };
    expect(cards(section([item('1', 'now'), twin, item('2', 'now', '1')], 'now'))).toHaveLength(3);
  });

  it('reuses every node a change does not touch', () => {
    const before = [
      item('1', 'now'),
      item('2', 'now', '1'),
      item('3', 'now', '1'),
      item('4', 'now'),
    ];
    const first = section(before, 'now');
    const after = before.map((project) => (project.slug === '2' ? { ...project } : project));
    const buckets = groupByStatus(after);
    const second = buildSectionTree(buckets.get('now')!, buildFamilyIndex(buckets), first);
    for (const key of ['1', '3', '4']) expect(second.nodes.get(key)).toBe(first.nodes.get(key));
    expect(second.nodes.get('2')).not.toBe(first.nodes.get('2'));
  });

  it('stays near-linear: a deep chain and a wide family of 20,000 projects', () => {
    const count = 20_000;
    const slugOf = (index: number): string => String(index).padStart(6, '0');
    const chain = Array.from({ length: count }, (_, index) =>
      item(slugOf(index), 'done', index > 0 ? slugOf(index - 1) : null),
    );
    const wide = Array.from({ length: count }, (_, index) =>
      item(slugOf(index), 'done', index > 0 ? slugOf(0) : null),
    );
    for (const items of [chain, wide]) {
      const buckets = groupByStatus(items);
      const start = performance.now();
      const tree = buildSectionTree(buckets.get('done')!, buildFamilyIndex(buckets));
      // A quadratic build takes tens of seconds here.
      expect(performance.now() - start).toBeLessThan(2000);
      expect(tree.nodes.size).toBe(count);
      expect(tree.rootKeys).toHaveLength(1);
    }
  });
});

describe('otherChildrenLabel', () => {
  it('counts by section, and names the filter for the section itself', () => {
    const others = [
      item('1', 'now'),
      item('2', 'review'),
      item('3', 'review'),
      item('4', 'done'),
      item('5', 'wip'),
    ];
    expect(otherChildrenLabel('now', others)).toBe(
      'and 1 hidden by the filter, 2 in review, 1 in done, 1 in ?',
    );
    expect(otherChildrenLabel('?', [item('1', 'wip')])).toBe('and 1 hidden by the filter');
  });
});
