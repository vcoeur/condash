import { describe, expect, it } from 'vitest';
import { placeAfterMove, tabForKey } from './tab-strip';
import type { Column } from './types';

const tabsOf = (column: Column, ...ids: string[]) => ids.map((id) => ({ id, column }));

describe('placeAfterMove', () => {
  const tabs = [...tabsOf('left', 'a', 'b', 'c'), ...tabsOf('right', 'z')];

  it('moves a tab by one place in its column', () => {
    expect(placeAfterMove(tabs, 'b', 'left')).toEqual({ column: 'left', beforeId: 'a' });
    expect(placeAfterMove(tabs, 'a', 'right')).toEqual({ column: 'left', beforeId: 'c' });
    expect(placeAfterMove(tabs, 'b', 'right')).toEqual({ column: 'left', beforeId: undefined });
  });

  it('has no place past the ends of the column', () => {
    expect(placeAfterMove(tabs, 'a', 'left')).toBeNull();
    expect(placeAfterMove(tabs, 'c', 'right')).toBeNull();
    expect(placeAfterMove(tabs, 'gone', 'left')).toBeNull();
  });

  it('moves a tab to the other column, but never the only one of the left', () => {
    expect(placeAfterMove(tabs, 'b', 'column')).toEqual({ column: 'right' });
    expect(placeAfterMove(tabs, 'z', 'column')).toEqual({ column: 'left' });
    expect(placeAfterMove(tabsOf('left', 'a'), 'a', 'column')).toBeNull();
  });
});

describe('tabForKey', () => {
  const ids = ['a', 'b', 'c'];

  it('goes round with the arrows, and to the ends', () => {
    expect(tabForKey(ids, 'a', 'ArrowRight')).toBe('b');
    expect(tabForKey(ids, 'c', 'ArrowRight')).toBe('a');
    expect(tabForKey(ids, 'a', 'ArrowLeft')).toBe('c');
    expect(tabForKey(ids, 'b', 'Home')).toBe('a');
    expect(tabForKey(ids, 'b', 'End')).toBe('c');
    expect(tabForKey(ids, 'b', 'ArrowUp')).toBeUndefined();
  });
});
