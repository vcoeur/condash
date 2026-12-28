import { expect, it } from 'vitest';
import { stepOfKey } from './divider';

it('an arrow moves a divider by one step, and only without a modifier', () => {
  const press = (key: string, modifiers = {}) =>
    stepOfKey({ key, ...modifiers } as KeyboardEvent, 'ArrowDown', 'ArrowUp');
  expect(press('ArrowUp')).toBe(20);
  expect(press('ArrowDown')).toBe(-20);
  expect(press('ArrowLeft')).toBe(0);
  expect(press('ArrowUp', { ctrlKey: true })).toBe(0);
});
