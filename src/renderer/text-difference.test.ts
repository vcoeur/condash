import { describe, expect, it } from 'vitest';
import { differenceOf } from './text-difference';

describe('differenceOf', () => {
  it.each([
    ['a b c', 'a x c', { from: 2, to: 3, insert: 'x' }],
    ['same', 'same', { from: 4, to: 4, insert: '' }],
    ['aa', 'aaa', { from: 2, to: 2, insert: 'a' }],
    ['aaa', 'aa', { from: 2, to: 3, insert: '' }],
    ['', 'new', { from: 0, to: 0, insert: 'new' }],
    ['old', '', { from: 0, to: 3, insert: '' }],
  ])('from %j to %j', (current, next, change) => {
    expect(differenceOf(current, next)).toEqual(change);
    expect(current.slice(0, change.from) + change.insert + current.slice(change.to)).toBe(next);
  });
});
