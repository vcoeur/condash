/**
 * Bound how many jobs run at the same time.
 *
 * A place is given back when its job settles, whatever the result, so none can
 * be lost.
 *
 * @param limits `running` is how many jobs may run at once, `waiting` how many
 *   more may wait for a place.
 * @returns Runs a job, at once or after earlier ones, and gives its result. It
 *   gives `undefined`, without running the job, when too many wait already.
 */
export function createJobLimiter(limits: {
  running: number;
  waiting: number;
}): <Result>(job: () => Promise<Result>) => Promise<Result | undefined> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (job) => {
    if (running < limits.running) running += 1;
    else if (waiting.length < limits.waiting) {
      await new Promise<void>((start) => waiting.push(start));
    } else return undefined;
    try {
      return await job();
    } finally {
      const startNext = waiting.shift();
      // The next job takes over the place, so `running` stays the same.
      if (startNext) startNext();
      else running -= 1;
    }
  };
}
