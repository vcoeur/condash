import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it } from 'vitest';
import type { Project } from '@shared/types';
import { createStepEditing } from '../project-preview-parts/step-editing';
import {
  closeTab,
  NO_PROJECT_TABS,
  openTab,
  pruneTabs,
  showPane,
  type ProjectTabsState,
  useProjectTabs,
} from './use-project-tabs';

const opened = (...paths: string[]): ProjectTabsState => paths.reduce(openTab, NO_PROJECT_TABS);

describe('openTab', () => {
  it('adds a tab at the end and shows it', () => {
    expect(opened('a', 'b')).toEqual({ open: ['a', 'b'], shown: 'b', seen: ['a', 'b'] });
  });

  it('shows an open project without moving its tab', () => {
    expect(openTab(opened('a', 'b', 'c'), 'a')).toEqual({
      open: ['a', 'b', 'c'],
      shown: 'a',
      seen: ['b', 'c', 'a'],
    });
  });

  it('replaces the project seen longest ago when a fifth opens', () => {
    const state = openTab(opened('a', 'b', 'c', 'd'), 'a');
    expect(openTab(state, 'e')).toEqual({
      open: ['a', 'c', 'd', 'e'],
      shown: 'e',
      seen: ['c', 'd', 'a', 'e'],
    });
  });
});

describe('closeTab', () => {
  it('goes to the project seen before the closed one', () => {
    const state = openTab(opened('a', 'b', 'c'), 'a');
    expect(closeTab(state, 'a')).toEqual({ open: ['b', 'c'], shown: 'c', seen: ['b', 'c'] });
  });

  it('goes to the pane when the last tab closes', () => {
    expect(closeTab(opened('a'), 'a')).toEqual(NO_PROJECT_TABS);
  });

  it('leaves the screen alone when another tab closes', () => {
    expect(closeTab(opened('a', 'b'), 'a').shown).toBe('b');
    expect(closeTab(showPane(opened('a', 'b')), 'b').shown).toBeNull();
  });

  it('ignores a project without a tab', () => {
    const state = opened('a');
    expect(closeTab(state, 'b')).toBe(state);
  });
});

describe('showPane', () => {
  it('keeps the tabs and what was seen last', () => {
    expect(showPane(opened('a', 'b'))).toEqual({
      open: ['a', 'b'],
      shown: null,
      seen: ['a', 'b'],
    });
  });
});

describe('pruneTabs', () => {
  it('closes the tab of a project that left the list', () => {
    const pruned = pruneTabs(opened('a', 'b'), new Set(['a', 'b']), new Set(['a']));
    expect(pruned).toEqual({ open: ['a'], shown: 'a', seen: ['a'] });
  });

  it('keeps a new project the list has not held yet', () => {
    const state = opened('a', 'new');
    expect(pruneTabs(state, new Set(['a']), new Set(['a']))).toBe(state);
  });
});

describe('stepEdits', () => {
  /** Solid effects are scheduled, not synchronous: let them run. */
  const flushEffects = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
  const projectsAt = (...paths: string[]) => paths.map((path) => ({ path }) as Project);

  async function openWithFields(...paths: string[]) {
    const [projects, setProjects] = createSignal(projectsAt(...paths));
    const [conceptionPath, setConceptionPath] = createSignal<string | null>('/one');
    const { tabs, dispose } = createRoot((dispose) => ({
      tabs: useProjectTabs({ projects, conceptionPath }),
      dispose,
    }));
    await flushEffects();
    for (const path of paths) {
      tabs.openTab(path);
      tabs.stepEdits.set(path, createStepEditing());
    }
    return { tabs, setProjects, setConceptionPath, dispose };
  }

  it('go with a project that left the list, with or without a tab', async () => {
    const { tabs, setProjects, dispose } = await openWithFields('a', 'b', 'c', 'd', 'e');
    expect(tabs.open()).toEqual(['b', 'c', 'd', 'e']);
    // The fifth project took the tab of the first, which keeps its fields.
    expect([...tabs.stepEdits.keys()]).toEqual(['a', 'b', 'c', 'd', 'e']);
    setProjects(projectsAt('c', 'd', 'e', 'renamed'));
    await flushEffects();
    expect([...tabs.stepEdits.keys()]).toEqual(['c', 'd', 'e']);
    dispose();
  });

  it('stay with a new project the list has not held yet', async () => {
    const { tabs, setProjects, dispose } = await openWithFields('a');
    tabs.stepEdits.set('new', createStepEditing());
    setProjects(projectsAt('a', 'b'));
    await flushEffects();
    expect([...tabs.stepEdits.keys()]).toEqual(['a', 'new']);
    dispose();
  });

  it('go with a conception change', async () => {
    const { tabs, setConceptionPath, dispose } = await openWithFields('a', 'b');
    setConceptionPath('/two');
    await flushEffects();
    expect(tabs.stepEdits.size).toBe(0);
    dispose();
  });
});
