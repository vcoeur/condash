import { describe, expect, it } from 'vitest';
import {
  closeTab,
  NO_PROJECT_TABS,
  openTab,
  pruneTabs,
  showPane,
  type ProjectTabsState,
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
