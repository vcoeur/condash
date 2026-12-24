// Pure logic of the project view: its header facts and the Files widget's tree.
// Dependency-free (types only) so it unit-tests without a DOM or Electron.

import type { ProjectFileEntry, ProjectFileKind, StepCounts } from '@shared/types';

/** From this many steps the progress bar is one plain bar, not segments. */
const PLAIN_BAR_FROM = 20;

/** What the progress bar and the Steps count show. Dropped steps count as done. */
export function stepProgress(counts: StepCounts): {
  resolved: number;
  total: number;
  segmented: boolean;
} {
  const resolved = counts.done + counts.dropped;
  const total = resolved + counts.todo + counts.doing + counts.blocked;
  return { resolved, total, segmented: total < PLAIN_BAR_FROM };
}

/** The day a dated slug starts with, short: the year only when it is not this one. */
export function projectDay(slug: string, today: Date = new Date()): string {
  const [year, month, day] = slug.slice(0, 10).split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: year === today.getFullYear() ? undefined : 'numeric',
  });
}

/** Conception convention: `local/` is gitignored scratch. Rendered dimmed,
 * badged, sorted last among top-level dirs, and collapsed by default. */
export const LOCAL_DIR = 'local';

/** One node of the preview's file tree, built from the flat
 * `listProjectFiles` entries. */
export interface FileTreeNode {
  /** Last path segment (display name). */
  name: string;
  /** Path relative to the project directory — the tree's stable key. */
  relPath: string;
  /** Absolute posix path on disk. */
  path: string;
  kind: ProjectFileKind;
  /** Child nodes, sorted dirs-first (see {@link buildFileTree}). Always
   * empty for files. */
  children: FileTreeNode[];
}

/** Does `node` get the gitignored-scratch treatment? True for the top-level
 * `local/` directory and everything inside it — but not for a top-level
 * *file* that happens to be named `local`. */
export function isLocalScratch(node: Pick<FileTreeNode, 'relPath' | 'kind'>): boolean {
  if (node.relPath === LOCAL_DIR) return node.kind === 'dir';
  return node.relPath.startsWith(`${LOCAL_DIR}/`);
}

/** Default expansion for a dir node: top-level dirs start expanded, except
 * the gitignored `local/` scratch dir; nested dirs start collapsed. The
 * widget lays user toggles over this as per-relPath overrides. */
export function defaultExpanded(node: FileTreeNode, depth: number): boolean {
  return depth === 0 && node.name !== LOCAL_DIR;
}

/** Dirs before files; `local/` last among top-level dirs; otherwise
 * alphabetical by name. */
function compareNodes(a: FileTreeNode, b: FileTreeNode, depth: number): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  if (depth === 0 && a.kind === 'dir') {
    const aLocal = a.name === LOCAL_DIR;
    const bLocal = b.name === LOCAL_DIR;
    if (aLocal !== bLocal) return aLocal ? 1 : -1;
  }
  return a.name.localeCompare(b.name);
}

function sortTree(nodes: FileTreeNode[], depth: number): void {
  nodes.sort((a, b) => compareNodes(a, b, depth));
  for (const node of nodes) {
    if (node.children.length > 0) sortTree(node.children, depth + 1);
  }
}

/** Absolute path of an entry's parent, derived by stripping the last
 * segment — used to give a synthesized dir node a usable `path` when its
 * own entry hasn't been seen yet. */
function parentPath(childAbsPath: string): string {
  const idx = childAbsPath.lastIndexOf('/');
  return idx > 0 ? childAbsPath.slice(0, idx) : childAbsPath;
}

/** The files the Files list shows: all but the project's own README.md. */
export function listedFiles(entries: readonly ProjectFileEntry[]): ProjectFileEntry[] {
  return entries.filter((entry) => entry.kind === 'file' && entry.relPath !== 'README.md');
}

/**
 * Build the preview's file tree from the flat `listProjectFiles` entries.
 * The top-level `README.md` is excluded (it has its own affordances in the
 * modal). Directory entries carry the structure; a file whose parent dir
 * entry is missing (hand-built fixture, races) still gets a synthesized dir
 * node so nothing is dropped. Every level is sorted dirs-first,
 * alphabetical, with `local/` forced last among top-level dirs.
 */
export function buildFileTree(entries: readonly ProjectFileEntry[]): FileTreeNode[] {
  const roots: FileTreeNode[] = [];
  const dirIndex = new Map<string, FileTreeNode>();

  const ensureDir = (relPath: string, absPath: string): FileTreeNode => {
    const existing = dirIndex.get(relPath);
    if (existing) return existing;
    const slash = relPath.lastIndexOf('/');
    const name = slash === -1 ? relPath : relPath.slice(slash + 1);
    const node: FileTreeNode = { name, relPath, path: absPath, kind: 'dir', children: [] };
    dirIndex.set(relPath, node);
    const siblings =
      slash === -1 ? roots : ensureDir(relPath.slice(0, slash), parentPath(absPath)).children;
    siblings.push(node);
    return node;
  };

  for (const entry of entries) {
    if (entry.relPath === 'README.md') continue;
    if (entry.kind === 'dir') {
      ensureDir(entry.relPath, entry.path);
      continue;
    }
    const slash = entry.relPath.lastIndexOf('/');
    const siblings =
      slash === -1
        ? roots
        : ensureDir(entry.relPath.slice(0, slash), parentPath(entry.path)).children;
    siblings.push({
      name: entry.name,
      relPath: entry.relPath,
      path: entry.path,
      kind: 'file',
      children: [],
    });
  }

  sortTree(roots, 0);
  return roots;
}

/** Own-field equality — everything but `children`, which
 * {@link reconcileLevel} compares recursively. */
function sameNodeFields(a: FileTreeNode, b: FileTreeNode): boolean {
  return a.name === b.name && a.relPath === b.relPath && a.path === b.path && a.kind === b.kind;
}

/** Reconcile one sibling level, keyed by `relPath`. Returns `previous`
 * itself when every position resolves to the same node object. */
function reconcileLevel(previous: FileTreeNode[], next: FileTreeNode[]): FileTreeNode[] {
  const prevByRelPath = new Map(previous.map((node) => [node.relPath, node]));
  const out = next.map((nextNode) => {
    const prevNode = prevByRelPath.get(nextNode.relPath);
    if (!prevNode) return nextNode;
    const children = reconcileLevel(prevNode.children, nextNode.children);
    if (children === prevNode.children && sameNodeFields(prevNode, nextNode)) return prevNode;
    // The subtree changed: keep the fresh node, but graft the reconciled
    // children so untouched grandchild subtrees still keep identity.
    nextNode.children = children;
    return nextNode;
  });
  const unchanged =
    out.length === previous.length && out.every((node, index) => node === previous[index]);
  return unchanged ? previous : out;
}

/**
 * Reconcile a freshly built tree against the previous render's tree,
 * reusing the previous node object for every subtree that is structurally
 * identical (same name / relPath / path / kind and recursively identical
 * children). An unchanged tree returns `previous` itself. This keeps node
 * identity stable across files refetches so the widget's reference-keyed
 * `<For>` only remounts rows whose subtree actually changed.
 */
export function reconcileFileTree(
  previous: FileTreeNode[] | undefined,
  next: FileTreeNode[],
): FileTreeNode[] {
  if (!previous) return next;
  return reconcileLevel(previous, next);
}
