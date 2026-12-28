import { batch, onCleanup } from 'solid-js';
import type { LeaveAction } from '@shared/api';
import type { OpenedConception, SkillNode } from '@shared/types';
import type { createTreeStore } from '../tree-store';
import { closeMenus } from '../dropdown-menu';
import { errorMessage } from '../error-message';
import {
  focusedField,
  isFocusOnTerminalStrip,
  isFocusRestorePending,
  placeLostFocus,
} from '../modal-helpers';
import type { UseModals } from './use-modals';
import type { UseToast } from './use-toast';
import type { ReportFailedSave, WindowGuards } from './window-guards';

/** How long what is being written may take before the user is told what is waited for. */
const SLOW_WRITE_MS = 1500;

/** What each way to leave the page is called while it does not happen, and what does it. */
const LEAVING: Record<LeaveAction, { doing: string; leave: () => Promise<void> }> = {
  close: { doing: 'closing', leave: () => window.condash.closeWindow() },
  reload: { doing: 'reloading', leave: () => window.condash.reloadWindow() },
  quit: { doing: 'quitting', leave: () => window.condash.quitApp() },
};

export interface UseConceptionDeps {
  conceptionPath: () => string | null;
  setConceptionPath: (next: string | null) => void;
  withConceptionChange: (change: () => Promise<void>) => Promise<boolean>;
  conceptionChanging: () => boolean;
  leaveWindowsThen: WindowGuards['leaveWindowsThen'];
  closeWindows: () => void;
  closeProjects: () => void;
  /** Leave the step being edited, which saves it, and wait for the notes being created.
   *  @param tell Told what is waited for, as a clause, each time it changes. */
  finishWrites: (tell: (unfinished: string) => void) => Promise<void>;
  /** Whether something would be lost, or is still being created. */
  hasUnfinished: () => boolean;
  isAsking: WindowGuards['isAsking'];
  askToLeaveAnyway: UseModals['askToLeaveAnyway'];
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
  flashToast: UseToast['flashToast'];
  keepToast: UseToast['keepToast'];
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
  /** Quit, once every window with unsaved text has been asked about it. */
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

  const reportFailedOpen = (error: unknown): void =>
    deps.flashToast(`Open failed: ${errorMessage(error)}`, 'error');

  /** The windows and projects close in the update that shows the new conception, not
   *  before: a change that does not happen gives them back with their text.
   *  @param isAnother As main tells it: another folder can come under the same path. */
  const commitConception = (path: string | null, isAnother: boolean): void =>
    batch(() => {
      if (isAnother) {
        deps.closeWindows();
        deps.closeProjects();
      }
      deps.setConceptionPath(path);
    });

  /** A new note must open in the conception it was asked in: there is no way round. */
  const waitToSwitch = async (writes: Promise<void>, unfinished: string): Promise<boolean> => {
    const closeToast = deps.keepToast(`Conception not changed yet: ${unfinished}.`);
    try {
      await writes;
    } finally {
      closeToast();
    }
    return true;
  };

  /** Every change of conception starts here, before main hears of it, and so does leaving the page.
   *  @param waitLonger What to do when the writes take long. Resolves to whether to go on. */
  const leaveThen = async (
    change: (focused: HTMLElement | null) => Promise<unknown>,
    reportFailedSave: ReportFailedSave = (name) =>
      deps.flashToast(`Conception not changed: could not save ${name}.`, 'error'),
    waitLonger = waitToSwitch,
    askWindowsThen = deps.leaveWindowsThen,
  ): Promise<void> => {
    // They are drawn outside the workspace, which is inert during the change.
    closeMenus();
    // A step that is saved drops the focus.
    const focused = focusedField() ?? (document.activeElement as HTMLElement | null);
    let unfinished = '';
    const writes = deps.finishWrites((what) => (unfinished = what));
    const isSlow = await Promise.race([
      writes.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(resolve, SLOW_WRITE_MS, true)),
    ]);
    if (isSlow && !(await waitLonger(writes, unfinished))) return;
    askWindowsThen(() => {
      // One may have been opened while the step was saved.
      closeMenus();
      void change(focused);
    }, reportFailedSave);
  };

  /** @param focused What had the focus before the change, and has it again after. */
  const changeConception = async (
    select: () => Promise<OpenedConception | null>,
    focused: HTMLElement | null,
  ): Promise<OpenedConception | null> => {
    let picked: OpenedConception | null = null;
    try {
      await deps.withConceptionChange(async () => {
        const prior = deps.conceptionPath();
        deps.departProjects();
        try {
          picked = await select();
        } catch (error) {
          // Main may already have committed its trust root before a later
          // setup step failed. Reconcile before releasing transition ownership.
          const current = await window.condash.getConceptionPath().catch(() => null);
          commitConception(current, current !== prior);
          await deps.reloadProjects();
          throw error;
        }
        if (!picked) {
          await deps.reloadProjects();
          return;
        }
        commitConception(picked.path, picked.isAnother);
        // The stores read again by themselves only when the path changes.
        if (picked.path === prior) void reloadAll();
      });
      return picked;
    } catch (error) {
      reportFailedOpen(error);
      return null;
    } finally {
      const isLost = (): boolean =>
        document.activeElement === document.body && !isFocusRestorePending();
      // `Tab` pressed meanwhile stops there: nothing else on the page takes the focus.
      if (focused && focused !== document.body && (isLost() || isFocusOnTerminalStrip())) {
        focused.focus({ preventScroll: true });
        if (isLost()) placeLostFocus();
      }
    }
  };

  const openRecent = async (path: string): Promise<void> => {
    try {
      const isOpen = await window.condash.isConceptionOpen(path);
      if (deps.conceptionChanging()) return;
      // Only read again, without a call that could change it: nothing was asked.
      if (isOpen && deps.conceptionPath() !== null) return await reloadAll();
    } catch (error) {
      reportFailedOpen(error);
      return;
    }
    await leaveThen((focused) =>
      changeConception(() => window.condash.openConception(path), focused),
    );
  };

  const pickConception = async (focused: HTMLElement | null): Promise<void> => {
    const opened = await changeConception(() => window.condash.pickConceptionPath(), focused);
    if (!opened) return;
    const picked = opened.path;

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

  let isLeavingPage = false;
  /** The user has answered for everything: the page does not refuse the next request. */
  let hasAgreedToLeave = false;

  /** The first request holds until its questions are answered: another does not replace it. */
  const leavePageThen = async (action: LeaveAction): Promise<void> => {
    if (isLeavingPage) return;
    isLeavingPage = true;
    const { doing, leave } = LEAVING[action];
    try {
      await leaveThen(
        async () => {
          hasAgreedToLeave = true;
          await leave();
        },
        (name) => deps.flashToast(`Not ${doing}: could not save ${name}.`, 'error'),
        (writes, unfinished) => deps.askToLeaveAnyway(action, writes, unfinished),
        (leaveNow, reportFailedSave) => {
          // A switch that waited for the same note goes first. Its windows have been asked.
          if (deps.conceptionChanging()) leaveNow();
          else if (deps.isAsking()) {
            deps.flashToast(`Not ${doing}: answer the question on screen first.`, 'error');
          } else deps.leaveWindowsThen(leaveNow, reportFailedSave);
        },
      );
    } finally {
      isLeavingPage = false;
    }
  };

  const handleConfirmQuit = (): void => void leavePageThen('quit');

  // During a change of conception the windows are hidden, and have been asked.
  const refuseToLeave = (event: BeforeUnloadEvent): void => {
    const mayLeave = hasAgreedToLeave || deps.conceptionChanging();
    hasAgreedToLeave = false;
    if (!mayLeave && deps.hasUnfinished()) event.preventDefault();
  };
  window.addEventListener('beforeunload', refuseToLeave);
  onCleanup(() => window.removeEventListener('beforeunload', refuseToLeave));
  onCleanup(
    window.condash.onLeaveRefused((refused) => {
      if (!deps.isAsking()) void leavePageThen(refused);
    }),
  );
  // In development, Vite reloads the page by itself after an edit.
  import.meta.hot?.on('vite:beforeFullReload', () => void (hasAgreedToLeave = true));

  return { reloadAll, handleRefresh, handlePick, openRecent, runInit, handleConfirmQuit };
}
