import { describe, expect, it } from 'vitest';
import { conceptionConfigSchema } from '../../main/config-schema';
import type { RawRepo } from '@shared/config-types';
import { findWrongItem, problemOfLauncher, problemOfRepo } from './item-problems';

describe('problemOfRepo', () => {
  const sub = { name: 'front' };
  it.each<[RawRepo]>([
    [{ name: '' }],
    [{ name: 'app', handle: 'shop' }],
    [{ path: 'app', run: 'make' }],
    ['app'],
    [{ section: 'Sites' }],
    [{ section: '' }],
    [{ name: '', handle: 'shop' }],
    [{ name: '', label: 'Shop' }],
    [{ name: '', aliases: ['shop'] }],
    [{ name: '', submodules: [sub] }],
    [{ name: '', env: ['.env'] }],
    [{ name: '', submodules: [] }],
    [{ name: 'app', submodules: [sub, { name: '', handle: 'back' }] }],
  ])('agrees with the check of the file on %j', (entry) => {
    const isValid = conceptionConfigSchema.safeParse({ repositories: [entry] }).success;
    expect(problemOfRepo(entry) === undefined).toBe(isValid);
  });
});

describe('problemOfLauncher', () => {
  it.each([
    [{ command: 'x' }, 'an id is required'],
    [{ label: 'X' }, 'an id is required'],
    [{ id: 'x' }, undefined],
    [{}, undefined],
  ])('tells what %j lacks', (launcher, problem) => {
    expect(problemOfLauncher(launcher)).toBe(problem);
  });
});

describe('findWrongItem', () => {
  it('names the first wrong item', () => {
    const agents = [
      { id: 'one', label: '', command: 'one' },
      { id: '', label: '', command: '' },
      { id: '', label: '', command: 'two' },
    ];
    expect(findWrongItem('agents', agents)).toEqual({
      index: 2,
      problem: '“two” — an id is required.',
    });
  });

  it('finds nothing in a list without rules, nor in no list', () => {
    expect(
      findWrongItem('terminal.projectActions', [{ label: '', template: 'x' }]),
    ).toBeUndefined();
    expect(findWrongItem('agents', undefined)).toBeUndefined();
  });
});
