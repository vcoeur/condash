import { createSignal } from 'solid-js';
import type { KnownNextActor, NextChangeResult, NextFields, Project } from '@shared/types';
import { errorMessage } from '../error-message';
import type { ProjectsStore } from '../projects-store';
import { applyNext, hasNextDetails, nextFieldsOf } from '../panes/projects-parts/data';
import type { UseToast } from './use-toast';

/** The window that changes who or what moves a project next. */
export interface NextWindow {
  project: Project;
  /** What the user had on screen: the README must still say it. */
  seen: NextFields;
  /** The state chosen at first. */
  choice: string | null;
  /** What the README says instead, when a change made at once found it. */
  changedTo: NextFields | null;
}

export interface NextChange {
  nextWindow: () => NextWindow | null;
  closeNextWindow: () => void;
  /** Open the window on the present values. */
  editNext: (project: Project) => void;
  /** Apply a state at once, or open the window when it needs or would lose a detail. */
  chooseNext: (project: Project, choice: KnownNextActor | null) => Promise<void>;
  saveNext: (path: string, fields: NextFields, seen: NextFields) => Promise<NextChangeResult>;
}

export function useNextChange(deps: {
  mutate: ProjectsStore['mutate'];
  conceptionPath: () => string | null;
  flashToast: UseToast['flashToast'];
  /** Open the window once the one on screen may go. */
  leaveNextWindowThen: (open: () => void) => void;
}): NextChange {
  const [nextWindow, setNextWindow] = createSignal<NextWindow | null>(null);
  const openWindow = (request: NextWindow): void =>
    deps.leaveNextWindowThen(() => setNextWindow(request));
  const show = (path: string, fields: NextFields): void =>
    deps.mutate((items) => applyNext(items ?? [], path, fields));

  const saveNext: NextChange['saveNext'] = async (path, fields, seen) => {
    try {
      const result = await window.condash.setNext(path, fields, seen);
      // Ahead of the watcher, which reads the file again a moment later.
      if (result.outcome === 'saved') show(path, result.fields);
      return result;
    } catch (error) {
      return { outcome: 'refused', message: errorMessage(error) };
    }
  };

  const chooseNext: NextChange['chooseNext'] = async (project, choice) => {
    const seen = nextFieldsOf(project);
    const { path } = project;
    const conception = deps.conceptionPath();
    if (choice === 'user' || choice === 'blocked' || hasNextDetails(seen)) {
      openWindow({ project, seen, choice, changedTo: null });
      return;
    }
    if (choice === seen.next) return;
    const fields: NextFields = { next: choice, nextReason: null, nextBlockedBy: [] };
    show(path, fields);
    const result = await saveNext(path, fields, seen);
    if (deps.conceptionPath() !== conception) return;
    if (result.outcome === 'refused') {
      show(path, seen);
      deps.flashToast(`Change failed: ${result.message}`, 'error');
    } else if (result.outcome === 'changed') {
      show(path, result.current);
      openWindow({ project, seen, choice, changedTo: result.current });
    }
  };

  return {
    nextWindow,
    closeNextWindow: () => setNextWindow(null),
    editNext: (project) => {
      const seen = nextFieldsOf(project);
      openWindow({ project, seen, choice: seen.next, changedTo: null });
    },
    chooseNext,
    saveNext,
  };
}
