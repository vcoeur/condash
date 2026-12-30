import type { Column, Tab } from './types';

/** Where a tab goes: before another one, else at the end of its column. */
export interface TabPlace {
  column: Column;
  beforeId?: string;
}

/** The moves that the menu of a tab offers. */
export type TabMove = 'left' | 'right' | 'column';

export const otherColumn = (column: Column): Column => (column === 'left' ? 'right' : 'left');

/**
 * Where a move puts a tab.
 *
 * @param tabs The tabs of its column at least, in the order of the strip.
 * @returns The place, or null when the move would change nothing useful.
 */
export function placeAfterMove(
  tabs: readonly Pick<Tab, 'id' | 'column'>[],
  id: string,
  move: TabMove,
): TabPlace | null {
  const column = tabs.find((tab) => tab.id === id)?.column;
  if (!column) return null;
  const ids = tabs.filter((tab) => tab.column === column).map((tab) => tab.id);
  const index = ids.indexOf(id);
  if (move === 'left') return index > 0 ? { column, beforeId: ids[index - 1] } : null;
  if (move === 'right') {
    return index < ids.length - 1 ? { column, beforeId: ids[index + 2] } : null;
  }
  // The left column stays on screen when it is empty.
  if (column === 'left' && ids.length === 1) return null;
  return { column: otherColumn(column) };
}

/** The tab that a key of the strip goes to, or undefined for any other key. The arrows go
 *  round at the ends. */
export function tabForKey(ids: readonly string[], currentId: string, key: string) {
  const index = ids.indexOf(currentId);
  if (key === 'ArrowLeft') return ids.at(index - 1);
  if (key === 'ArrowRight') return ids[(index + 1) % ids.length];
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids.at(-1);
  return undefined;
}

/**
 * The tab that takes the focus of one that goes away: the next one of its column that stays,
 * else the previous one. The right column goes with its last tab: then the tab shown on the
 * left.
 *
 * @param tabs Every tab, in the order of the strips.
 * @param isLeaving Whether a tab is closing, or already gone.
 * @returns The tab, or undefined when none is left.
 */
export function tabBeside(
  tabs: readonly Pick<Tab, 'id' | 'column'>[],
  id: string,
  isLeaving: (id: string) => boolean,
  shownOnLeft: string | null,
): string | undefined {
  const column = tabs.find((tab) => tab.id === id)?.column;
  const idsIn = (wanted: Column) =>
    tabs.filter((tab) => tab.column === wanted).map((tab) => tab.id);
  const stays = (other: string): boolean => other !== id && !isLeaving(other);
  if (!column) return undefined;
  const ids = idsIn(column);
  const index = ids.indexOf(id);
  const beside = ids.slice(index).find(stays) ?? ids.slice(0, index).filter(stays).at(-1);
  if (beside || column === 'left') return beside;
  const left = idsIn('left').filter(stays);
  return left.find((other) => other === shownOnLeft) ?? left.at(-1);
}

/** Whether the menu of a tab is open, in either column: that of `id`, or of any tab. */
export function isTabMenuOpen(id?: string): boolean {
  const ofTab = id === undefined ? '[data-sid]' : `[data-sid="${id}"]`;
  return !!document.querySelector(`[role="menu"]${ofTab}`);
}

/** The row of a tab. Looked up each time: another column draws another one. */
export function tabElement(id: string): HTMLElement | undefined {
  return document.querySelector<HTMLElement>(`.terminal-tab[data-sid="${id}"]`) ?? undefined;
}
