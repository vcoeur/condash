import { stableEqual } from './data';

export interface KeyedRow<T> {
  key: number;
  item: T;
}

let nextKey = 0;

/**
 * Key the rows of an edited list, whose edited items are new objects each time and which
 * is read again whole once saved: an item keeps its key when it moves, and when its
 * content changes in place.
 *
 * @param previous The rows before the edit.
 * @param items The items after it.
 */
export function keepRowKeys<T>(
  previous: readonly KeyedRow<T>[],
  items: readonly T[],
): KeyedRow<T>[] {
  const free = new Set(previous);
  const keys: number[] = [];
  // The surest sign first. Of several blank rows, the one at the same place wins.
  const signs: ((row: KeyedRow<T>, item: T, index: number) => boolean)[] = [
    (row, item, index) => row.item === item && row === previous[index],
    (row, item) => row.item === item,
    (row, item, index) => row === previous[index] && stableEqual(row.item, item),
    (row, item) => stableEqual(row.item, item),
    (row, _item, index) => row === previous[index],
  ];
  for (const isSame of signs) {
    items.forEach((item, index) => {
      if (keys[index] !== undefined) return;
      const row = [...free].find((candidate) => isSame(candidate, item, index));
      if (!row) return;
      free.delete(row);
      keys[index] = row.key;
    });
  }
  return items.map((item, index) => ({ key: keys[index] ?? nextKey++, item }));
}
