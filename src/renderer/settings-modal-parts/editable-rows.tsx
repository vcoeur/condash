import { createMemo, For, type JSX } from 'solid-js';
import { type KeyedRow, keepRowKeys } from './row-keys';

/** The rows of a list edited in place. An edit of an item never rebuilds its row, which
 *  would drop the focus, the click in progress and the text being typed. `key` stays
 *  with the row where it moves: it names the fields of the row for `bindText`. */
export function EditableRows<T>(props: {
  each: readonly T[];
  children: (item: () => T, index: () => number, key: number) => JSX.Element;
}): JSX.Element {
  const rows = createMemo<KeyedRow<T>[]>((previous) => keepRowKeys(previous, props.each), []);
  /** The item of a row; the last one known while a removed item loses its row. */
  const itemOf = (key: number): (() => T) =>
    createMemo<T>((last) => {
      const row = rows().find((candidate) => candidate.key === key);
      return row ? row.item : last!;
    });
  return (
    <For each={rows().map((row) => row.key)}>
      {(key, index) => props.children(itemOf(key), index, key)}
    </For>
  );
}
