import { describe, expect, it, vi } from 'vitest';
import { createRequestQueue } from './request-queue';

describe('createRequestQueue', () => {
  const setUp = (limits: { running: number; waiting: number }) => {
    const started: number[] = [];
    const onOverflow = vi.fn();
    const queue = createRequestQueue(limits, onOverflow);
    const add = (...ids: number[]): void => {
      for (const id of ids) queue.add(id, () => started.push(id));
    };
    return { started, onOverflow, queue, add };
  };

  it('runs a few at a time, in order, and all of them in the end', () => {
    const { started, onOverflow, queue, add } = setUp({ running: 2, waiting: 3 });
    add(1, 2, 3, 4, 5);
    expect(started).toEqual([1, 2]);
    queue.end(2);
    expect(started).toEqual([1, 2, 3]);
    for (const id of [1, 3, 4, 5]) queue.end(id);
    expect(started).toEqual([1, 2, 3, 4, 5]);
    add(6, 7);
    expect(started).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(onOverflow).not.toHaveBeenCalled();
  });

  it('never starts a request cancelled while it waited, nor counts it', () => {
    const { started, onOverflow, queue, add } = setUp({ running: 1, waiting: 1 });
    add(1, 2);
    queue.end(2);
    add(3);
    expect(onOverflow).not.toHaveBeenCalled();
    queue.end(1);
    expect(started).toEqual([1, 3]);
  });

  it('reports an overflow once, and starts nothing after it', () => {
    const { started, onOverflow, queue, add } = setUp({ running: 1, waiting: 1 });
    add(1, 2, 3, 4);
    queue.end(1);
    add(5);
    expect(started).toEqual([1]);
    expect(onOverflow).toHaveBeenCalledTimes(1);
  });
});
