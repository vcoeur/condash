/**
 * Types for the auto-sync engine — a GUI-driven periodic committer that runs
 * `condash sync run` on a timer while a conception is open. The heavy lifting
 * (lock, quiet period, per-item/knowledge/meta grouping, push-retry) lives in
 * `src/main/sync/run.ts`; the engine is only the clock around it.
 */

/** Raw on-disk `autoSync` config block — mirrors the zod schema in
 *  `main/config-schema.ts` (all fields optional). Resolved into an
 *  {@link AutoSyncConfig} with defaults applied and the numbers clamped. */
export interface AutoSyncSettings {
  /** Master switch. Off by default — the engine ticks but never commits. */
  enabled?: boolean;
  /** How often to sweep and commit, in minutes. Clamped to 1–120 at read time. */
  intervalMinutes?: number;
  /** Files edited within this many seconds are left for the next sweep — the
   *  mid-edit guard. Clamped to 0–3600 at read time. */
  quietPeriodSeconds?: number;
  /** Push after committing. Default true. */
  push?: boolean;
  /** Default ff-only; opt-in safe-merge recovers clean/drafted-index divergence;
   * off skips fetch/integration. */
  integration?: 'off' | 'ff-only' | 'safe-merge';
}

/** Resolved auto-sync config (defaults applied, numbers clamped), used inside
 *  the main process. */
export interface AutoSyncConfig {
  enabled: boolean;
  intervalMinutes: number;
  quietPeriodSeconds: number;
  push: boolean;
  /** Default ff-only; safe-merge adds isolated divergence recovery; off skips integration. */
  integration: 'off' | 'ff-only' | 'safe-merge';
}

/** Where the engine is in its cycle — drives the Settings status line. */
export type AutoSyncPhase =
  /** Not enabled — the engine is armed but idle. */
  | 'disabled'
  /** Enabled and waiting for the next due time. */
  | 'idle'
  /** A sweep is in progress. */
  | 'syncing'
  /** The last sweep threw (mid-merge/conflict, or an unexpected error). */
  | 'error'
  /** The last sweep could not integrate with upstream (diverged, or the fetch
   *  / fast-forward failed) — the push was refused and a human reconciles. */
  | 'integration-needed';

/** What the last completed sweep did — shown in the Settings status line. */
export interface AutoSyncLastResult {
  /** Number of commits the sweep produced (0 when nothing had settled). */
  committed: number;
  /** Whether the branch was pushed. */
  pushed: boolean;
  /** A skipped/rejected push message, else null. */
  pushError: string | null;
  /** True when the sweep found the branch diverged from its upstream. */
  diverged: boolean;
  /** A fetch / fast-forward failure that skipped the push, else null. */
  integrateError: string | null;
}

/** One recent commit on the conception checkout, for the status-bar
 *  auto-sync indicator's click-to-view-commits popover. */
export interface SyncCommit {
  /** Short SHA (`%h`). */
  sha: string;
  /** Subject line (`%s`). */
  subject: string;
  /** git's relative-date rendering (`%cr`), e.g. `3 minutes ago`. */
  relativeTime: string;
  /** False when the commit is ahead of the upstream tracking ref (i.e. not
   *  yet pushed). */
  pushed: boolean;
}

/** Lightweight sync snapshot of the conception checkout — what the status-bar
 *  auto-sync indicator renders alongside the engine's {@link AutoSyncStatus}. */
export interface SyncStatusSnapshot {
  /** Uncommitted (settleable) files in the conception working tree — the
   *  "N to sync" count. Excludes gitignored paths. */
  pendingCount: number;
  /** Commits on HEAD not yet on the upstream tracking ref. */
  ahead: number;
  /** False when the branch has no upstream (nothing to push against). */
  hasUpstream: boolean;
  /** Most-recent commits, newest first (capped). */
  recentCommits: SyncCommit[];
  /** Epoch ms of the reading of the counts, which are kept for a while. Null when the
   *  conception is not in a git repository, where there is nothing to read. */
  readAt: number | null;
}

/** Renderer-safe snapshot of the engine, pushed on every state change. */
export interface AutoSyncStatus {
  phase: AutoSyncPhase;
  enabled: boolean;
  intervalMinutes: number;
  /** Epoch ms of the last completed sweep, or null if none yet this session. */
  lastRunAt: number | null;
  /** Epoch ms the next sweep is due, or null when disabled. */
  nextRunAt: number | null;
  lastResult: AutoSyncLastResult | null;
  /** A refusal/error from the last sweep (mid-merge, conflict, …), else null. */
  lastError: string | null;
  /** Session-scoped episode, retained across idle/syncing and disable/re-enable. */
  blockedEpisode?: { since: number; waitingCommits: number | null } | null;
}
