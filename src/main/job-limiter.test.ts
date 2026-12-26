import { describe, expect, it } from 'vitest';
import { createJobLimiter } from './job-limiter';

/** Jobs that end when told to, and the order in which they started. */
function createJobs() {
  const started: number[] = [];
  const endings = new Map<number, () => void>();
  const job = (id: number) => (): Promise<number> => {
    started.push(id);
    return new Promise((done) => endings.set(id, () => done(id)));
  };
  return { started, job, end: (id: number): void => endings.get(id)?.() };
}

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe('createJobLimiter', () => {
  it('runs a few at a time, in order, and gives each its result', async () => {
    const { started, job, end } = createJobs();
    const run = createJobLimiter({ running: 2, waiting: 3 });
    const results = [1, 2, 3, 4, 5].map((id) => run(job(id)));
    expect(started).toEqual([1, 2]);
    end(2);
    await settle();
    expect(started).toEqual([1, 2, 3]);
    for (const id of [1, 3, 4, 5]) {
      end(id);
      await settle();
    }
    expect(await Promise.all(results)).toEqual([1, 2, 3, 4, 5]);
    expect(started).toEqual([1, 2, 3, 4, 5]);
  });

  it('refuses at once, without running, when too many wait, and accepts again later', async () => {
    const { started, job, end } = createJobs();
    const run = createJobLimiter({ running: 1, waiting: 1 });
    void run(job(1));
    void run(job(2));
    expect(await run(job(3))).toBeUndefined();
    end(1);
    await settle();
    end(2);
    await settle();
    void run(job(4));
    expect(started).toEqual([1, 2, 4]);
  });

  it('gets the place back from a job that fails, now or later', async () => {
    const run = createJobLimiter({ running: 1, waiting: 10 });
    const failLater = (): Promise<never> => Promise.reject(new Error('later'));
    const failNow = (): Promise<never> => {
      throw new Error('now');
    };
    const waited = Promise.allSettled([run(failLater), run(failNow), run(failLater)]);
    expect((await waited).map(({ status }) => status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    // Nothing runs any more: the next one starts without waiting.
    let started = false;
    void run(async () => (started = true));
    expect(started).toBe(true);
  });
});
