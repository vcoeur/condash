import { describe, expect, it } from 'vitest';
import {
  findNewerSkills,
  highestVersion,
  isNewerVersion,
  isReleaseVersion,
} from './shipped-version';

describe('isNewerVersion', () => {
  it.each([
    ['4.10.0', '4.9.9'],
    ['v5.0.0', '4.99.99'],
    ['4.10.0', '4.10.0-rc.2'],
    ['4.10.0-rc.10', '4.10.0-rc.2'],
    ['4.10.0-rc.1.1', '4.10.0-rc.1'],
    ['4.10.0-beta', '4.10.0-2'],
    // A source build comes after the tag it was built from.
    ['v4.10.0-3-gab12cd3', '4.10.0'],
    ['4.10.1', 'v4.10.0-3-gab12cd3'],
    ['v4.10.0-rc.1-3-gab12cd3', '4.10.0-rc.1'],
  ])('%s is newer than %s, not the reverse', (newer, older) => {
    expect(isNewerVersion(newer, older)).toBe(true);
    expect(isNewerVersion(older, newer)).toBe(false);
  });

  it.each([
    ['4.10.0', 'v4.10.0'],
    ['4.10.0+linux', '4.10.0'],
  ])('%s and %s are the same version', (left, right) => {
    expect(isNewerVersion(left, right)).toBe(false);
    expect(isNewerVersion(right, left)).toBe(false);
  });

  it.each(['dev', '0.0.0', 'unknown', ''])('nothing is newer than a running %j', (running) => {
    expect(isNewerVersion('99.0.0', running)).toBe(false);
  });

  it.each(['dev', '0.0.0', '4.10', 'four', '', null, undefined, 5])(
    'a recorded %j is never newer',
    (recorded) => {
      expect(isNewerVersion(recorded, '1.0.0')).toBe(false);
    },
  );
});

it.each([
  ['4.10.0', true],
  ['4.10.0-rc.1', true],
  ['v4.10.0-3-gab12cd3', false],
  ['dev', false],
  ['0.0.0', false],
])('%s is a release: %s', (version, expected) => {
  expect(isReleaseVersion(version)).toBe(expected);
});

it.each([
  [['4.9.0', '4.10.0', '4.8.0'], '4.10.0'],
  [['4.100', '4.9.0', 'dev'], '4.9.0'],
  [['4.100', 'dev'], null],
  [[], null],
])('the highest readable version of %j is %s', (versions, expected) => {
  expect(highestVersion(versions)).toBe(expected);
});

describe('findNewerSkills', () => {
  const entry = (shippedVersion: unknown) => ({ sha256: 'a', shippedVersion });

  it('takes the highest version of the whole manifest', () => {
    const manifest = {
      skills: { one: { source: { 'SKILL.md': entry('4.9.0'), 'more.md': entry('4.10.0') } } },
      files: { 'hook.sh': entry('4.8.0') },
    };
    expect(findNewerSkills(manifest, '4.9.0')).toEqual({ installed: '4.10.0', running: '4.9.0' });
    expect(findNewerSkills(manifest, '4.10.0')).toBeNull();
    expect(findNewerSkills(manifest, '4.10.0', '4.11.0')?.installed).toBe('4.11.0');
    expect(findNewerSkills(manifest, '4.9.0', '4.9.5')?.installed).toBe('4.10.0');
    expect(findNewerSkills(null, '4.9.0', '4.8.0')).toBeNull();
  });

  it.each([
    null,
    [],
    'text',
    {},
    { skills: null, files: [] },
    { skills: { one: null, two: { source: { 'SKILL.md': null } } } },
    { skills: { one: { source: { 'SKILL.md': entry('dev') } } } },
  ])('finds none in a manifest without a valid version: %j', (manifest) => {
    expect(findNewerSkills(manifest, '1.0.0')).toBeNull();
  });
});
