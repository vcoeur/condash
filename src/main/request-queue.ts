/** Requests of one page, of which only a few run at a time. */
export interface RequestQueue {
  /** Start a request now, or once an earlier one has ended. */
  add(id: number, start: () => void): void;
  /** Forget a request that was answered, failed or was cancelled. */
  end(id: number): void;
}

/**
 * Bound the work that the requests of one page cause at the same time.
 *
 * @param limits `running` is how many requests may run at once, `waiting` how
 *   many more may wait for a place.
 * @param onOverflow Called on the first request over both limits, and never
 *   again. No request starts after it.
 */
export function createRequestQueue(
  limits: { running: number; waiting: number },
  onOverflow: () => void,
): RequestQueue {
  const running = new Set<number>();
  const waiting = new Map<number, () => void>();
  let overflowed = false;

  const run = (id: number, start: () => void): void => {
    running.add(id);
    start();
  };

  return {
    add(id, start) {
      if (overflowed) return;
      if (running.size < limits.running) {
        run(id, start);
        return;
      }
      if (waiting.size < limits.waiting) {
        waiting.set(id, start);
        return;
      }
      overflowed = true;
      waiting.clear();
      onOverflow();
    },
    end(id) {
      waiting.delete(id);
      if (!running.delete(id)) return;
      const [next] = waiting;
      if (!next) return;
      waiting.delete(next[0]);
      run(...next);
    },
  };
}
