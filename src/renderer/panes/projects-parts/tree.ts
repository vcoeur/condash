import type { Project } from '@shared/types';
import { PROJECT_SECTION_ORDER, sectionOf, UNKNOWN, waitsForUser } from './data';

const SECTIONS: readonly string[] = [...PROJECT_SECTION_ORDER, UNKNOWN];

/** Every project's place in its family, whatever its section or the filter. */
export interface FamilyIndex {
  bySlug: ReadonlyMap<string, Project>;
  /** Direct children by the slug they name as `parent:`, which may not exist. In
   *  section order, then newest first. */
  childrenOf: ReadonlyMap<string, readonly Project[]>;
}

/** The key of a group that names no section. */
export const HIDDEN_BY_FILTER = 'hidden';

/** Direct children of one parent that open and close together. Exactly one of the
 *  two lists is filled. */
export interface ChildGroup {
  /** The section of its projects, or `HIDDEN_BY_FILTER` for those of the parent's
   *  own section that the filter hides. */
  key: string;
  /** Keys of the entries drawn as cards, in display order. */
  cardKeys: readonly string[];
  /** Projects drawn as short lines, newest first. */
  lines: readonly Project[];
}

/** One entry of a section's tree: a project, or the absent parent of some. */
export interface TreeNode {
  /** Set when the entry is a card. */
  project?: Project;
  /** Set when the entry only names a parent that is absent from the section. */
  absentParent?: { slug: string; project?: Project };
  /** Its direct children, in section order. */
  groups: readonly ChildGroup[];
}

/** A section as a tree. Keys are strings, so a keyed `<For>` keeps an entry
 *  mounted while its content changes. */
export interface SectionTree {
  rootKeys: readonly string[];
  nodes: ReadonlyMap<string, TreeNode>;
}

const NO_GROUPS: readonly ChildGroup[] = [];

export function buildFamilyIndex(buckets: ReadonlyMap<string, readonly Project[]>): FamilyIndex {
  const bySlug = new Map<string, Project>();
  const childrenOf = new Map<string, Project[]>();
  for (const section of SECTIONS) {
    const newestFirst = [...(buckets.get(section) ?? [])].sort((a, b) =>
      a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0,
    );
    for (const project of newestFirst) {
      bySlug.set(project.slug, project);
      if (!project.parent) continue;
      const siblings = childrenOf.get(project.parent);
      if (siblings) siblings.push(project);
      else childrenOf.set(project.parent, [project]);
    }
  }
  return { bySlug, childrenOf };
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

function sameNode(a: TreeNode, b: TreeNode): boolean {
  return (
    a.project === b.project &&
    a.absentParent?.slug === b.absentParent?.slug &&
    a.absentParent?.project === b.absentParent?.project &&
    a.groups.length === b.groups.length &&
    a.groups.every((group, index) => sameGroup(group, b.groups[index]))
  );
}

function sameGroup(a: ChildGroup, b: ChildGroup): boolean {
  return a.key === b.key && sameList(a.cardKeys, b.cardKeys) && sameList(a.lines, b.lines);
}

/**
 * The direct children of one parent, grouped.
 *
 * @param section the section of the tree
 * @param cardKeys the children that are cards of that section
 * @param others the children that are not shown there
 */
function groupChildren(
  section: string,
  cardKeys: readonly string[],
  others: readonly Project[],
): readonly ChildGroup[] {
  if (cardKeys.length === 0 && others.length === 0) return NO_GROUPS;
  const bySection = new Map<string, Project[]>();
  for (const child of others) {
    const childSection = sectionOf(child.status);
    const members = bySection.get(childSection);
    if (members) members.push(child);
    else bySection.set(childSection, [child]);
  }
  const groups: ChildGroup[] = [];
  for (const key of SECTIONS) {
    if (key === section && cardKeys.length > 0) groups.push({ key, cardKeys, lines: [] });
    const lines = bySection.get(key);
    if (lines) groups.push({ key: key === section ? HIDDEN_BY_FILTER : key, cardKeys: [], lines });
  }
  return groups;
}

/**
 * Arrange the projects shown in one section as a tree.
 *
 * Each shown project appears exactly once: under its parent when that one is
 * shown too, else under a link to it. A `parent:` loop is opened at its oldest
 * member.
 *
 * @param shown the section's projects after filtering, best placed first; a
 *   family takes the place of its best-placed member
 * @param family the index over all projects, filtered out or not
 * @param previous the last tree of this section, whose unchanged nodes are reused
 */
export function buildSectionTree(
  shown: readonly Project[],
  family: FamilyIndex,
  previous?: SectionTree,
): SectionTree {
  const shownBySlug = new Map(shown.map((project) => [project.slug, project]));
  const rootKeys: string[] = [];
  const childKeys = new Map<string, string[]>();
  const absentParentSlugs = new Map<string, string>();
  const placed = new Set<Project>();

  const place = (project: Project, isLoopStart: boolean): void => {
    placed.add(project);
    if (!project.parent || isLoopStart) {
      rootKeys.push(project.path);
      return;
    }
    const shownParent = shownBySlug.get(project.parent);
    const parentKey = shownParent ? shownParent.path : `parent:${project.parent}`;
    if (!shownParent && !absentParentSlugs.has(parentKey)) {
      absentParentSlugs.set(parentKey, project.parent);
      rootKeys.push(parentKey);
    }
    const siblings = childKeys.get(parentKey);
    if (siblings) siblings.push(project.path);
    else childKeys.set(parentKey, [project.path]);
  };

  // Best placed first, and each one brings its ancestors along: a family is
  // therefore listed at the rank of its best-placed member, at every level.
  for (const project of shown) {
    const ancestry = new Set<Project>();
    let current: Project | undefined = project;
    while (current && !placed.has(current) && !ancestry.has(current)) {
      ancestry.add(current);
      current = current.parent ? shownBySlug.get(current.parent) : undefined;
    }
    let loopStart: Project | undefined;
    if (current && ancestry.has(current)) {
      const chain = [...ancestry];
      loopStart = chain
        .slice(chain.indexOf(current))
        .reduce((oldest, member) => (member.slug < oldest.slug ? member : oldest));
    }
    for (const member of ancestry) place(member, member === loopStart);
  }

  const section = shown.length > 0 ? sectionOf(shown[0].status) : UNKNOWN;
  const nodes = new Map<string, TreeNode>();
  const addNode = (key: string, slug: string, content: Partial<TreeNode>): void => {
    const node: TreeNode = {
      ...content,
      groups: groupChildren(
        section,
        childKeys.get(key) ?? [],
        (family.childrenOf.get(slug) ?? []).filter((child) => !shownBySlug.has(child.slug)),
      ),
    };
    const before = previous?.nodes.get(key);
    nodes.set(key, before && sameNode(before, node) ? before : node);
  };
  for (const project of shown) addNode(project.path, project.slug, { project });
  for (const [key, slug] of absentParentSlugs) {
    addNode(key, slug, { absentParent: { slug, project: family.bySlug.get(slug) } });
  }
  return { rootKeys, nodes };
}

/** What the button of a group says, such as "2 in review". */
export function groupLabel(group: ChildGroup): string {
  const count = group.cardKeys.length + group.lines.length;
  return group.key === HIDDEN_BY_FILTER
    ? `${count} hidden by the filter`
    : `${count} in ${group.key}`;
}

/** Whether a project that this group shows once open, at any depth, waits for the user. */
export function groupWaitsForUser(group: ChildGroup, nodes: SectionTree['nodes']): boolean {
  return (
    group.lines.some(waitsForUser) ||
    group.cardKeys.some((key) => {
      const node = nodes.get(key);
      if (!node) return false;
      return (
        (node.project !== undefined && waitsForUser(node.project)) ||
        node.groups.some((inner) => groupWaitsForUser(inner, nodes))
      );
    })
  );
}
