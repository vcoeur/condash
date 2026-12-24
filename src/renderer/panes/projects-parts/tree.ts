import type { Project } from '@shared/types';
import { type Group, PROJECT_SECTION_ORDER, sectionOf, UNKNOWN } from './data';

/** Every project's place in its family, whatever its section or the filter. */
export interface FamilyIndex {
  bySlug: ReadonlyMap<string, Project>;
  /** Direct children by the slug they name as `parent:`, which may not exist. In
   *  section order, then newest first. */
  childrenOf: ReadonlyMap<string, readonly Project[]>;
}

/** One entry of a section's tree: a project, or the absent parent of some. */
export interface TreeNode {
  /** Set when the entry is a card. */
  project?: Project;
  /** Set when the entry only names a parent that is absent from the section. */
  absentParent?: { slug: string; project?: Project };
  /** Keys of the entries under this one, in display order. */
  childKeys: readonly string[];
  /** Direct children that are absent from the section. */
  otherChildren: readonly Project[];
}

/** A section as a tree. Keys are strings, so a keyed `<For>` keeps an entry
 *  mounted while its content changes. */
export interface SectionTree {
  rootKeys: readonly string[];
  nodes: ReadonlyMap<string, TreeNode>;
}

const NO_PROJECTS: readonly Project[] = [];

export function buildFamilyIndex(buckets: ReadonlyMap<string, readonly Project[]>): FamilyIndex {
  const bySlug = new Map<string, Project>();
  const childrenOf = new Map<string, Project[]>();
  for (const section of [...PROJECT_SECTION_ORDER, UNKNOWN]) {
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
    sameList(a.childKeys, b.childKeys) &&
    sameList(a.otherChildren, b.otherChildren)
  );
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

  const nodes = new Map<string, TreeNode>();
  const addNode = (key: string, slug: string, content: Partial<TreeNode>): void => {
    const node: TreeNode = {
      ...content,
      childKeys: childKeys.get(key) ?? [],
      otherChildren: (family.childrenOf.get(slug) ?? NO_PROJECTS).filter(
        (child) => !shownBySlug.has(child.slug),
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

/** What the fold of absent children says, such as "and 2 in review, 1 in done". A
 *  child of the section's own status can only be missing because of the filter. */
export function otherChildrenLabel(section: Group['status'], others: readonly Project[]): string {
  const counts = new Map<string, number>();
  for (const child of others) {
    const childSection = sectionOf(child.status);
    counts.set(childSection, (counts.get(childSection) ?? 0) + 1);
  }
  const parts = Array.from(counts, ([childSection, count]) =>
    childSection === section ? `${count} hidden by the filter` : `${count} in ${childSection}`,
  );
  return `and ${parts.join(', ')}`;
}
