import { test, expect, type ElectronApplication } from '@playwright/test';
import { bootApp, type BootedApp } from './fixtures/electron-app';
import { makeEvaluateReliable } from './fixtures/reliable-evaluate';

const CALLS = 10;

/**
 * Collect garbage on a busy main thread, which drops plain replies, and let a
 * call drop its own: `__loseReply` collects at every microtask between the end
 * of the function and its reply. Only `gc` with an argument collects the reply.
 */
async function startLosingReplies(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const host = globalThis as any;
    host.__loseReply = () => {
      let depth = 0;
      const collect = (): unknown => {
        host.gc(undefined);
        return depth++ < 12 && Promise.resolve().then(collect);
      };
      void Promise.resolve().then(collect);
    };
    host.__runs = {};
    host.__countRun = (name: string) => {
      host.__loseReply();
      return (host.__runs[name] = (host.__runs[name] ?? 0) + 1);
    };
    host.__loseReplies = setInterval(() => {
      const until = Date.now() + 20;
      while (Date.now() < until) host.gc(undefined);
    }, 2);
  });
}

async function stopLosingReplies(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => clearInterval((globalThis as any).__loseReplies));
}

/** The Playwright methods that `makeEvaluateReliable` shadows on `app`. */
function nativeMethods(app: ElectronApplication) {
  const prototype: ElectronApplication = Object.getPrototypeOf(app);
  return {
    evaluate: prototype.evaluate.bind(app),
    evaluateHandle: prototype.evaluateHandle.bind(app),
  };
}

const readRuns = (app: ElectronApplication) => app.evaluate(() => (globalThis as any).__runs);

let booted: BootedApp;
let runsBeforeFirstWindow: unknown;

test.beforeAll(async () => {
  booted = await bootApp({
    electronArgs: ['--js-flags=--expose-gc'],
    beforeFirstWindow: async (app) => {
      await startLosingReplies(app);
      for (let call = 0; call < CALLS; call++) {
        await app.evaluate(() => (globalThis as any).__countRun('early'));
      }
      runsBeforeFirstWindow = await readRuns(app);
      await stopLosingReplies(app);
    },
  });
  await startLosingReplies(booted.app);
});

test.afterAll(async () => {
  await booted?.cleanup();
});

// Electron 33 lost every one of these replies; its V8 is the reason for
// `makeEvaluateReliable`, which is of no use while this test passes.
test('no reply is lost under the load used here', async () => {
  let lost = 0;
  const evaluate = (pageFunction: () => unknown, arg: unknown) =>
    nativeMethods(booted.app)
      .evaluate(pageFunction, arg)
      .catch((error) => {
        lost++;
        throw error;
      });
  const counted = { evaluate, evaluateHandle: evaluate } as unknown as ElectronApplication;
  makeEvaluateReliable(counted);
  for (let call = 1; call <= CALLS; call++) {
    expect(await counted.evaluate(() => (globalThis as any).__countRun('counted'))).toBe(call);
  }
  expect(lost).toBe(0);
});

test('calls made before the first window run once and are answered', () => {
  expect(runsBeforeFirstWindow).toEqual({ early: CALLS });
});

type Send = (pageFunction: any, arg: any) => Promise<any>;

/** A connection that drops its first reply, with or without delivering the call. */
function dropFirstReply(app: ElectronApplication, deliverCall: boolean): ElectronApplication {
  const native = nativeMethods(app);
  let dropped = false;
  const dropFirst =
    (send: Send): Send =>
    async (pageFunction, arg) => {
      if (dropped) return send(pageFunction, arg);
      dropped = true;
      if (deliverCall) void send(pageFunction, arg).catch(() => undefined);
      throw new Error('Execution context was destroyed, most likely because of a navigation.');
    };
  // Playwright names its errors after the call site: keep both method names there.
  const lossy = {
    evaluate: dropFirst((pageFunction, arg) => native.evaluate(pageFunction, arg)),
    evaluateHandle: dropFirst((pageFunction, arg) => native.evaluateHandle(pageFunction, arg)),
  } as unknown as ElectronApplication;
  makeEvaluateReliable(lossy);
  return lossy;
}

test('recovered values come back through the Playwright serializer, from one run', async () => {
  const { app } = booted;
  expect(
    await dropFirstReply(app, true).evaluate(() => ({
      run: (globalThis as any).__countRun('value'),
      date: new Date(0),
      nan: NaN,
      nothing: undefined,
    })),
  ).toStrictEqual({ run: 1, date: new Date(0), nan: NaN, nothing: undefined });
  expect(await dropFirstReply(app, true).evaluate(() => undefined)).toBeUndefined();
  expect(
    await dropFirstReply(app, true).evaluate('const text = "a`b"; text + __countRun("text")'),
  ).toBe('a`b1');
  expect(await readRuns(app)).toMatchObject({ value: 1, text: 1 });
});

const failingFunctions = {
  throw: () => {
    throw new TypeError(`boom ${(globalThis as any).__countRun('throw')}`);
  },
  reject: async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    throw new TypeError(`boom ${(globalThis as any).__countRun('reject')}`);
  },
};

for (const [run, failingFunction] of Object.entries(failingFunctions)) {
  test(`a recovered ${run} keeps its message and points at the calling test`, async () => {
    // Named, because the frames of `dropFirstReply` are in this file too.
    async function callingTest() {
      return await dropFirstReply(booted.app, true).evaluate(failingFunction);
    }
    const error: Error = await callingTest().then(
      () => new Error('did not throw'),
      (thrown) => thrown,
    );
    expect(error.message.split('\n')[0]).toBe('electronApplication.evaluate: TypeError: boom 1');
    expect(error.stack).toContain('callingTest');
    expect(error.stack).not.toContain('reliable-evaluate');
    expect((await readRuns(booted.app))[run]).toBe(1);
  });
}

test('a recovered handle is usable, also as an argument', async () => {
  const { app } = booted;
  const handle = await dropFirstReply(app, true).evaluateHandle(() => ({
    run: (globalThis as any).__countRun('handle'),
    double: (value: number) => value * 2,
  }));
  expect(
    await dropFirstReply(app, true).evaluate((_electron, { target }) => target.double(target.run), {
      target: handle,
    }),
  ).toBe(2);
  await handle.dispose();
  expect((await readRuns(app)).handle).toBe(1);
});

test('an async function still running when its reply is lost is awaited', async () => {
  const slow = await dropFirstReply(booted.app, true).evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return (globalThis as any).__countRun('slow');
  });
  expect(slow).toBe(1);
  expect((await readRuns(booted.app)).slow).toBe(1);
});

test('a call that never ran keeps its original error', async () => {
  await expect(
    dropFirstReply(booted.app, false).evaluate(() => (globalThis as any).__countRun('never')),
  ).rejects.toThrow('Execution context was destroyed');
  expect((await readRuns(booted.app)).never).toBeUndefined();
});

test('delivered outcomes do not pile up in the main process', async () => {
  const kept = () => booted.app.evaluate(() => (globalThis as any).__evaluateOutcomes.size);
  const before = await kept();
  for (let call = 0; call < CALLS; call++) await readRuns(booted.app);
  expect(await kept()).toBe(before);
});

test('a call made while the app closes fails promptly', async () => {
  const { app } = booted;
  const started = Date.now();
  const pending = app.evaluate(() => new Promise(() => undefined)).catch((error) => error);
  await app.close();
  expect(await pending).toBeInstanceOf(Error);
  await expect(app.evaluate(() => 1)).rejects.toThrow(/closed/);
  expect(Date.now() - started).toBeLessThan(5_000);
});
