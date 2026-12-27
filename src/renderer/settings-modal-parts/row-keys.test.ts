import { describe, expect, it } from 'vitest';
import { keepRowKeys } from './row-keys';

interface Item {
  label: string;
}

const a: Item = { label: 'a' };
const b: Item = { label: 'b' };
const c: Item = { label: 'c' };
const keysOf = (rows: { key: number }[]): number[] => rows.map((row) => row.key);

describe('keepRowKeys', () => {
  it('keeps the key of an item whose content changes', () => {
    const before = keepRowKeys([], [a, b]);
    const after = keepRowKeys(before, [{ label: 'typed' }, b]);
    expect(keysOf(after)).toEqual(keysOf(before));
    expect(after[0].item).toEqual({ label: 'typed' });
  });

  it('follows an item that moves, and one after a removal', () => {
    const before = keepRowKeys([], [a, b, c]);
    const [keyOfA, keyOfB, keyOfC] = keysOf(before);
    expect(keysOf(keepRowKeys(before, [b, a, c]))).toEqual([keyOfB, keyOfA, keyOfC]);
    expect(keysOf(keepRowKeys(before, [b, c]))).toEqual([keyOfB, keyOfC]);
  });

  it('follows an item that moves in a copy of the list', () => {
    const before = keepRowKeys([], [a, b]);
    const after = keepRowKeys(before, structuredClone([b, a]));
    expect(keysOf(after)).toEqual(keysOf(before).reverse());
  });

  it('gives a new key to an added item only', () => {
    const before = keepRowKeys([], [a]);
    const after = keepRowKeys(before, [a, { label: '' }]);
    expect(after[0].key).toBe(before[0].key);
    expect(after[1].key).not.toBe(before[0].key);
  });

  it.each([
    ['strings', ['', '']],
    ['objects', [{ label: '' }, { label: '' }]],
  ])('tells the edited one of two blank rows by its place: %s', (_kind, blanks) => {
    const before = keepRowKeys<unknown>([], blanks);
    expect(keysOf(keepRowKeys(before, ['typed', structuredClone(blanks[1])]))).toEqual(
      keysOf(before),
    );
  });

  it('follows one of two blank rows when it moves', () => {
    const blanks = [{ label: '' }, { label: '' }];
    const before = keepRowKeys([], [...blanks, a]);
    const after = keepRowKeys(before, [blanks[0], a, blanks[1]]);
    const [first, second, keyOfA] = keysOf(before);
    expect(keysOf(after)).toEqual([first, keyOfA, second]);
  });
});
