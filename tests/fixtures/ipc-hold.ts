import type { ElectronApplication } from '@playwright/test';

/**
 * Test-harness-only interception of an existing `ipcMain.handle` handler:
 * the first `holdCount` invocations are parked until the test releases
 * them; every later invocation delegates to the original handler
 * untouched. Used to replay held/stale IPC replies against the built app
 * — no application code is instrumented. With `whenReleased`, a parked call
 * is not even carried out before its release: main acts on it only then.
 *
 * Every evaluation body is self-contained (evaluate serialises the
 * callback alone); the wrapper state lives on a `globalThis` slot in the
 * main process keyed by channel.
 */

export interface IpcGate {
  /** Invocations seen since install. */
  count(): Promise<number>;
  /** Resolve the call parked at `index` (0 = oldest) with `value`. */
  releaseWithValue(index: number, value: unknown): Promise<void>;
  /** Resolve the call parked at `index` with the ORIGINAL handler's own
   *  (timely, captured at park time) answer — replaying it is what makes
   *  the released reply genuinely stale. */
  releaseWithOriginal(index: number): Promise<void>;
  /** Restore the original handler. */
  uninstall(): Promise<void>;
}

export async function holdFirstCalls(
  app: ElectronApplication,
  channel: string,
  holdCount: number,
  { whenReleased = false }: { whenReleased?: boolean } = {},
): Promise<IpcGate> {
  const installed = await app.evaluateHandle(
    ({ ipcMain }, { channel, holdCount, whenReleased }) => {
      const slot = (): Map<
        string,
        {
          original: ((event: unknown, ...args: unknown[]) => Promise<unknown>) | undefined;
          held: {
            event: unknown;
            args: unknown[];
            resolve: (value: unknown) => void;
            timely: () => Promise<unknown>;
          }[];
          seen: number;
          holdCount: number;
        }
      > => {
        const w = globalThis as typeof globalThis & {
          __condashIpcGates?: Map<
            string,
            {
              original: ((event: unknown, ...args: unknown[]) => Promise<unknown>) | undefined;
              held: {
                event: unknown;
                args: unknown[];
                resolve: (value: unknown) => void;
                timely: () => Promise<unknown>;
              }[];
              seen: number;
              holdCount: number;
            }
          >;
        };
        if (!w.__condashIpcGates) w.__condashIpcGates = new Map();
        return w.__condashIpcGates;
      };
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>;
        }
      )._invokeHandlers;
      type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
      const boot = (
        globalThis as typeof globalThis & {
          __condashBootHandshake?: {
            held: boolean;
            deferGate(channel: string, install: (handler: Handler) => Handler): void;
          };
        }
      ).__condashBootHandshake;
      const original = handlers.get(channel);
      if (!original && !boot?.held) throw new Error(`no ipcMain handler for ${channel}`);
      if (slot().has(channel)) throw new Error(`IPC gate already installed for ${channel}`);
      const state = {
        original,
        held: [] as {
          event: unknown;
          args: unknown[];
          resolve: (value: unknown) => void;
          timely: () => Promise<unknown>;
        }[],
        seen: 0,
        holdCount,
      };
      slot().set(channel, state);
      const wrapper: Handler = async (event, ...args) => {
        if (!state.original) throw new Error(`IPC gate not registered for ${channel}`);
        state.seen += 1;
        if (state.seen <= state.holdCount) {
          const carryOut = async (): Promise<unknown> => {
            try {
              return await state.original!(event, ...args);
            } catch (err) {
              return { __gateError: err instanceof Error ? err.message : String(err) };
            }
          };
          const answer = whenReleased ? undefined : carryOut();
          return new Promise((resolve) => {
            state.held.push({ event, args, resolve, timely: () => answer ?? carryOut() });
          });
        }
        return state.original(event, ...args);
      };
      if (original) {
        handlers.set(channel, wrapper);
      } else {
        boot!.deferGate(channel, (handler) => {
          state.original = handler;
          return wrapper;
        });
      }
    },
    { channel, holdCount, whenReleased },
  );
  await installed.dispose();
  return {
    count: () =>
      app.evaluate((_electron, channel) => {
        const w = globalThis as typeof globalThis & {
          __condashIpcGates?: Map<string, { seen: number }>;
        };
        return w.__condashIpcGates?.get(channel)?.seen ?? -1;
      }, channel) as unknown as Promise<number>,
    releaseWithValue: (index, value) =>
      app.evaluate(
        (_electron, { channel, index, value }) => {
          const w = globalThis as typeof globalThis & {
            __condashIpcGates?: Map<
              string,
              { held: { resolve: (v: unknown) => void }[]; original: unknown }[]
            >;
          };
          const state = w.__condashIpcGates?.get(channel);
          const call = (
            state as unknown as { held: { resolve: (v: unknown) => void }[] }
          )?.held.splice(index, 1)[0];
          if (!call) throw new Error(`no parked call at ${index} for ${channel}`);
          call.resolve(value);
        },
        { channel, index, value },
      ) as unknown as Promise<void>,
    releaseWithOriginal: (index) =>
      app.evaluate(
        async (_electron, { channel, index }) => {
          const w = globalThis as typeof globalThis & {
            __condashIpcGates?: Map<
              string,
              {
                held: { resolve: (v: unknown) => void; timely: () => Promise<unknown> }[];
                original: unknown;
              }
            >;
          };
          const state = w.__condashIpcGates?.get(channel);
          const call = state?.held.splice(index, 1)[0];
          if (!call) throw new Error(`no parked call at ${index} for ${channel}`);
          call.resolve(await call.timely());
        },
        { channel, index },
      ) as unknown as Promise<void>,
    uninstall: () =>
      app.evaluate(({ ipcMain }, channel) => {
        const w = globalThis as typeof globalThis & {
          __condashIpcGates?: Map<
            string,
            { original: (event: unknown, ...args: unknown[]) => Promise<unknown> }
          >;
        };
        const state = w.__condashIpcGates?.get(channel);
        if (state) {
          (
            ipcMain as unknown as {
              _invokeHandlers: Map<
                string,
                (event: unknown, ...args: unknown[]) => Promise<unknown>
              >;
            }
          )._invokeHandlers.set(channel, state.original);
          w.__condashIpcGates!.delete(channel);
        }
      }, channel) as unknown as Promise<void>,
  };
}
