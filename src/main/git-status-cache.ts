// Tiny in-memory cache for `git status` results keyed by working-tree path.
//
// listRepos() ends up running `git status` once per repo + once per worktree
// every time the Code pane refreshes. With ~10 repos and ~2 worktrees apiece
// that's 30 git invocations on every render — fast on its own but adds up
// when the user mashes Refresh or chokidar fires. At the ~29-entry registry
// of #475 the same path reached ~90 spawns per refresh; each lookup here goes
// through the shared `withGitSlot` cap so they can't all fork at once.
//
// Strategy: cache for a short TTL. Dirty counts can lag a few seconds — the
// user is the one editing files in those repos, so any change they care
// about is followed by a click on Refresh (which invalidates) or a chokidar
// event (which we hook here too).
//
// Not an LRU — the working-set is small. We keep entries forever and rely on
// `invalidate()` / `invalidatePath()` to drop them.

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { SimpleGit } from 'simple-git';
import type { UpstreamStatus } from '../shared/types';
import { exec } from './exec';
import { withGitSlot } from './git-concurrency';
import { perfLog } from './perf-log';

// `simple-git` is dynamic-imported at its call site (below) rather than
// statically, so importing this module — which happens on the pre-window boot
// path via `repo-watchers` / `ipc/repos` — doesn't evaluate simple-git's module
// graph before first paint. It loads on the first `git status`
// (a post-window Code-pane read). Mirrors the CLI's lazy-dispatch split.
async function loadSimpleGit(): Promise<typeof import('simple-git').simpleGit> {
  return (await import('simple-git')).simpleGit;
}

/** A resolved cache slot, or the in-flight promise for a miss being
 *  computed. Storing the promise lets concurrent misses coalesce onto one
 *  `git status`, and lets `invalidateForPath` during flight drop the pending
 *  slot so the completing computation can't resurrect a stale value. */
type CacheSlot =
  | { kind: 'done'; dirty: number | null; capturedAt: number }
  | { kind: 'pending'; promise: Promise<number | null> };

/** `none`: there is nothing to compare the branch with. `unreadable`: git failed. */
export type UpstreamReading = UpstreamStatus | 'none' | 'unreadable';

/** Twin of `cache` for upstream lookups. Same TTL, separate map so the two
 *  refresh paths (worktree edits vs. push/fetch) don't invalidate each
 *  other unnecessarily. */
interface UpstreamCacheEntry {
  upstream: UpstreamReading;
  capturedAt: number;
}
const upstreamCache = new Map<string, UpstreamCacheEntry>();

interface DirtyCountOptions {
  /** When true, scope `git status` to the cwd subtree (`-- .`). Used for
   * subrepo entries that aren't their own .git but live inside a parent
   * repo, so the parent's dirty entries don't bleed into the subrepo card. */
  scopeToSubtree?: boolean;
}

/** Freshness window for a completed lookup. Exported so the tests derive their
 *  clock jumps from it instead of restating the number.
 *
 *  Raised from 3 s in #475: a burst of filesystem activity re-triggered the
 *  whole ~90-spawn fan-out repeatedly rather than coalescing onto one scan. The
 *  window is not what keeps a dirty count honest — a real edit invalidates the
 *  entry outright, through the Refresh button (`invalidateAll`) or the
 *  per-worktree chokidar watchers in `repo-watchers.ts` (`invalidateForPath`).
 *  It only bounds how long an *unwatched* change stays invisible, so trading
 *  seconds of that for a fan-out that fires far less often is the right side
 *  of the deal.
 *
 *  Raised again to 60 s (B1a): the status bar polls the conception's
 *  dirty/upstream snapshot every 20 s (`POLL_MS` in
 *  `status-bar-indicators.tsx`), and a 12 s window sat *below* that cadence —
 *  every poll was a guaranteed miss, ~8,200 git spawns/day measured idle. At
 *  60 s a steady-state poll hits the cache; invalidation above still busts it
 *  the moment a real change lands. */
export const STATUS_TTL_MS = 60_000;
const cache = new Map<string, CacheSlot>();

function cacheKey(path: string, opts: DirtyCountOptions): string {
  return opts.scopeToSubtree ? `${path}::scope=subtree` : path;
}

/**
 * The subtree's path prefix relative to the repo top-level (e.g. `sub/dir/`,
 * empty at the root), via `git rev-parse --show-prefix`. `git status
 * --porcelain` reports paths relative to the REPO ROOT even when run from a
 * subtree cwd, so any consumer that wants cwd-relative paths must strip this
 * prefix first. Only worth a git call when the lookup is subtree-scoped —
 * a worktree-root cwd has an empty prefix by definition.
 */
export async function statusPathPrefix(git: SimpleGit, scopeToSubtree: boolean): Promise<string> {
  if (!scopeToSubtree) return '';
  try {
    return (await withGitSlot(() => git.raw(['rev-parse', '--show-prefix']))).trim();
  } catch {
    return '';
  }
}

/** Strip the repo-root → cwd `prefix` from a root-relative porcelain path. */
export function stripStatusPrefix(rootRelative: string, prefix: string): string {
  return prefix && rootRelative.startsWith(prefix)
    ? rootRelative.slice(prefix.length)
    : rootRelative;
}

/**
 * `git status --porcelain` line shape: two status chars, a space, then the
 * filename (with a `-> newname` rename suffix when applicable). Untracked
 * files use `?? ` as the status prefix; renames use `R `, modifications
 * `M `, etc. We only need to filter zero-byte untracked files (sandbox
 * runtime artifacts), so just look for the `??` prefix. The reported path is
 * relative to the repo root; `prefix` (see {@link statusPathPrefix}) maps it
 * back under `cwd` when the status ran subtree-scoped.
 */
export async function isZeroByteUntracked(
  line: string,
  cwd: string,
  prefix = '',
): Promise<boolean> {
  if (!line.startsWith('?? ')) return false;
  const rel = stripStatusPrefix(line.slice(3).trim(), prefix);
  if (!rel) return false;
  try {
    const stat = await fs.stat(join(cwd, rel));
    return stat.isFile() && stat.size === 0;
  } catch {
    return false;
  }
}

/** Look up dirty count for a working tree. Reads from cache when fresh,
 * otherwise runs `git status` and stores the result. Returns null when git
 * couldn't run (path missing, not a repo, etc).
 *
 * Concurrent misses on the same key coalesce onto a single in-flight
 * `git status` (the pending promise lives in the map). The TTL clock starts
 * when the result lands, preserving the {@link STATUS_TTL_MS} freshness window
 * documented in internals §3; an `invalidateForPath` during flight drops the
 * pending slot, so the completing computation is discarded rather than written
 * back.
 *
 * Filters out zero-byte untracked files — those are typically sandbox
 * runtime artifacts (scratch logs, empty placeholder files) that the user
 * doesn't want surfacing as "dirty" on the Code pane. */
export async function getDirtyCount(
  path: string,
  opts: DirtyCountOptions = {},
): Promise<number | null> {
  const key = cacheKey(path, opts);
  const slot = cache.get(key);
  if (slot) {
    if (slot.kind === 'pending') return slot.promise;
    if (Date.now() - slot.capturedAt < STATUS_TTL_MS) return slot.dirty;
  }
  const pending: CacheSlot = {
    kind: 'pending',
    promise: computeDirtyCount(path, opts).then((dirty) => {
      // Publish only if our pending slot is still current — an invalidate
      // (or invalidateAll) during flight means this result may already be
      // stale, so the next caller should recompute.
      if (cache.get(key) === pending) {
        cache.set(key, { kind: 'done', dirty, capturedAt: Date.now() });
      }
      return dirty;
    }),
  };
  cache.set(key, pending);
  return pending.promise;
}

/** The uncached `git status` computation behind {@link getDirtyCount}. Carries
 *  the `gitStatus` perf span: wall clock, so most of it is the git subprocess
 *  rather than main-thread block time — read it as "a status was in flight",
 *  not as delay attributable to this window. */
async function computeDirtyCount(path: string, opts: DirtyCountOptions): Promise<number | null> {
  const span = perfLog.startSpan();
  try {
    return await runDirtyCount(path, opts);
  } finally {
    perfLog.endSpan('gitStatus', span);
  }
}

/** The body of {@link computeDirtyCount}, split out so the span brackets it. */
async function runDirtyCount(path: string, opts: DirtyCountOptions): Promise<number | null> {
  try {
    const simpleGit = await loadSimpleGit();
    const git = simpleGit({ baseDir: path });
    // Use the raw porcelain output so we can filter on the status prefix
    // without re-parsing simple-git's already-parsed shape. `-- .` scopes
    // the report to the current subtree when `scopeToSubtree` is set —
    // critical for subrepo entries that share a .git with their parent.
    // A plain `git status` takes `index.lock` to save refreshed stat data, which
    // can abort a sweep or a user's own git command running at the same time.
    const args = ['--no-optional-locks', 'status', '--porcelain=v1'];
    if (opts.scopeToSubtree) args.push('--', '.');
    const prefix = await statusPathPrefix(git, opts.scopeToSubtree === true);
    const out = await withGitSlot(() => git.raw(args));
    const lines = out.split('\n').filter((l) => l.length > 0);

    const untrackedChecks = await Promise.all(
      lines.map(async (line) => ({ line, skip: await isZeroByteUntracked(line, path, prefix) })),
    );
    return untrackedChecks.filter((c) => !c.skip).length;
  } catch {
    return null;
  }
}

/** When what the cache holds of a working tree was read: its older half, or now when it
 *  holds nothing any more. */
export function statusReadAt(path: string): number {
  const dirty = cache.get(path);
  const dirtyAt = dirty?.kind === 'done' ? dirty.capturedAt : Infinity;
  return Math.min(Date.now(), dirtyAt, upstreamCache.get(path)?.capturedAt ?? Infinity);
}

/** Drop every cached entry. Called from the Refresh button and any other
 * explicit "I want fresh data" path. */
export function invalidateAll(): void {
  cache.clear();
  upstreamCache.clear();
}

/** Drop the entry whose working tree contains `path`. Useful when the
 * file watcher reports a write — we don't know which repo it belongs to,
 * so we drop any cache entry that's a prefix of the changed path.
 *
 * Cache keys are the working tree path (optionally suffixed with a
 * scope marker). Strip the suffix before doing prefix comparisons. */
export function invalidateForPath(path: string): void {
  for (const key of [...cache.keys()]) {
    const wt = key.split('::')[0];
    if (path === wt || path.startsWith(`${wt}/`)) cache.delete(key);
  }
  for (const key of [...upstreamCache.keys()]) {
    if (path === key || path.startsWith(`${key}/`)) upstreamCache.delete(key);
  }
}

/** The upstream tracking summary of a working tree, null when there is none to show:
 *  {@link readUpstream} tells why. */
export async function getUpstreamStatus(path: string): Promise<UpstreamStatus | null> {
  const upstream = await readUpstream(path);
  return typeof upstream === 'string' ? null : upstream;
}

/** Look up the upstream of a working tree. Cached for the same TTL as the
 *  dirty-count lookup — invalidated by `invalidateForPath` (driven by FS-watcher
 *  signals on `.git/refs/{heads,remotes}/`, `.git/packed-refs`, `.git/FETCH_HEAD`,
 *  `.git/config`).
 *
 *  Two git calls per miss:
 *    - `rev-parse --abbrev-ref --symbolic-full-name @{u}` for the ref name
 *    - `rev-list --count @{u}..HEAD` for the ahead count. */
export async function readUpstream(path: string): Promise<UpstreamReading> {
  const now = Date.now();
  const cached = upstreamCache.get(path);
  if (cached && now - cached.capturedAt < STATUS_TTL_MS) return cached.upstream;
  const span = perfLog.startSpan();
  try {
    const upstream = await computeUpstream(path);
    upstreamCache.set(path, { upstream, capturedAt: now });
    return upstream;
  } finally {
    // Misses only — a cache hit returns above and must not inflate the count.
    perfLog.endSpan('gitUpstream', span);
  }
}

type RunGit = (...args: string[]) => Promise<string>;

/** The uncached body of {@link readUpstream}. */
async function computeUpstream(path: string): Promise<UpstreamReading> {
  const git: RunGit = async (...args) =>
    (await withGitSlot(() => exec('git', args, { cwd: path }))).stdout.trim();
  let upstreamRef: string;
  try {
    upstreamRef = await git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}');
  } catch (err) {
    const reason = String((err as { stderr?: string }).stderr);
    // Also what git says of a branch that it cannot read.
    if (reason.includes('HEAD does not point to a branch')) {
      return (await isOnNoBranch(git)) ? 'none' : 'unreadable';
    }
    return isWithoutUpstream(reason) ? 'none' : 'unreadable';
  }
  try {
    const ahead = Number.parseInt(await git('rev-list', '--count', '@{u}..HEAD'), 10);
    return { upstreamRef, ahead };
  } catch {
    // Asked only now, so that the other repositories do not pay for it.
    return (await isWithoutCommit(git)) ? 'none' : 'unreadable';
  }
}

/** Whether git, which `exec` runs in English, found no upstream: none is set, the branch has
 *  no commit yet, or the upstream is not fetched or is gone. */
function isWithoutUpstream(reason: string): boolean {
  if (reason.includes('ignoring broken ref')) return false;
  return /no upstream configured|no such branch|not stored as a remote-tracking branch|unknown revision/.test(
    reason,
  );
}

/** Whether HEAD is detached, or on a ref that is no branch. `symbolic-ref -q` exits with 1
 *  on a detached HEAD, and with 128 on a failure. */
async function isOnNoBranch(git: RunGit): Promise<boolean> {
  return git('symbolic-ref', '-q', 'HEAD').then(
    (ref) => !ref.startsWith('refs/heads/'),
    (err: { code?: unknown }) => err.code === 1,
  );
}

/** Whether the branch has no commit yet, as in a clone made while the remote was empty. Such
 *  a branch has nothing to push. A branch to a missing commit still gives its id here. */
async function isWithoutCommit(git: RunGit): Promise<boolean> {
  return git('rev-parse', '-q', '--verify', 'HEAD').then(
    () => false,
    (err: { code?: unknown }) => err.code === 1,
  );
}
