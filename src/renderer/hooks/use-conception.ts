import { batch } from 'solid-js';
import type { SkillNode } from '@shared/types';
import type { createTreeStore } from '../tree-store';
import { focusedField, isFocusRestorePending } from '../modal-helpers';

export interface UseConceptionDeps {
  conceptionPath: () => string | null;
  setConceptionPath: (next: string | null) => void;
  withConceptionChange: (change: () => Promise<void>) => Promise<boolean>;
  /** Ask about the unsaved text of the windows, then run `leave`, or never. */
  leaveWindowsThen: (leave: () => void) => void;
  closeWindows: () => void;
  /** Leave the step being edited, which saves it. */
  saveOpenStep: () => Promise<void>;
  departProjects: () => void;
  knowledgeStore: { reload: () => Promise<void> };
  resourcesStore: { reload: () => Promise<void> };
  skillsStore: ReturnType<typeof createTreeStore<SkillNode>>;
  reloadProjects: () => Promise<void>;
  reloadConfig: () => Promise<void>;
  reloadRepos: () => Promise<void>;
  /** Refetch the Agents pane's createResource. Fire-and-forget. */
  reloadAgents: () => void;
  /** Bump the Logs pane's external refresh trigger (the pane owns its own
   *  createResource, so refresh is push-via-signal rather than a reload fn). */
  reloadLogs: () => void;
  setInitConfirmState: (next: { path: string; missing: string[] } | null) => void;
  flashToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
  /** Called after a successful template init (welcome one-shot marker). */
  onInitSuccess: () => void;
}

export interface UseConception {
  /** Full fan-out reload. Used by View → Refresh and as the success tail
   *  of initConception. Covers every working surface: projects, code,
   *  knowledge, resources, skills, agents, and logs. Deliverables
   *  are derived from the projects list, so reloadProjects refreshes them
   *  too. Each store applies `reconcile` on swap-in so card / row DOM
   *  identity survives — the visible effect is content updating in place,
   *  not the pane blanking and rebuilding. */
  reloadAll: () => Promise<void>;
  /** F5 / View → Refresh: drop the per-worktree git-status cache so
   *  dirty/upstream recompute on the next listRepos, then fan out a full
   *  reload across every store. Repos are explicit because the
   *  reposStore's createEffect only fires on conception-path change. */
  handleRefresh: () => void;
  handlePick: () => Promise<void>;
  openRecent: (path: string) => Promise<void>;
  runInit: (path: string) => Promise<void>;
  /** The quit confirmation (a ConfirmModal) already surfaces the noteDirty
   *  warning inline, so by the time the user clicks Quit they've accepted
   *  both stakes. No second confirm. */
  handleConfirmQuit: () => void;
}

export function useConception(deps: UseConceptionDeps): UseConception {
  const reloadAll = async (): Promise<void> => {
    // Panes that own their own createResource (agents) or a push-refresh
    // signal (logs) are kicked off synchronously — they don't return a promise
    // to await alongside the store reloads.
    deps.reloadAgents();
    deps.reloadLogs();
    await Promise.all([
      deps.reloadProjects(),
      deps.knowledgeStore.reload(),
      deps.resourcesStore.reload(),
      deps.skillsStore.reload(),
      deps.reloadConfig(),
      deps.reloadRepos(),
    ]);
  };

  const handleRefresh = (): void => {
    void window.condash.invalidateGitStatus();
    void reloadAll();
  };

  const runInit = async (path: string): Promise<void> => {
    try {
      const { created } = await window.condash.initConception(path);
      deps.flashToast(
        `Initialised conception template — ${created.length} files created.`,
        'success',
      );
      // The seeded tree has knowledge/, so the welcome screen would never
      // fire on its own — mark it to show once (D7).
      deps.onInitSuccess();
      void reloadAll();
    } catch (err) {
      deps.flashToast(`Init failed: ${(err as Error).message}`, 'error');
    }
  };

  /** The windows close in the update that shows the new conception, not before: a
   *  change that does not happen gives them back with their text. */
  const commitConception = (path: string | null): void =>
    batch(() => {
      if (path !== deps.conceptionPath()) deps.closeWindows();
      deps.setConceptionPath(path);
    });

  /** Every change of conception starts here, before main hears of it. */
  const leaveThen = async (change: () => Promise<unknown>): Promise<void> => {
    await deps.saveOpenStep();
    deps.leaveWindowsThen(() => void change());
  };

  const changeConception = async (select: () => Promise<string | null>): Promise<string | null> => {
    let picked: string | null = null;
    // Hiding a window drops its focus, and no question may have kept it.
    const focused = focusedField() ?? (document.activeElement as HTMLElement | null);
    try {
      await deps.withConceptionChange(async () => {
        deps.departProjects();
        try {
          picked = await select();
        } catch (error) {
          // Main may already have committed its trust root before a later
          // setup step failed. Reconcile before releasing transition ownership.
          commitConception(await window.condash.getConceptionPath().catch(() => null));
          await deps.reloadProjects();
          throw error;
        }
        if (!picked) {
          await deps.reloadProjects();
          return;
        }
        const prior = deps.conceptionPath();
        commitConception(picked);
        if (prior === picked) void reloadAll();
      });
      return picked;
    } catch (error) {
      deps.flashToast(`Open failed: ${(error as Error).message}`, 'error');
      return null;
    } finally {
      const isLost = document.activeElement === document.body && !isFocusRestorePending();
      if (isLost && focused?.isConnected) focused.focus({ preventScroll: true });
    }
  };

  const openRecent = async (path: string): Promise<void> => {
    const open = () => changeConception(() => window.condash.openConception(path));
    // The one already open is only read again.
    if (path === deps.conceptionPath()) await open();
    else await leaveThen(open);
  };

  const pickConception = async (): Promise<void> => {
    const picked = await changeConception(() => window.condash.pickConceptionPath());
    if (!picked) return;

    // Surface the bundled-template init when the picked folder lacks the
    // conception markers (projects/ + a condash config file). Init never overwrites
    // — existing files stay put. The ConfirmModal replaces window.confirm
    // so the dialog stays inside the renderer (no native chrome flash,
    // keyboard handling matches the rest of the app).
    try {
      const state = await window.condash.detectConceptionState(picked);
      if (deps.conceptionPath() !== picked) return;
      if (state.pathExists && !state.looksInitialised) {
        const missing: string[] = [];
        if (!state.hasProjects) missing.push('projects/');
        if (!state.hasConfiguration) missing.push('a condash config file');
        deps.setInitConfirmState({ path: picked, missing });
      }
    } catch (err) {
      deps.flashToast(`Init check failed: ${(err as Error).message}`, 'error');
    }
  };

  const handlePick = (): Promise<void> => leaveThen(pickConception);

  const handleConfirmQuit = (): void => {
    void window.condash.quitApp();
  };

  return { reloadAll, handleRefresh, handlePick, openRecent, runInit, handleConfirmQuit };
}
