import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deleteMeta, META_KEY, readMeta, setMeta } from './persistence';

let stored: Map<string, string>;

beforeEach(() => {
  vi.useFakeTimers();
  stored = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('two tabs saved within one delay both keep their name and column', () => {
  setMeta('t-1', { label: 'sh', customName: 'Build', column: 'left' });
  setMeta('t-2', { label: 'sh', customName: 'Tests', column: 'right' });
  expect(readMeta()).toMatchObject({ 't-1': { customName: 'Build' }, 't-2': { column: 'right' } });
  vi.runAllTimers();
  expect(JSON.parse(stored.get(META_KEY)!)).toEqual({
    't-1': { label: 'sh', customName: 'Build', column: 'left' },
    't-2': { label: 'sh', customName: 'Tests', column: 'right' },
  });
});

it('a tab removed right after another is saved takes nothing with it', () => {
  setMeta('t-1', { label: 'sh', column: 'left' });
  vi.runAllTimers();
  setMeta('t-2', { label: 'sh', customName: 'Tests', column: 'left' });
  deleteMeta('t-1');
  vi.runAllTimers();
  expect(JSON.parse(stored.get(META_KEY)!)).toEqual({
    't-2': { label: 'sh', customName: 'Tests', column: 'left' },
  });
});
