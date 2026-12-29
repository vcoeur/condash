import { createRoot } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTooltipAge, relativeTime } from './age';

afterEach(() => {
  vi.useRealTimers();
});

describe('relativeTime', () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  it.each([
    [59 * MINUTE, '59 min ago', 'in 59 min'],
    [59.5 * MINUTE, '1 h ago', 'in 1 h'],
    [HOUR, '1 h ago', 'in 1 h'],
    [2 * HOUR, '2 h ago', 'in 2 h'],
    [23 * HOUR, '23 h ago', 'in 23 h'],
    [23 * HOUR + 29 * MINUTE, '23 h ago', 'in 23 h'],
    [23.5 * HOUR, '1 day ago', 'in 1 day'],
    [24 * HOUR, '1 day ago', 'in 1 day'],
    [72 * HOUR, '3 days ago', 'in 3 days'],
  ])('words %i ms', (distance, past, future) => {
    const now = 1_000_000_000_000;
    expect(relativeTime(now - distance, now)).toBe(past);
    expect(relativeTime(now + distance, now)).toBe(future);
  });
});

describe('createTooltipAge', () => {
  it('computes the age when the tooltip shows, and not in between', () => {
    vi.useFakeTimers({ now: 1_000_000_000 });
    createRoot((dispose) => {
      const { checked, events } = createTooltipAge();
      const at = Date.now();
      expect(checked(at)).toBe(' — checked just now');
      vi.advanceTimersByTime(4 * 60_000);
      expect(checked(at)).toBe(' — checked just now');
      events.onPointerEnter();
      expect(checked(at)).toBe(' — checked 4 min ago');
      // Read again while the tooltip shows.
      vi.advanceTimersByTime(60_000);
      expect(checked(at + 5 * 60_000)).toBe(' — checked just now');
      dispose();
    });
  });

  it('gives no age once the clock was set back', () => {
    vi.useFakeTimers({ now: 1_000_000_000 });
    createRoot((dispose) => {
      const { checked, events } = createTooltipAge();
      const at = Date.now();
      vi.setSystemTime(at - 30_000);
      events.onPointerEnter();
      expect(checked(at)).toBe(' — checked just now');
      vi.setSystemTime(at - 10 * 60 * 60_000);
      expect(checked(at)).toBe('');
      events.onPointerEnter();
      expect(checked(at)).toBe('');
      dispose();
    });
  });
});
