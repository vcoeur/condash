import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFloodCounter } from './flood-counter';

describe('createFloodCounter', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['performance'] }));
  afterEach(() => void vi.useRealTimers());

  const repeat = (times: number, run: () => void): void => {
    for (let i = 0; i < times; i++) run();
  };

  it('accepts the limit and reports the next event, once', () => {
    const onFlood = vi.fn();
    const countEvent = createFloodCounter(10, onFlood);
    repeat(10, countEvent);
    expect(onFlood).not.toHaveBeenCalled();
    repeat(50, countEvent);
    vi.advanceTimersByTime(5000);
    repeat(50, countEvent);
    expect(onFlood).toHaveBeenCalledTimes(1);
  });

  it('starts again each second, so a steady page is never reported', () => {
    const onFlood = vi.fn();
    const countEvent = createFloodCounter(10, onFlood);
    repeat(60, () => {
      repeat(10, countEvent);
      vi.advanceTimersByTime(1000);
    });
    expect(onFlood).not.toHaveBeenCalled();
  });

  it('counts each page apart', () => {
    const onFlood = vi.fn();
    repeat(10, createFloodCounter(10, onFlood));
    repeat(10, createFloodCounter(10, onFlood));
    expect(onFlood).not.toHaveBeenCalled();
  });
});
