import chokidar, { type FSWatcher } from 'chokidar';
import { BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { toPosix } from '../shared/path';
import { EVENT_CHANNELS } from '../shared/ipc-channels';
import { safeSend } from './safe-send';
import { createShownWatcher, type ShownWatcher } from './shown-watcher';
import { reportWatcherError } from './watcher-status';
import type { TreeEvent } from '../shared/types';
import { conceptionConfigCandidates } from './condash-dir';
import { migrateLegacyConfig } from './condash-dir-migrate';
import { partitionScopesAndReport } from './scope-partition-migrate';
import { resolveConceptionPaths } from './conception-paths';
import {
  applyIndexFsEvent,
  clearSearchIndex,
  isReadmePath,
  rebuildSearchIndex,
} from './search/index-cache';
import { clearMentionNeedles, invalidateMentionNeedles } from './tab-mentions-source';
import { clearReadmeCache, invalidateReadmeCache } from './parse-cache';
import {
  buildWatchPaths,
  classify,
  isInProjectLocal,
  type ChokidarEvent,
  type RootSet,
  type WatchPaths,
} from './watch-classify';

const DEBOUNCE_MS = 250;
/** Nothing has come in the tree for this long: a checkout, for example, has ended. */
const SETTLED_MS = 500;
/** An agent can write all the time, so the repair does not wait for ever. */
const MAX_REPAIRS = 5;
/** Waits of `SETTLED_MS` before one repair ends all the same: the next one waits behind it. */
const MAX_SETTLE_WAITS = 60;
/** Far more than a large tree takes. chokidar may never say that it is ready. */
const MOST_READY_MS = 60_000;

const NODE_MODULES_RE = /[/\\]node_modules[/\\]/;
const DIST_RE = /[/\\]dist[/\\]/;
const TARGET_RE = /[/\\]target[/\\]/;
const DOTFILE_SEGMENT_RE = /(^|[/\\])\.[^/\\]+/;

let current: {
  path: string;
  watcher: FSWatcher;
  roots: RootSet;
  paths: WatchPaths;
  /** Also ends when chokidar has not said so for too long. */
  isReady: Promise<void>;
  /** The files and folders that came since it was attached. */
  arrivalCount: number;
} | null = null;
/** What the page shows of the paths that `current` does not follow. It belongs to the
 *  conception, so it survives the repair of the watcher. */
let shown: { path: string; watcher: ShownWatcher } | null = null;
/** The folders given to `current`, which does not see them come back. */
let givenFolders: ShownWatcher | null = null;
let isReturnQueued = false;
let timer: NodeJS.Timeout | null = null;
let pending: TreeEvent[] = [];
let pendingUnknown = false;
let pendingIndexWork: Promise<void>[] = [];
let publicationChain: Promise<void> = Promise.resolve();
let watcherGeneration = 0;
let rootGeneration = 0;
// Conception path for which we've already spent our one watcher re-arm. Keyed
// on the path so a genuinely new conception gets a fresh attempt, but a
// persistent error (e.g. EMFILE surviving the rebuild) can't loop (W3a).
let treeReArmedForPath: string | null = null;

/**
 * Tell the changes of a file or a folder that the page has on screen, when the watcher
 * does not.
 *
 * @returns Once that is so, whether the page must read it again, since it may have changed
 *   meanwhile. False when the watcher tells its changes anyway.
 */
export const followOnScreen = async (path: string): Promise<boolean> =>
  (await shown?.watcher.follow(path)) ?? false;

/** End one `followOnScreen`. */
export const unfollowOnScreen = (path: string): void => shown?.watcher.unfollow(path);

/** The page is gone, with all it had on screen. */
export const clearScreen = (): void => shown?.watcher.releaseAll();

/** Tell as changed what is on screen and could not be watched. Called at a focus. */
export const checkUnwatchedOnScreen = (): void => shown?.watcher.checkUnwatched();

/** @param opts.isAnother The path leads to another folder than the one watched, even if it
 *  is spelled the same: a folder can take the place of a link. */
export async function setWatchedConception(
  conceptionPath: string | null,
  opts: { deferIndexBuild?: boolean; isAnother?: boolean } = {},
): Promise<void> {
  if (current?.path === conceptionPath && !opts.isAnother) return;
  if (opts.isAnother) treeReArmedForPath = null;
  await replaceWatchedConception(conceptionPath, opts, false);
}

/** What the watcher of a conception is given, and what it leaves out of that. */
function watchPolicy(conceptionPath: string): {
  roots: RootSet;
  paths: WatchPaths;
  given: string[];
  /** Those of `given` that are folders. */
  folders: string[];
  ignored: (path: string) => boolean;
  /** Whether the watcher tells each change of a path. */
  isFollowed: (path: string) => boolean;
} {
  const { resources, skills } = resolveConceptionPaths();
  const roots: RootSet = {
    resources: toPosix(join(conceptionPath, resources)),
    skills: toPosix(join(conceptionPath, skills)),
  };
  // `resources/local/` is gitignored agent scratch, and its writes are constant:
  // `shown-watcher.ts` tells those of what is on screen, and no others.
  const resourcesLocal = `${roots.resources}/local`;
  const paths = buildWatchPaths(conceptionPath);

  // The dotfile-segment pattern excludes paths like `.git/…` from the watch
  // set. The skills root lives under `.agents/skills/` (agedum source),
  // which would normally be filtered out — bypass the rule for paths under
  // the skills/resources roots so a `.agents/skills/foo.md` change still
  // fires. The same bypass covers `<conception>/AGENTS.md`, the legacy
  // `.claude/CLAUDE.md` (both surfaced in the Skills pane as the pinned
  // callout), and the canonical per-conception config at
  // `.condash/settings.json` — that single file only, never the rest of
  // `.condash/` (its per-host state would flood events).
  const agentsRoot = toPosix(join(conceptionPath, 'AGENTS.md'));
  const claudeDot = toPosix(join(conceptionPath, '.claude', 'CLAUDE.md'));
  // Only the canonical `.condash/settings.json` (candidate 0) is dotfile-filtered
  // and so needs the ignore bypass; the two legacy names sit at the conception
  // root and are never filtered.
  const condashSettings = paths.configCandidates[0];
  const ignored = (path: string): boolean => {
    if (NODE_MODULES_RE.test(path) || DIST_RE.test(path) || TARGET_RE.test(path)) return true;
    // The `local/` exclusions run before the dotfile short-circuit
    // below (their paths carry no dotfile segment and would return early), so
    // the POSIX view is computed for every event — it already is downstream
    // (`isReadmePath`, `classify`), so this adds no per-event cost in
    // practice.
    const posix = toPosix(path);
    if (posix === resourcesLocal || posix.startsWith(`${resourcesLocal}/`)) return true;
    // The scratch of the projects can be most of the files of the tree, and each
    // file watched costs memory.
    if (isInProjectLocal(posix, paths)) return true;
    if (!DOTFILE_SEGMENT_RE.test(path)) return false;
    if (posix === roots.resources || posix.startsWith(`${roots.resources}/`)) return false;
    if (posix === roots.skills || posix.startsWith(`${roots.skills}/`)) return false;
    if (posix === agentsRoot) return false;
    if (posix === claudeDot) return false;
    if (posix === condashSettings) return false;
    return true;
  };

  const folders = ['projects', 'knowledge', resources, skills].map((folder) =>
    join(conceptionPath, folder),
  );
  const given = [
    ...folders,
    // Canonical per-conception config plus the two legacy names — the single
    // `conceptionConfigCandidates` list. The canonical file only, never the
    // whole `.condash/` dir.
    ...conceptionConfigCandidates(conceptionPath),
    // Conception-level AGENTS.md is the pinned Skills-pane callout
    // post-reframe; legacy CLAUDE.md (root and `.claude/`) still
    // surfaces for back-compat. Repaint the pane on edit, hence the
    // explicit watches.
    join(conceptionPath, 'AGENTS.md'),
    join(conceptionPath, 'CLAUDE.md'),
    join(conceptionPath, '.claude', 'CLAUDE.md'),
  ];
  // Not what it is given itself: chokidar does not see it come back. So the Resources pane
  // is read again each time it is shown, which `resources/local/` needs too: nothing tells
  // that this folder went while the pane was hidden.
  const insideGiven = given.map((path) => `${toPosix(path)}/`);
  const isFollowed = (path: string): boolean =>
    insideGiven.some((folder) => toPosix(path).startsWith(folder)) && !ignored(path);
  return { roots, paths, given, folders, ignored, isFollowed };
}

/** Attach the watcher again when a folder it was given comes, comes back or is replaced. */
function watchGivenFolders(conceptionPath: string): ShownWatcher {
  const watcher = createShownWatcher({
    root: conceptionPath,
    isShallow: true,
    isLeftOut: () => true,
    onChange: (folder) => {
      // The watcher tells itself that one went.
      if (isReturnQueued || !existsSync(folder)) return;
      isReturnQueued = true;
      queueRefresh();
    },
    onError: (error) => reportWatcherError(error, 'the folders of the conception'),
  });
  for (const folder of watchPolicy(conceptionPath).folders) void watcher.follow(folder);
  return watcher;
}

function watchScreen(conceptionPath: string): ShownWatcher {
  const { roots, paths, isFollowed } = watchPolicy(conceptionPath);
  return createShownWatcher({
    root: conceptionPath,
    isLeftOut: (path) => !isFollowed(path),
    onChange: (path) => {
      // Search has nothing of these paths either. A file, whatever it is: a folder that comes
      // or goes there changes no project and no tree but the one it is in.
      const event = classify('change', path, roots, paths);
      // It has a name, so what is in no pane does not reload them all.
      queueEvent(event.kind === 'unknown' ? { kind: 'file', path } : event);
      schedule();
    },
    onError: (error) => reportWatcherError(error, 'what is on screen'),
  });
}

async function replaceWatchedConception(
  conceptionPath: string | null,
  opts: { deferIndexBuild?: boolean },
  sameRoot: boolean,
): Promise<void> {
  const generation = ++watcherGeneration;
  if (!sameRoot) {
    rootGeneration++;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = [];
    pendingUnknown = false;
    pendingIndexWork = [];
    publicationChain = Promise.resolve();
    refreshChain = Promise.resolve();
    isReturnQueued = false;
    givenFolders?.releaseAll();
    givenFolders = conceptionPath ? watchGivenFolders(conceptionPath) : null;
    if (shown && shown.path === conceptionPath) {
      // The page keeps under the same path what it shows of the other folder.
      shown.watcher.restart();
    } else {
      shown?.watcher.releaseAll();
      shown = conceptionPath
        ? { path: conceptionPath, watcher: watchScreen(conceptionPath) }
        : null;
    }
  }

  // Clear RAM before retained same-root notifications can publish: queries use
  // disk fallback until the replacement index is ready, never the old cache.
  clearSearchIndex();
  clearReadmeCache();
  // Same reason: the needle set names the old tree's projects, and serving it
  // against the new one would suggest projects that are not there.
  clearMentionNeedles();

  if (current) {
    await current.watcher.close().catch(() => undefined);
  }
  if (generation !== watcherGeneration) return;
  current = null;
  if (!conceptionPath) return;

  // One-shot migration of legacy `condash.json` / `configuration.json` →
  // `.condash/settings.json`. Idempotent and silent when there's nothing
  // to do. Runs before the watcher attaches so the renderer's first
  // config read sees the post-migration state.
  await migrateLegacyConfig(conceptionPath).catch((err) => {
    process.stderr.write(`condash: migrateLegacyConfig failed: ${err}\n`);
  });
  if (generation !== watcherGeneration) return;

  // Partition settings into the post-revamp layout: each key in exactly one
  // file (personal → settings.json, this-tree → .condash/settings.json).
  // Idempotent; writes nothing once both files are already partitioned.
  await partitionScopesAndReport(conceptionPath);
  if (generation !== watcherGeneration) return;

  const { roots, paths, given, ignored } = watchPolicy(conceptionPath);
  // chokidar counts a missing path twice, and is ready before it has read the others. The
  // repair waits for it, so it gives the missing ones after.
  const first = sameRoot ? given.filter((path) => existsSync(path)) : given;
  const watcher = chokidar.watch(first, {
    ignored,
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 },
  });

  const isReady =
    first.length === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          watcher.once('ready', () => resolve());
          setTimeout(resolve, MOST_READY_MS).unref();
        });
  if (sameRoot) {
    const later = given.filter((path) => !first.includes(path));
    void isReady.then(() => {
      if (generation === watcherGeneration) watcher.add(later);
    });
  }
  watcher.on('all', (eventName, path) => {
    if (generation !== watcherGeneration) return;
    if (current && eventName.startsWith('add')) current.arrivalCount += 1;
    onWatchEvent(eventName, path, roots, paths);
  });
  watcher.on('error', (err) => {
    if (generation !== watcherGeneration) return;
    // Surface the failure to the user (inotify exhaustion etc. would otherwise
    // silently leave the tree views stale), then attempt ONE re-arm for this
    // conception — the rebuild both re-establishes coverage after a transient
    // failure and, via refreshWatchedConception, pushes a synthetic full-refresh
    // so nothing changed during the gap is missed (W3).
    reportWatcherError(err, 'conception tree');
    if (treeReArmedForPath !== conceptionPath) {
      treeReArmedForPath = conceptionPath;
      queueRefresh();
    }
  });

  current = { path: conceptionPath, watcher, roots, paths, isReady, arrivalCount: 0 };

  // Build the in-memory search index for the markdown sources. Fire-and-forget
  // so it never blocks boot; queries fall back to the on-disk scan until it
  // resolves, and the watcher keeps it fresh thereafter.
  //
  // On the boot call (`deferIndexBuild`) this rebuild — a full-tree re-read of
  // ~700 files — is skipped here and kicked by index.ts after `ready-to-show` +
  // an idle tick instead (S8), so it never competes with the renderer's first
  // listProjects/listRepos and the chokidar install for the cold page cache.
  // Search stays correct in the gap: index-cache returns null while unbuilt and
  // search/index.ts falls back to an on-disk scan. Conception switches / error
  // recovery leave `deferIndexBuild` unset and rebuild immediately.
  if (!opts.deferIndexBuild) buildIndex(conceptionPath);
}

const buildIndex = (conceptionPath: string): void =>
  void rebuildSearchIndex(conceptionPath).catch((err) => {
    console.error('[watcher] rebuildSearchIndex failed', err);
  });

function queueRefresh(): void {
  const root = rootGeneration;
  refreshChain = refreshChain
    .then(() => refreshWatchedConception(root))
    .catch((e) => console.error('[watcher] re-arm failed', e));
}

/**
 * Attach the watcher of the current root again, after it failed or when a folder it was given
 * came back. Routine configuration edits keep the live watcher: its roots and ignore policy
 * are fixed.
 *
 * chokidar can miss what is written in a folder while it reads it. So when something came
 * meanwhile, as during a checkout, it is attached once more after that has ended.
 */
async function refreshWatchedConception(root: number): Promise<void> {
  isReturnQueued = false;
  for (let repairCount = 0; repairCount < MAX_REPAIRS; repairCount += 1) {
    if (!current || root !== rootGeneration) return;
    const { path } = current;
    // Received notifications belong to the conception, not this watcher instance.
    // Re-arm preserves their debounce/publication chain; root departure drops it.
    await replaceWatchedConception(path, { deferIndexBuild: true }, true);
    const attached = current;
    await attached?.isReady;
    if (root !== rootGeneration || !attached || current !== attached) return;
    // What changed until now was not told: the page reads everything again (W3b).
    clearReadmeCache();
    clearMentionNeedles();
    buildIndex(path);
    queueEvent({ kind: 'unknown' });
    schedule();

    let arrivalCount: number;
    let waitCount = 0;
    do {
      arrivalCount = attached.arrivalCount;
      await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
      waitCount += 1;
    } while (arrivalCount !== attached.arrivalCount && waitCount < MAX_SETTLE_WAITS);
    if (arrivalCount === 0) return;
  }
}

// Error repair is queued with root ownership so departure cancels stale re-arm.
let refreshChain: Promise<void> = Promise.resolve();

function onWatchEvent(eventName: string, path: string, roots: RootSet, paths: WatchPaths): void {
  // Keep the in-memory search index incrementally fresh. Independent of the
  // renderer `classify` below and broader: it indexes project notes too (which
  // classify routes to a scoped project-card patch), and only touches indexed
  // markdown files.
  if (current) {
    const owner = current;
    const generation = watcherGeneration;
    const work = applyIndexFsEvent(owner.path, eventName, path).catch((err) => {
      console.error('[watcher] applyIndexFsEvent failed', err);
      if (current === owner && generation === watcherGeneration) clearSearchIndex();
    });
    pendingIndexWork.push(work);
  }

  // Drop the README parse memo for a file that changed or was removed so the
  // next listProjects/getProject re-parses it (R2). Keyed by path, so this is a
  // cheap no-op for the (vast majority of) non-README events.
  if (eventName === 'change' || eventName === 'unlink') {
    invalidateReadmeCache(path);
  }

  // A README event can add, close, or re-branch a project, all of which change
  // what the tab-mention scan should recognise. Includes `add`, unlike the memo
  // drop above: a brand-new project has nothing cached to invalidate but must
  // still become recognisable. The rebuild itself is lazy — the next scan does
  // it, off this thread.
  if (isReadmePath(toPosix(path))) {
    invalidateMentionNeedles();
  }

  queueEvent(classify(eventName as ChokidarEvent, path, roots, paths));
  // Config cannot change the fixed watch set. Keep this handle and its pending
  // stability checks alive; the typed config event already refreshes consumers.
  schedule();
}

function queueEvent(event: TreeEvent): void {
  if (event.kind === 'unknown') pendingUnknown = true;
  else pending.push(event);
}

function schedule(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const events = pendingUnknown ? [...pending, { kind: 'unknown' } as TreeEvent] : pending;
    const indexWork = pendingIndexWork;
    const root = rootGeneration;
    pending = [];
    pendingUnknown = false;
    pendingIndexWork = [];
    if (events.length === 0) return;
    publicationChain = publicationChain
      .then(async () => {
        await Promise.all(indexWork);
        if (root !== rootGeneration) return;
        for (const win of BrowserWindow.getAllWindows()) {
          if (win.isDestroyed()) continue;
          safeSend(win.webContents, EVENT_CHANNELS.treeEvents, events);
        }
      })
      .catch((error) => console.error('[watcher] publication failed', error));
  }, DEBOUNCE_MS);
}
