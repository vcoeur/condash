/**
 * Status-bar sync indicators — the two live widgets that replaced the static
 * `auto-sync on` badge:
 *
 *   - **Auto-sync**: a state dot + label (synced / N to sync / syncing / failed
 *     / off), a "Sync now" button (one immediate sweep via `autoSyncNow`), and a
 *     click-to-open popover listing the conception's most recent commits.
 *   - **Shipped skills**: a state dot + label (synced / needs install / from a
 *     newer condash), with an "Install" action that runs `condash skills install`
 *     in a fresh terminal tab when the shipped skills are missing or outdated.
 *
 * Both read read-only snapshots on a poll + on the `auto-sync-status` push, so
 * they stay live without owning any engine state.
 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { AutoSyncStatus, SkillsSyncStatus, SyncStatusSnapshot } from '@shared/types';
import { describeNewerSkills } from '@shared/shipped-version';
import { POLL_MS } from '@shared/status-poll';
import { createPositionedPopover } from './popover';
import { createSnapshotOwner } from './status-bar-ownership';
import { Button } from './actions';
import { createTooltipAge } from './age';
/** Command the Install button runs — matches the Skills-pane hint. */
const SKILLS_INSTALL_CMD = 'condash skills install';

type SyncState =
  | 'off'
  | 'syncing'
  | 'error'
  | 'integration-needed'
  | 'pending'
  | 'synced'
  | 'unknown';
type SkillsState = 'synced' | 'update' | 'install' | 'newer' | 'unknown';

interface StatusBarIndicatorsProps {
  /** Active conception path — a change re-reads both snapshots. */
  conceptionPath: () => string | null;
  /** The skills snapshot. Held by the caller, since the Skills pane shows it too. */
  skills: () => SkillsSyncStatus | null;
  onSkillsChange: (snapshot: SkillsSyncStatus | null) => void;
  /** Run `condash skills install` (in a terminal tab); wired to the bridge.
   *  Resolves when the command has been delivered to its tab — which is not
   *  immediate, so the button waits on it rather than firing and forgetting —
   *  and answers false when it never got there. */
  onInstallSkills: () => Promise<boolean>;
  flashToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
  /** The bar cannot be used while the conception changes, nor what it opened. */
  conceptionChanging: () => boolean;
}

export function StatusBarIndicators(props: StatusBarIndicatorsProps) {
  const [sync, setSync] = createSignal<SyncStatusSnapshot | null>(null);
  const [isSyncUnreadable, setSyncUnreadable] = createSignal(false);
  const syncAge = createTooltipAge();
  const [auto, setAuto] = createSignal<AutoSyncStatus | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [installing, setInstalling] = createSignal(false);

  // ── Snapshot ownership ──────────────────────────────────────────────
  // The sync and Skills snapshots each get an independent single-flight /
  // trailing owner: at most one read in flight, a trigger during a flight
  // coalesces into exactly one trailing read, and every read captures the
  // conception context so a switch invalidates the old context's replies
  // even when they resolve last. Failures keep the last snapshot — a
  // transient read must not blank the bar.
  const syncOwner = createSnapshotOwner<SyncStatusSnapshot>({
    fetch: async () => {
      const snapshot = await window.condash.syncStatusSnapshot();
      if (!snapshot) throw new Error('git cannot read the conception');
      return snapshot;
    },
    apply: (snapshot) => {
      setSync(snapshot);
      setSyncUnreadable(false);
    },
    onFailure: () => setSyncUnreadable(true),
  });
  const skillsOwner = createSnapshotOwner<SkillsSyncStatus>({
    fetch: () => window.condash.skillsSyncStatus(),
    apply: (snapshot) => props.onSkillsChange(snapshot),
  });
  onCleanup(() => {
    syncOwner.dispose();
    skillsOwner.dispose();
  });

  const refreshSync = (): Promise<void> => syncOwner.refresh();
  const refreshSkills = (): Promise<void> => skillsOwner.refresh();

  // Seed + subscribe to the engine push. A completed sweep changes the pending
  // count and the commit list, so refresh the snapshot when the push lands.
  onMount(() => {
    void window.condash.autoSyncGetStatus().then(setAuto);
    const unsubscribe = window.condash.onAutoSyncStatus((status) => {
      setAuto(status);
      void refreshSync();
    });
    onCleanup(unsubscribe);
  });

  /** Pending post-install refreshes, so switching conception can drop them.
   *  They also own the `installing` reset, which would otherwise stay set. */
  let installTimers: ReturnType<typeof setTimeout>[] = [];
  const clearInstallTimers = (): void => {
    for (const timer of installTimers) clearTimeout(timer);
    installTimers = [];
  };
  onCleanup(clearInstallTimers);

  /** Bumped whenever an install is abandoned — a conception switch, or a later
   *  install starting. Delivery is now a 350 ms–3.4 s await, so a run can still
   *  be in flight when that happens, and its resolution must not write state
   *  the run that superseded it is relying on. */
  let installGeneration = 0;

  // Re-read both snapshots on mount and whenever the conception switches.
  // `recontext` bumps each owner's context generation, so replies held over
  // the switch can no longer apply, whatever order they resolve in.
  createEffect(() => {
    props.conceptionPath();
    // An install belongs to the conception it was fired for. Carrying its
    // pending state across leaves the new conception's button disabled with
    // nothing running for it, and lets the old timers refresh against the new
    // conception's snapshot. The generation bump is what stops a delivery still
    // in flight from writing back over this.
    installGeneration += 1;
    clearInstallTimers();
    setInstalling(false);
    props.onSkillsChange(null);
    // Its figures and their age are those of the conception that was left.
    setSync(null);
    setSyncUnreadable(false);
    void syncOwner.recontext();
    void skillsOwner.recontext();
  });

  onMount(() => {
    const timer = setInterval(() => {
      void refreshSync();
      void refreshSkills();
    }, POLL_MS);
    onCleanup(() => clearInterval(timer));
  });

  const syncState = (): SyncState => {
    const a = auto();
    const s = sync();
    if (busy() || a?.phase === 'syncing') return 'syncing';
    if (a?.phase === 'error') return 'error';
    // A refused push leaves the commits local and ahead — that is not "to
    // push", it is a divergence the human must reconcile.
    if (a?.blockedEpisode || a?.phase === 'integration-needed') return 'integration-needed';
    if (s && (s.pendingCount > 0 || s.ahead > 0)) return 'pending';
    if (a && !a.enabled) return 'off';
    // The last reading had nothing to sync, and nothing tells that it is still so.
    if (!s || isSyncUnreadable()) return 'unknown';
    return 'synced';
  };

  const syncLabel = (): string => {
    const s = sync();
    switch (syncState()) {
      case 'syncing':
        return 'Syncing…';
      case 'error':
        return 'Sync failed';
      case 'integration-needed':
        return 'Integration needed';
      case 'off':
        return 'Auto-sync off';
      case 'pending': {
        const pending = s?.pendingCount ?? 0;
        if (pending > 0) return `${pending} to sync`;
        return `${s?.ahead ?? 0} to push`;
      }
      case 'synced':
        return 'Synced';
      default:
        return 'Sync';
    }
  };

  const syncTitle = (): string => {
    const s = sync();
    const a = auto();
    const failure =
      syncState() === 'error' && a?.lastError ? `Last sync failed: ${a.lastError} — ` : '';
    if (a?.blockedEpisode || a?.phase === 'integration-needed') {
      const episode = a.blockedEpisode;
      const evidence = episode
        ? `${episode.waitingCommits ?? 'unknown'} waiting commits · first detected ${new Date(episode.since).toLocaleString()} — `
        : '';
      return `${failure}${evidence}Integration needed — settle work and reconcile upstream, then sync again. For generated index conflicts, preserve prose/curated rows and regenerate projects/knowledge indexes. Never discard local commits.`;
    }
    const parts: string[] = [];
    if (s) {
      parts.push(`${s.pendingCount} uncommitted`);
      if (s.hasUpstream) parts.push(`${s.ahead} unpushed`);
    }
    parts.push(a?.enabled ? 'auto-sync on' : 'auto-sync off');
    const unreadable = isSyncUnreadable() ? 'Cannot read the sync state now — ' : '';
    const age = s?.readAt ? syncAge.checked(s.readAt) : '';
    return `${failure}${unreadable}${parts.join(' · ')}${age} — click for recent commits`;
  };

  const skillsState = (): SkillsState => {
    const k = props.skills();
    if (!k) return 'unknown';
    if (!k.installed) return 'install';
    if (k.newer) return 'newer';
    if (k.needsInstall > 0) return 'update';
    return 'synced';
  };

  const skillsLabel = (): string => {
    switch (skillsState()) {
      case 'install':
        return 'Skills: install';
      case 'update':
        return 'Skills: update';
      case 'newer':
        return 'Skills: update condash';
      default:
        return 'Skills';
    }
  };

  const skillsTitle = (): string => {
    const k = props.skills();
    if (!k) return 'Shipped skills';
    if (!k.installed) return 'condash skills not installed here';
    if (k.newer) return describeNewerSkills(k.newer);
    if (k.needsInstall > 0) {
      return `${k.needsInstall} shipped skill file${k.needsInstall === 1 ? '' : 's'} missing or outdated`;
    }
    const edited = k.edited > 0 ? ` (${k.edited} locally edited)` : '';
    return `Shipped skills up to date${edited}`;
  };

  const showInstall = (): boolean =>
    skillsState() === 'install' || (props.skills()?.needsInstall ?? 0) > 0;

  const syncNow = async (): Promise<void> => {
    setBusy(true);
    try {
      setAuto(await window.condash.autoSyncNow());
      await refreshSync();
    } catch (err) {
      props.flashToast(`Sync failed: ${(err as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const installSkills = async (): Promise<void> => {
    // Guards the click-to-delivery window and nothing more. Delivery means
    // spawning a shell and waiting for its tab to reach the renderer — seconds
    // on a cold app, not a tick — and a dead-looking button for that long
    // invites a second click that would open a second tab.
    //
    // It deliberately does NOT try to cover the install's runtime. Nothing in
    // the renderer is told when the command finishes, so every version that
    // tried inferred it from the skills pill, and each inference was wrong in
    // one direction or the other: releasing on a timer freed the button
    // mid-install, and holding until the pill read `synced` locked it for a
    // minute after an install that had already failed. Two concurrent installs
    // remain possible if the user clicks again while one is still running; that
    // was true before this branch and is not something this button can honestly
    // prevent from here.
    if (installing()) return;
    installGeneration += 1;
    const generation = installGeneration;
    clearInstallTimers();
    setInstalling(true);
    let delivered: boolean;
    try {
      delivered = await props.onInstallSkills();
    } catch (err) {
      // The click handler discards this promise, so a rejection would escape
      // unhandled and leave the pill stale until the slow poll caught up.
      props.flashToast(
        `Could not run \`${SKILLS_INSTALL_CMD}\`: ${(err as Error).message}`,
        'error',
      );
      return;
    } finally {
      // Always, and only, the delivery window — an abandoned run still hands
      // the button back, because whatever abandoned it has already reset the
      // state it owns.
      if (generation === installGeneration) setInstalling(false);
    }
    // Abandoned mid-delivery, or nothing ran and the bridge has already said
    // why; either way there is no new state to re-read.
    if (generation !== installGeneration || !delivered) return;
    // The command runs asynchronously in its terminal tab; nudge the indicator
    // a couple of times after it likely finished (the 20 s poll covers the
    // rest). Timed from delivery rather than from the click, which may be
    // seconds earlier — a nudge that lands before the command starts reads the
    // old state and leaves the pill stale.
    installTimers = [
      setTimeout(() => void refreshSkills(), 4_000),
      setTimeout(() => void refreshSkills(), 12_000),
    ];
  };

  // Commits popover.
  let pillRef: HTMLButtonElement | undefined;
  let popRef: HTMLDivElement | undefined;
  const popover = createPositionedPopover({
    popoverRef: () => popRef,
    triggerRefs: () => [pillRef],
    onClose: () => popover.setOpen(false),
  });
  createEffect(() => {
    if (props.conceptionChanging()) popover.setOpen(false);
  });
  const toggleCommits = (): void => {
    if (popover.open()) {
      popover.setOpen(false);
      return;
    }
    popover.setActiveTrigger(pillRef ?? null);
    popover.setOpen(true);
    void refreshSync();
    queueMicrotask(() => popover.reposition());
  };

  const recentCommits = createMemo(() => sync()?.recentCommits ?? []);

  return (
    <>
      <span class="status-group">
        <button
          type="button"
          ref={pillRef}
          class="status-pill"
          classList={{ 'status-pill--open': popover.open() }}
          onClick={toggleCommits}
          title={syncTitle()}
          aria-label={syncTitle()}
          {...syncAge.events}
        >
          <span class={`status-dot status-dot--${syncState()}`} />
          <span class="status-pill-label">{syncLabel()}</span>
        </button>
        <button
          type="button"
          class="status-bar-action"
          onClick={() => void syncNow()}
          disabled={busy()}
          title="Commit & push settled changes now"
        >
          {busy() ? 'Syncing…' : 'Sync now'}
        </button>
      </span>

      <span class="status-group">
        <span
          class="status-pill status-pill--static"
          title={skillsTitle()}
          aria-label={skillsTitle()}
        >
          <span
            class={`status-dot status-dot--skills-${skillsState() === 'newer' ? 'update' : skillsState()}`}
          />
          <span class="status-pill-label">{skillsLabel()}</span>
        </span>
        <Show when={showInstall()}>
          <button
            type="button"
            class="status-bar-action"
            onClick={() => void installSkills()}
            disabled={installing()}
            title={`Run \`${SKILLS_INSTALL_CMD}\``}
          >
            {installing() ? '…' : 'Install'}
          </button>
        </Show>
      </span>

      <Show when={popover.open()}>
        {/* Portalled to the document body so no ancestor can trap its z-index
            below the workspace or clip it. Same pattern as action-dropdown-button / branch-actions. */}
        <Portal>
          <div
            ref={popRef}
            class="status-commits"
            style={{
              top: `${popover.anchor()?.top ?? 0}px`,
              left: `${popover.anchor()?.left ?? 0}px`,
            }}
            role="dialog"
            aria-label="Recent commits"
          >
            <div class="status-commits-head">
              <span>Recent commits</span>
              <Button
                type="button"
                variant="default"
                disabled={busy()}
                onClick={() => void syncNow()}
              >
                {busy() ? 'Syncing…' : 'Sync now'}
              </Button>
            </div>
            <Show
              when={recentCommits().length > 0}
              fallback={<div class="status-commits-empty">No commits yet.</div>}
            >
              <ul class="status-commits-list">
                <For each={recentCommits()}>
                  {(commit) => (
                    <li
                      class="status-commit"
                      classList={{ 'status-commit--unpushed': !commit.pushed }}
                    >
                      <code class="status-commit-sha">{commit.sha}</code>
                      <span class="status-commit-subject" title={commit.subject}>
                        {commit.subject}
                      </span>
                      <span class="status-commit-meta">
                        <Show when={!commit.pushed}>
                          <span class="status-commit-tag">unpushed</span>
                        </Show>
                        {commit.relativeTime}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </Portal>
      </Show>
    </>
  );
}
