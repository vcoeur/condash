import { createMemo, createSignal, For, type JSX, Show } from 'solid-js';
import { Caret } from '../icons';
import './code-pane.css';
import './app-pill.css';
import type {
  OpenWithSlotKey,
  OpenWithSlots,
  RepoEntry,
  TermSession,
  TerminalXtermPrefs,
  Worktree,
} from '@shared/types';
import { appColorClass } from '@shared/app-color';
import { CodeRunRows } from '../code-runs';
import { BranchFilter } from './code-parts/branch-filter';
import {
  type CodeProject,
  collectFilterableBranches,
  groupRepos,
  orderedRepos,
  splitForProject,
} from './code-parts/data';
import { RepoRow } from './code-parts/repo-row';
import { usePaneScrollMemory } from './pane-scroll-memory';

/** Repository cards and active runs occupy separate full-height tabs. */
export function CodeView(props: {
  selectedTab: 'code' | 'runs';
  onSelectTab: (tab: 'code' | 'runs') => void;
  repos: readonly RepoEntry[];
  /** The last project seen: its repositories come first, in a group of their own. */
  lastProject: CodeProject | null;
  slots: OpenWithSlots;
  liveRepos: ReadonlySet<string>;
  liveSessionCwds: ReadonlyMap<string, string>;
  codeRunSessions: readonly TermSession[];
  xtermPrefs: TerminalXtermPrefs | undefined;
  /** Branches pinned by the top-of-pane filter — non-primary rows render
   *  only when their branch is in this set. The primary worktree row is
   *  always rendered regardless. */
  selectedBranches: ReadonlySet<string>;
  /** Branches referenced by an active conception project (`status ∈
   *  {now, review}`). The filter dropdown badges these so the most
   *  meaningful picks stand out from ad-hoc local branches. */
  activeProjectBranches: ReadonlySet<string>;
  /** "All (sticky)" mode: every branch is shown regardless of
   *  `selectedBranches`; new branches auto-track in. Issue #169. */
  stickyAllBranches: boolean;
  /** Toggle a single branch in the pinned set and persist. */
  onToggleBranch: (branch: string) => void;
  /** Switch the branch filter into All-sticky mode. */
  onSetAllSticky: () => void;
  /** Switch the branch filter into "only main" mode. */
  onSetNoneBranches: () => void;
  onOpen: (path: string) => void;
  onPull: (path: string) => void;
  /** Pull every configured repository. Shown as a pane-header action. */
  onPullAll?: () => void;
  onLaunch: (slot: OpenWithSlotKey, path: string) => void;
  onForceStop: (repo: RepoEntry) => void;
  onStop: (repo: RepoEntry) => void;
  onRun: (repo: RepoEntry, worktree?: Worktree) => void;
  onOpenInTerm: (repo: RepoEntry, worktree: Worktree) => void;
  onCloseSession: (id: string) => void;
}) {
  // Pane scroll memory binds to the inner scroller so position survives
  // pane switches; the outer .repos-pane is no longer the scrolling box.
  const scrollRef = usePaneScrollMemory('code');
  const ordered = createMemo<readonly RepoEntry[]>(() => orderedRepos(props.repos));
  const split = createMemo(() => splitForProject(ordered(), props.lastProject?.apps ?? []));
  const grouped = createMemo(() => groupRepos(split().others));
  // In-memory only — section collapse state is intentionally not persisted
  // (per the 2026-05-13 design call: keep the renderer simple, re-expand on
  // every reload).
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());
  const toggleSection = (key: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  // The filter dropdown lists every non-primary branch known across the
  // currently-visible cards. Recomputed when the repo list changes;
  // detached / no-branch worktrees are skipped (no name to pin).
  const filterable = createMemo<readonly string[]>(() => collectFilterableBranches(ordered()));
  // Sort active runs to mirror the on-screen repo card order — sessions for
  // the topmost card come first, regardless of when they were spawned.
  // Memoised so a parent re-render doesn't re-allocate the array on every
  // pass and force every <CodeRunRow> to remount.
  const dockSessions = createMemo<readonly TermSession[]>(() => {
    const { mine, others } = split();
    const order = new Map([...mine, ...others].map((r, i) => [r.name, i]));
    return props.codeRunSessions.slice().sort((a, b) => {
      const ai = a.repo ? (order.get(a.repo) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      const bi = b.repo ? (order.get(b.repo) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      return ai - bi;
    });
  });
  // A card outlives a change of project, so it reads the branch each time.
  const projectBranch = (): string | null => props.lastProject?.branch ?? null;
  const renderCard = (repo: RepoEntry, ofProject: boolean): JSX.Element => {
    const liveBranch = (): string | null => {
      const cwd = props.liveSessionCwds.get(repo.name);
      if (!cwd) return null;
      const wt = (repo.worktrees ?? []).find((w) => w.path === cwd);
      if (wt) return wt.branch ?? '(no branch)';
      if (cwd === repo.path) {
        const primary = (repo.worktrees ?? []).find((w) => w.primary);
        return primary?.branch ?? null;
      }
      return null;
    };
    return (
      <RepoRow
        repo={repo}
        slots={props.slots}
        live={props.liveRepos.has(repo.name)}
        liveBranch={liveBranch()}
        selectedBranches={props.selectedBranches}
        stickyAllBranches={props.stickyAllBranches}
        projectBranch={ofProject ? projectBranch() : null}
        onOpen={props.onOpen}
        onPull={props.onPull}
        onLaunch={props.onLaunch}
        onForceStop={props.onForceStop}
        onStop={props.onStop}
        onRun={props.onRun}
        onOpenInTerm={props.onOpenInTerm}
      />
    );
  };
  return (
    <div class="repos-pane">
      <header class="pane-header">
        <div
          class="seg seg--sm"
          role="tablist"
          aria-label="Code view"
          onKeyDown={(event) => {
            let next: 'code' | 'runs';
            if (event.key === 'Home') next = 'code';
            else if (event.key === 'End') next = 'runs';
            else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
              next = props.selectedTab === 'code' ? 'runs' : 'code';
            else return;
            event.preventDefault();
            props.onSelectTab(next);
            document.getElementById(`code-tab-${next}`)?.focus();
          }}
        >
          <button
            type="button"
            id="code-tab-code"
            role="tab"
            class="seg-item"
            classList={{ 'seg-item--active': props.selectedTab === 'code' }}
            aria-selected={props.selectedTab === 'code'}
            aria-controls="code-panel-code"
            tabIndex={props.selectedTab === 'code' ? 0 : -1}
            onClick={() => props.onSelectTab('code')}
          >
            Code
          </button>
          <button
            type="button"
            id="code-tab-runs"
            role="tab"
            class="seg-item"
            classList={{ 'seg-item--active': props.selectedTab === 'runs' }}
            aria-selected={props.selectedTab === 'runs'}
            aria-controls="code-panel-runs"
            tabIndex={props.selectedTab === 'runs' ? 0 : -1}
            onClick={() => props.onSelectTab('runs')}
          >
            Active runs {props.codeRunSessions.length}
          </button>
        </div>
      </header>
      <div
        id="code-panel-code"
        class="code-tab-panel"
        role="tabpanel"
        aria-labelledby="code-tab-code"
        tabIndex={0}
        hidden={props.selectedTab !== 'code'}
      >
        <div class="code-panel-toolbar">
          <div class="pane-header-actions">
            <BranchFilter
              available={filterable()}
              selected={props.selectedBranches}
              stickyAll={props.stickyAllBranches}
              activeProjectBranches={props.activeProjectBranches}
              onToggle={props.onToggleBranch}
              onSetAllSticky={props.onSetAllSticky}
              onSetNone={props.onSetNoneBranches}
            />
            <Show when={props.onPullAll}>
              <button
                type="button"
                class="pane-header-action"
                onClick={() => props.onPullAll?.()}
                title="Pull all repositories"
              >
                Pull all
              </button>
            </Show>
          </div>
        </div>
        <div class="repos-pane-scroll" ref={scrollRef}>
          <Show when={split().mine.length > 0}>
            <h3 class="repos-group-title">For this project</h3>
            <div class="repos-grid card-grid for-project">
              <For each={split().mine}>{(repo) => renderCard(repo, true)}</For>
            </div>
            <Show when={split().others.length > 0}>
              <h3 class="repos-group-title">Other repositories</h3>
            </Show>
          </Show>
          <For each={grouped()}>
            {(group) => {
              const isCollapsed = (): boolean => collapsed().has(group.key);
              return (
                <Show
                  when={group.section !== null}
                  fallback={
                    <div class="repos-grid card-grid">
                      <For each={group.repos}>{(repo) => renderCard(repo, false)}</For>
                    </div>
                  }
                >
                  <div class="repos-section">
                    <button
                      type="button"
                      class={`repos-section-header ${appColorClass(group.section ?? '')}`}
                      aria-expanded={!isCollapsed()}
                      onClick={() => toggleSection(group.key)}
                    >
                      <Caret expanded={!isCollapsed()} />
                      <span class="repos-section-title">{group.section}</span>
                      <span class="repos-section-count">{group.repos.length}</span>
                    </button>
                    <Show when={!isCollapsed()}>
                      <div class="repos-grid card-grid">
                        <For each={group.repos}>{(repo) => renderCard(repo, false)}</For>
                      </div>
                    </Show>
                  </div>
                </Show>
              );
            }}
          </For>
        </div>
      </div>
      <div
        id="code-panel-runs"
        class="code-tab-panel code-runs-panel"
        role="tabpanel"
        aria-labelledby="code-tab-runs"
        tabIndex={0}
        hidden={props.selectedTab !== 'runs'}
      >
        <Show when={dockSessions().length === 0}>
          <div class="empty">No active runs. Start a run from a repository card in Code.</div>
        </Show>
        <CodeRunRows
          visible={props.selectedTab === 'runs'}
          sessions={dockSessions()}
          repos={props.repos}
          xtermPrefs={props.xtermPrefs}
          onClose={props.onCloseSession}
        />
      </div>
    </div>
  );
}
