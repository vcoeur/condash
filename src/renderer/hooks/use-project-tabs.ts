import { createEffect, createMemo, createSignal } from 'solid-js';
import type { Project } from '@shared/types';
import type { StepEditing } from '../project-preview-parts/step-editing';

/** Open projects at once; one more replaces the one seen longest ago. */
export const MAX_PROJECT_TABS = 4;

/** The open project tabs. A project is identified by its README path. */
export interface ProjectTabsState {
  /** In the order their tabs show, which never changes while they are open. */
  open: readonly string[];
  /** The project on screen, or null while the pane is. */
  shown: string | null;
  /** The open projects again, the most recently seen last. */
  seen: readonly string[];
}

export const NO_PROJECT_TABS: ProjectTabsState = { open: [], shown: null, seen: [] };

/**
 * Show a project, in a new tab at the end when it has none.
 *
 * @param state Current tabs.
 * @param path README path of the project.
 * @returns The tabs with the project on screen, at most {@link MAX_PROJECT_TABS}.
 */
export function openTab(state: ProjectTabsState, path: string): ProjectTabsState {
  const seen = [...state.seen.filter((other) => other !== path), path];
  if (state.open.includes(path)) return { ...state, shown: path, seen };
  const open = [...state.open, path];
  if (open.length <= MAX_PROJECT_TABS) return { open, shown: path, seen };
  const [oldest, ...recent] = seen;
  return { open: open.filter((other) => other !== oldest), shown: path, seen: recent };
}

/**
 * Close a tab. When its project is on screen, the one seen before it takes its
 * place, or the pane when it was the last.
 */
export function closeTab(state: ProjectTabsState, path: string): ProjectTabsState {
  if (!state.open.includes(path)) return state;
  const seen = state.seen.filter((other) => other !== path);
  return {
    open: state.open.filter((other) => other !== path),
    shown: state.shown === path ? (seen.at(-1) ?? null) : state.shown,
    seen,
  };
}

/** Show the pane; the tabs stay open. */
export function showPane(state: ProjectTabsState): ProjectTabsState {
  return state.shown === null ? state : { ...state, shown: null };
}

/**
 * Close the tabs of projects that left the list.
 *
 * @param state Current tabs.
 * @param listed Every path the list has held: a project just created is not in
 *   it yet, and keeps its tab.
 * @param present The paths the list holds now.
 */
export function pruneTabs(
  state: ProjectTabsState,
  listed: ReadonlySet<string>,
  present: ReadonlySet<string>,
): ProjectTabsState {
  return state.open
    .filter((path) => listed.has(path) && !present.has(path))
    .reduce(closeTab, state);
}

export interface UseProjectTabsDeps {
  projects: () => readonly Project[];
}

export interface UseProjectTabs {
  open: () => readonly string[];
  shown: () => string | null;
  /** The project a click on the back button left, or the one on screen. */
  lastSeen: () => string | null;
  /** The open projects, the most recently seen last. A new list each time one
   *  is opened, even the one already on screen. */
  seen: () => readonly string[];
  /** The step fields of the projects, by README path. Kept here so that a text
   *  being typed is back with its project after a fifth one took its tab. They go
   *  when the tab is closed, the project leaves the list or the conception changes. */
  stepEdits: Map<string, StepEditing>;
  hasUnsavedStep: () => boolean;
  /** Leave the step field that has the focus, which saves its text, and wait for
   *  every save under way. */
  saveOpenStep: () => Promise<void>;
  /** The field that `saveOpenStep` last left, while it is still there. */
  leftStepField: () => HTMLElement | undefined;
  openTab: (path: string) => void;
  closeTab: (path: string) => void;
  /** Close every tab and drop every step field: the conception changed. */
  closeAll: () => void;
  showPane: () => void;
}

/** The project tabs of the right side. In memory only: a restart opens on the
 *  pane, and a conception change closes them all. */
export function useProjectTabs(deps: UseProjectTabsDeps): UseProjectTabs {
  const [tabs, setTabs] = createSignal(NO_PROJECT_TABS);
  const listed = new Set<string>();
  const stepEdits = new Map<string, StepEditing>();
  let leftField: HTMLElement | null = null;

  createEffect(() => {
    const present = new Set(deps.projects().map((project) => project.path));
    for (const path of present) listed.add(path);
    for (const path of stepEdits.keys()) {
      if (listed.has(path) && !present.has(path)) stepEdits.delete(path);
    }
    setTabs((state) => pruneTabs(state, listed, present));
  });

  return {
    // Memos: a tab switch must not re-run what depends on the open list only.
    open: createMemo(() => tabs().open),
    shown: createMemo(() => tabs().shown),
    lastSeen: createMemo(() => tabs().seen.at(-1) ?? null),
    seen: createMemo(() => tabs().seen),
    stepEdits,
    hasUnsavedStep: () => [...stepEdits.values()].some((editing) => editing.hasUnsavedText()),
    saveOpenStep: async () => {
      const focused = document.activeElement as HTMLElement | null;
      leftField = focused?.matches('.preview-steps .step-edit-input') ? focused : null;
      leftField?.blur();
      await Promise.all([...stepEdits.values()].map((editing) => editing.saved()));
    },
    leftStepField: () => (leftField?.isConnected ? leftField : undefined),
    openTab: (path) => setTabs((state) => openTab(state, path)),
    closeTab: (path) => {
      stepEdits.delete(path);
      setTabs((state) => closeTab(state, path));
    },
    closeAll: () => {
      stepEdits.clear();
      setTabs(NO_PROJECT_TABS);
    },
    showPane: () => setTabs(showPane),
  };
}
