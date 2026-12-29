import { createRoot } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTooltipAge } from './age';

afterEach(() => {
  vi.useRealTimers();
});

describe('createTooltipAge', () => {
  it('computes the age when the tooltip shows, and not in between', () => {
    vi.useFakeTimers({ now: 1_000_000_000 });
    createRoot((dispose) => {
      const { checked, events } = createTooltipAge();
      const at = Date.now();
      expect(checked(at)).toBe('checked just now');
      vi.advanceTimersByTime(4 * 60_000);
      expect(checked(at)).toBe('checked just now');
      events.onPointerEnter();
      expect(checked(at)).toBe('checked 4 min ago');
      // Read again while the tooltip shows.
      expect(checked(at + 5 * 60_000)).toBe('checked just now');
      dispose();
    });
  });
});
