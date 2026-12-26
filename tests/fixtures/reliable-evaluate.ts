import type { ElectronApplication } from '@playwright/test';

type Evaluate = (pageFunction: unknown, arg?: unknown) => Promise<unknown>;

const LOST_REPLY = 'Execution context was destroyed';
const NO_OUTCOME = 'No recorded evaluate outcome';
const MAX_READS = 10;
const MAX_WAIT_MS = 10_000;

let lastId = 0;

/** Main-process side: run the call once and keep its outcome under `id`. */
function recordOutcome(id: number, deliveredIds: number[], run: (...args: unknown[]) => unknown) {
  return (...args: unknown[]) => {
    const outcomes: Map<number, Promise<unknown>> = ((globalThis as any).__evaluateOutcomes ??=
      new Map());
    for (const deliveredId of deliveredIds) outcomes.delete(deliveredId);
    const outcome = new Promise((resolve) => resolve(run(...args)));
    outcome.catch(() => undefined);
    outcomes.set(id, outcome);
    return outcome;
  };
}

/** Main-process side: free of side effects, so a lost read can be repeated. */
async function readOutcome(
  _electron: unknown,
  { id, maxWaitMs, noOutcome }: { id: number; maxWaitMs: number; noOutcome: string },
) {
  const outcome = (globalThis as any).__evaluateOutcomes?.get(id) as Promise<unknown> | undefined;
  if (!outcome) throw new Error(noOutcome);
  let settled = false;
  const markSettled = () => (settled = true);
  outcome.then(markSettled, markSettled);
  const deadline = Date.now() + maxWaitMs;
  // Replying from a timer is what protects this reply: one sent without a real
  // wait is lost as easily as the reply being recovered.
  do await new Promise((resolve) => setTimeout(resolve, 1));
  while (!settled && Date.now() < deadline);
  if (!settled) throw new Error(noOutcome);
  return outcome;
}

/** Playwright sends `String(pageFunction)`, so `toString` carries the recorder. */
function withRecorder(pageFunction: unknown, id: number, deliveredIds: number[]): () => void {
  const run =
    typeof pageFunction === 'function'
      ? String(pageFunction)
      : `() => (0, eval)(${JSON.stringify(String(pageFunction))})`;
  const source = `(${recordOutcome})(${id}, ${JSON.stringify(deliveredIds)}, ${run})`;
  return Object.assign(() => undefined, { toString: () => source });
}

/**
 * Make `app.evaluate` and `app.evaluateHandle` survive a lost reply. V8 may
 * collect the promise behind a call after the function ran ("Promise was
 * collected"), which Playwright reports as a destroyed execution context.
 * Calling again would run the function twice, so read its recorded outcome.
 */
export function makeEvaluateReliable(app: ElectronApplication): void {
  let deliveredIds: number[] = [];

  const reliable =
    (send: Evaluate): Evaluate =>
    async (pageFunction, arg) => {
      const id = ++lastId;
      const recorded = withRecorder(pageFunction, id, deliveredIds);
      deliveredIds = [];
      try {
        return await send(recorded, arg).catch(async (lostReply: Error) => {
          let failure = lostReply;
          for (let read = 0; read < MAX_READS && failure.message.includes(LOST_REPLY); read++) {
            try {
              return await send(readOutcome, { id, maxWaitMs: MAX_WAIT_MS, noOutcome: NO_OUTCOME });
            } catch (error) {
              failure = error as Error;
            }
          }
          throw failure.message.includes(NO_OUTCOME) ? lostReply : failure;
        });
      } catch (error) {
        // Keep the reported location on the test line, not on this wrapper.
        const failure = error as Error;
        failure.stack = failure.stack
          ?.split('\n')
          .filter((line) => !line.includes(__filename))
          .join('\n');
        throw failure;
      } finally {
        deliveredIds.push(id);
      }
    };

  // Playwright names its errors after the call site: keep both method names there.
  const native = {
    evaluate: app.evaluate.bind(app) as Evaluate,
    evaluateHandle: app.evaluateHandle.bind(app) as Evaluate,
  };
  Object.assign(app, {
    evaluate: reliable((pageFunction, arg) => native.evaluate(pageFunction, arg)),
    evaluateHandle: reliable((pageFunction, arg) => native.evaluateHandle(pageFunction, arg)),
  });
}
