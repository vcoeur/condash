/**
 * Wiring tests for the terminal-pane controller — the layer the pure modules
 * cannot reach.
 *
 * `fit-when-ready`, `nudge-machine`, `visibility-plan` and `transition-buffers`
 * are pure and well covered, but every defect in the "tab is stale until I hit
 * Refresh" class has lived in the CONTROLLER: which decision is called, with
 * what, in what order, and how many times. A review of the first cut of these
 * fixes reverted two of them — the atomic active-id write and the transition
 * buffer's delivery report — and the whole terminal-pane suite stayed green,
 * because the tests called the extracted helpers directly. That is the failure
 * mode this bug class has repeated for seven prior fixes: mechanisms pinned,
 * wiring untested.
 *
 * So these tests run the real `createTerminalController` and fake only what it
 * reaches out to: the IPC bridge, the xterm module, the worker thread, rAF,
 * ResizeObserver and localStorage. rAF is routed through `setTimeout` so
 * Vitest's `advanceTimersByTimeAsync` drives the controller's promise chains
 * (`visibilityChain`) as well as the nudge's 160 ms hold.
 *
 * Each test names the fix it pins and must go RED when that fix is reverted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { Column } from './types';

// ---------------------------------------------------------------- fake xterm

interface FakeTerm {
  cols: number;
  rows: number;
  buffer: { active: { type: 'normal' | 'alternate' } };
  options: { scrollback: number };
  resizes: [number, number][];
  writes: string[];
  disposed: boolean;
  resize(cols: number, rows: number): void;
  write(data: string): void;
  focus(): void;
  onResize(cb: (size: { cols: number; rows: number }) => void): void;
  onWriteParsed(cb: () => void): { dispose(): void };
}

/** Geometry the fake host + fit addon report this frame. */
const geometry = {
  clientWidth: 1200,
  clientHeight: 400,
  propose: { cols: 200, rows: 50 } as { cols: number; rows: number } | undefined,
};

let bufferType: 'normal' | 'alternate' = 'normal';
let mountedTerms: {
  id: string;
  term: FakeTerm;
  element: HTMLElement;
  geometry?: { cols: number; rows: number };
}[] = [];
/** The pty's winsize as main reports it over `termGeometry`, or null when the
 *  verb is unavailable (an older preload). */
let ptyGeometry: { cols: number; rows: number } | null = null;
/** Session whose next mount must fail (a thrown dynamic import / mount). */
let failMountFor: string | null = null;
/** Every (id, cols, rows) the renderer pushed to the pty over IPC. */
let ptyResizes: [string, number, number][] = [];

function makeTerm(id: string): FakeTerm {
  const listeners: ((size: { cols: number; rows: number }) => void)[] = [];
  const term: FakeTerm = {
    cols: 80,
    rows: 24,
    buffer: {
      active: {
        get type() {
          return bufferType;
        },
      },
    } as FakeTerm['buffer'],
    options: { scrollback: 5000 },
    resizes: [],
    writes: [],
    disposed: false,
    resize(cols, rows) {
      if (cols === this.cols && rows === this.rows) return;
      this.cols = cols;
      this.rows = rows;
      this.resizes.push([cols, rows]);
      // Mirrors xterm: onResize → termResize IPC → pty.resize.
      for (const cb of listeners) cb({ cols, rows });
    },
    write(data) {
      this.writes.push(data);
    },
    focus() {},
    onResize(cb) {
      listeners.push(cb);
    },
    onWriteParsed(cb) {
      parseListeners.set(id, cb);
      return { dispose: () => parseListeners.delete(id) };
    },
  };
  term.onResize(({ cols, rows }) => ptyResizes.push([id, cols, rows]));
  return term;
}

const h = vi.hoisted(() => ({ mountXterm: vi.fn() }));

vi.mock('../xterm-mount', () => ({ mountXterm: h.mountXterm }));

/** Worker stand-in: records the geometry each headless Terminal was made at. */
const workerTerms = new Map<string, { cols: number; rows: number; writes: string[] }>();
/** Tabs that hold an image, and what each tab has not parsed yet. */
const imageTabs = new Set<string>();
const unparsedOf = new Map<string, { data: string }[]>();
const parseListeners = new Map<string, () => void>();
/** xterm has parsed all but the last `left` chunks. */
const parse = (id: string, left = 0): void => {
  const unparsed = unparsedOf.get(id)!;
  unparsed.splice(0, unparsed.length - left);
  parseListeners.get(id)?.();
};
let heldSerialize: { release: (snapshot?: string) => void } | null = null;

vi.mock('../terminal-worker-manager', () => ({
  TerminalWorkerManager: class {
    create(id: string, cols: number, rows: number) {
      workerTerms.set(id, { cols, rows, writes: [] });
      return Promise.resolve('');
    }
    write(id: string, data: string) {
      workerTerms.get(id)?.writes.push(data);
    }
    serialize(id: string) {
      if (heldSerialize) {
        const held = heldSerialize;
        heldSerialize = null;
        return new Promise<string>((resolve) => {
          held.release = (snapshot = `<snapshot ${id}>`) => resolve(snapshot);
        });
      }
      return Promise.resolve(`<snapshot ${id}>`);
    }
    dispose(id: string) {
      workerTerms.delete(id);
      return Promise.resolve('');
    }
    terminate() {}
  },
}));

// ------------------------------------------------------------- fake DOM/IPC

function fakeElement(): HTMLDivElement {
  const element = {
    className: '',
    style: {} as CSSStyleDeclaration,
    parentNode: null as unknown,
    children: [] as unknown[],
    get clientWidth() {
      return geometry.clientWidth;
    },
    get clientHeight() {
      return geometry.clientHeight;
    },
    addEventListener() {},
    removeEventListener() {},
    hasAttribute: () => false,
    appendChild(child: { parentNode: unknown }) {
      child.parentNode = element;
      element.children.push(child);
    },
    remove() {
      element.parentNode = null;
    },
  };
  return element as unknown as HTMLDivElement;
}

type SessionListener = (snap: { id: string; side: 'my'; exited?: number }[]) => void;
type DataListener = (event: { id: string; data: string; epoch: number }) => void;

/** Epoch main answers `termAttach` with; output sent before it carries less. */
const ATTACH_EPOCH = 1;

let sessionListener: SessionListener | null = null;
let dataListener: DataListener | null = null;

function installGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = {
    createElement: () => fakeElement(),
    body: { hasAttribute: () => false },
    documentElement: { style: { setProperty() {} } },
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  g.window = {
    addEventListener() {},
    removeEventListener() {},
    condash: {
      onTermSessions: (cb: SessionListener) => {
        sessionListener = cb;
        return () => (sessionListener = null);
      },
      onTermData: (cb: DataListener) => {
        dataListener = cb;
        return () => (dataListener = null);
      },
      onTermExit: () => () => undefined,
      termList: () => Promise.resolve([]),
      termAttach: (id: string) =>
        Promise.resolve({ output: `<attach ${id}>`, epoch: ATTACH_EPOCH }),
      termGeometry: () => Promise.resolve(ptyGeometry),
      termResize: (id: string, cols: number, rows: number) => {
        ptyResizes.push([id, cols, rows]);
        return Promise.resolve();
      },
      termWrite: () => Promise.resolve(),
      termClose: () => Promise.resolve(),
      termSpawn: () => Promise.resolve({ id: 'x' }),
      termRestart: (id: string) => Promise.resolve({ id: `${id}-reborn` }),
    },
    localStorage: undefined,
  };
  g.localStorage = {
    getItem: () => null,
    setItem() {},
    removeItem() {},
  };
  (g.window as Record<string, unknown>).localStorage = g.localStorage;
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // rAF over setTimeout so fake timers drive the fit retries and the promise
  // chain the nudge hangs off.
  g.requestAnimationFrame = (cb: (t: number) => void) =>
    setTimeout(() => cb(0), 16) as unknown as number;
  g.cancelAnimationFrame = (handle: number) => clearTimeout(handle);
}

// --------------------------------------------------------------- the harness

interface Harness {
  /** Push a snapshot of live `my`-side sessions — plain ids, or objects
   *  carrying `exited` for the dead-row / restart path. */
  sessions(ids: (string | { id: string; exited?: number })[]): void;
  /** Deliver live output, by default sent after the attach. */
  data(id: string, chunk: string, epoch?: number): void;
  term(id: string): FakeTerm | undefined;
  /** CSS display of the element of the tab's last terminal. */
  display(id: string): string | undefined;
  activeIdWrites: { left: string | null; right: string | null }[];
  controller: {
    activeIdIn(col: Column): string | null;
    setActiveIn(col: Column, id: string | null): void;
    refreshSession(id: string): void;
    restartTab(id: string): void;
    registerHost(col: Column, el: HTMLDivElement): void;
  };
  setOpen(open: boolean): void;
  touchLayout(): void;
  dispose(): void;
}

async function createHarness(opts: { autoRefreshOnTabSwitch?: boolean } = {}): Promise<Harness> {
  // A fresh module graph per harness: the link store reads localStorage at
  // module load and holds module-scope signals, so resetting the cache keeps
  // every test (link wiring included) on a clean store.
  vi.resetModules();
  const { createSignal, createEffect } = await import('solid-js');
  const { createTerminalController } = await import('./controller');

  let harness!: Harness;
  const dispose = createRoot((disposeRoot) => {
    const [open, setOpen] = createSignal(true);
    // `equals: false` reproduces the real prop: `layout` is a memo over an object
    // `updateLayout` reallocates on every patch, so the effect re-runs even when
    // the boolean it reads is unchanged.
    const [layoutTick, setLayoutTick] = createSignal(0, { equals: false });

    const props = {
      get open() {
        layoutTick();
        return open();
      },
      onToggle: () => {},
      toggleDisabled: false,
      onShow: () => {},
      registerHandle: () => {},
      agents: [],
      autoRefreshOnTabSwitch: opts.autoRefreshOnTabSwitch,
    };

    const controller = createTerminalController(
      props as unknown as Parameters<typeof createTerminalController>[0],
    );

    const activeIdWrites: { left: string | null; right: string | null }[] = [];
    createEffect(() => {
      activeIdWrites.push({
        left: controller.activeIdIn('left'),
        right: controller.activeIdIn('right'),
      });
      // An endless loop of microtasks would hang the run: end it here instead.
      if (activeIdWrites.length > 1000) disposeRoot();
    });

    controller.registerHost('left', fakeElement());
    controller.registerHost('right', fakeElement());

    harness = {
      sessions: (ids) =>
        sessionListener?.(
          ids.map((entry) =>
            typeof entry === 'string'
              ? { id: entry, side: 'my' as const }
              : {
                  id: entry.id,
                  side: 'my' as const,
                  ...(entry.exited !== undefined ? { exited: entry.exited } : {}),
                },
          ),
        ),
      data: (id, chunk, epoch = ATTACH_EPOCH) => dataListener?.({ id, data: chunk, epoch }),
      term: (id) => mountedTerms.filter((m) => m.id === id).at(-1)?.term,
      display: (id) => mountedTerms.filter((m) => m.id === id).at(-1)?.element.style.display,
      activeIdWrites,
      controller,
      setOpen,
      touchLayout: () => setLayoutTick((n) => n + 1),
      dispose: disposeRoot,
    };
    return disposeRoot;
  });
  void dispose;
  return harness;
}

/** Let every queued microtask, rAF and timer run — the controller's work is
 *  spread across `visibilityChain`, `queueMicrotask` and two timers. */
async function settle(ms = 600): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  installGlobals();
  mountedTerms = [];
  ptyResizes = [];
  workerTerms.clear();
  heldSerialize = null;
  imageTabs.clear();
  unparsedOf.clear();
  parseListeners.clear();
  failMountFor = null;
  ptyGeometry = null;
  bufferType = 'normal';
  geometry.clientWidth = 1200;
  geometry.clientHeight = 400;
  geometry.propose = { cols: 200, rows: 50 };
  h.mountXterm.mockReset();
  h.mountXterm.mockImplementation(
    (
      element: HTMLElement,
      id: string,
      options: { replay?: string; geometry?: { cols: number; rows: number } },
    ) => {
      if (failMountFor === id) {
        failMountFor = null;
        throw new Error('mount failed');
      }
      const term = makeTerm(id);
      // Mirrors xterm: the constructor takes the grid, so the replay below is
      // parsed at it. Not a resize — nothing is committed to the pty.
      if (options.geometry) {
        term.cols = options.geometry.cols;
        term.rows = options.geometry.rows;
      }
      if (options.replay) term.write(options.replay);
      mountedTerms.push({ id, term, element, geometry: options.geometry });
      return {
        term,
        fit: {
          proposeDimensions: () => geometry.propose,
          // Mirrors FitAddon.fit(): it re-reads proposeDimensions and commits it.
          fit: () => {
            const dims = geometry.propose;
            if (dims) term.resize(dims.cols, dims.rows);
          },
        },
        search: {},
        serialize: { serialize: () => `<serialized ${id}>` },
        onCwdChange: () => () => undefined,
        onTitleChange: () => () => undefined,
        onProgressChange: () => () => undefined,
        setVisible: () => {},
        holdsImages: () => imageTabs.has(id),
        write: (data: string) => {
          term.write(data);
          unparsedOf.get(id)?.push({ data });
        },
        unparsed: () => unparsedOf.get(id) ?? [],
        dispose: () => {
          term.disposed = true;
        },
        jumpToPrompt: () => {},
      };
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
});

// ----------------------------------------------------------------- the tests

describe('controller: closing the active tab (O3a — atomic active-id write)', () => {
  it('never publishes a column with no active tab', async () => {
    const harness = await createHarness();
    harness.sessions(['a', 'b']);
    await settle();
    expect(harness.controller.activeIdIn('left')).toBe('b');

    const writesBefore = harness.activeIdWrites.length;
    // 'b' (the active tab) leaves the snapshot — a user close, or the automatic
    // close on a clean exit.
    harness.sessions(['a']);
    await settle();

    const afterClose = harness.activeIdWrites.slice(writesBefore);
    expect(harness.controller.activeIdIn('left')).toBe('a');
    // The property: no observer of the signal ever sees "this column has no
    // active tab". Nulling the dropped id and then writing the fallback made
    // that phantom state public, and the switch detector read it as
    // previous-null — the tab that took over hydrated with no repaint.
    expect(afterClose.map((w) => w.left)).not.toContain(null);
    expect(afterClose.length).toBe(1);
  });

  it('repaints the tab that takes over', async () => {
    const harness = await createHarness();
    harness.sessions(['a', 'b']);
    await settle();
    const promoted = () => harness.term('a');
    const before = promoted()?.resizes.length ?? 0;

    harness.sessions(['a']);
    await settle();

    // The neighbour is mounted and was nudged: a one-row dip, then a restore.
    const resizes = promoted()!.resizes.slice(before);
    expect(resizes.some(([, rows]) => rows === geometry.propose!.rows - 1)).toBe(true);
  });
});

describe('controller: first output around the attach reply', () => {
  it('writes output once when its event arrives after the reply that replays it', async () => {
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();
    harness.data('a', '<attach a>', ATTACH_EPOCH - 1);
    harness.data('a', 'LIVE');
    await settle();
    expect(harness.term('a')!.writes.join('')).toBe('<attach a>LIVE');
  });

  it('keeps output sent between the attach reply and the geometry reply', async () => {
    let replyGeometry!: () => void;
    window.condash.termGeometry = () =>
      new Promise((resolve) => (replyGeometry = () => resolve(null)));
    const harness = await createHarness();
    harness.sessions(['a']);
    harness.data('a', '<attach a>', ATTACH_EPOCH - 1);
    await settle();
    harness.data('a', 'BETWEEN');
    replyGeometry();
    await settle();
    expect(harness.term('a')!.writes.join('')).toBe('<attach a>BETWEEN');
  });
});

describe('controller: the fit never commits the clamp floor (O1)', () => {
  it('sends no 2×1 resize to the pty when the host is rendered but zero-height', async () => {
    const harness = await createHarness();
    // A rendered-but-unlaid-out host: `proposeDimensions` CLAMPS rather than
    // failing, so it answers with a perfectly finite 2×1.
    geometry.clientHeight = 0;
    geometry.propose = { cols: 2, rows: 1 };

    harness.sessions(['a']);
    await settle();

    expect(ptyResizes.filter(([, cols, rows]) => cols === 2 && rows === 1)).toEqual([]);
    // And the grid was left at the constructor default rather than committed to
    // the floor — which is what keeps the repaint enabled (`rows > 1`).
    expect(harness.term('a')!.rows).toBe(24);
  });

  it('fits normally once the host resolves a real box', async () => {
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();
    expect(harness.term('a')!.cols).toBe(200);
  });
});

describe('controller: bulk restore (F1 — one repaint, no demote mid-nudge)', () => {
  it('nudges once for a restore of several tabs, not once per tab', async () => {
    const harness = await createHarness();
    harness.sessions(['a', 'b', 'c']);
    await settle();

    // Only the tab the user lands on is repainted. Nudging each activation in
    // turn put a demote inside a live 160 ms hold, which serialized a
    // mid-repaint frame into a worker Terminal one row short — the garbled
    // hydrate this work exists to remove.
    const dips = mountedTerms.flatMap((m) =>
      m.term.resizes.filter(([, rows]) => rows === geometry.propose!.rows - 1),
    );
    expect(dips.length).toBe(1);
    expect(harness.term('c')!.resizes.some(([, rows]) => rows === 49)).toBe(true);
  });

  it('never seeds a worker Terminal at a nudged (one row short) height', async () => {
    const harness = await createHarness();
    harness.sessions(['a', 'b', 'c']);
    await settle();
    for (const [, seeded] of workerTerms) {
      expect(seeded.rows).not.toBe(geometry.propose!.rows - 1);
    }
  });
});

describe('controller: the reopening repaint (F2 — only on a real transition)', () => {
  it('does not repaint on an unrelated layout patch', async () => {
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();
    const before = harness.term('a')!.resizes.length;

    // A sidebar toggle / splitter commit / modal open: `layout` is reallocated,
    // so the effect re-runs, but the pane did not come into view.
    harness.touchLayout();
    await settle();

    expect(harness.term('a')!.resizes.slice(before)).toEqual([]);
  });

  it('repaints when the pane actually comes back into view', async () => {
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();
    harness.setOpen(false);
    await settle();
    const before = harness.term('a')!.resizes.length;

    harness.setOpen(true);
    await settle();

    expect(
      harness
        .term('a')!
        .resizes.slice(before)
        .some(([, rows]) => rows === 49),
    ).toBe(true);
  });
});

describe('controller: a manual Refresh is never swallowed (F4)', () => {
  it('runs after the in-flight hold instead of being dropped', async () => {
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();

    // Start a nudge and press Refresh while its 160 ms hold is still running.
    harness.controller.refreshSession('a');
    await vi.advanceTimersByTimeAsync(40);
    const during = harness.term('a')!.resizes.length;
    harness.controller.refreshSession('a');
    await settle();

    const after = harness.term('a')!.resizes.slice(during);
    // The user's request produced its own dip once the first hold ended.
    expect(after.some(([, rows]) => rows === 49)).toBe(true);
  });
});

describe('controller: a repaint never undoes a later choice', () => {
  it('ends on the last of two tabs chosen in the same task', async () => {
    const harness = await createHarness();
    harness.sessions(['a', 'b', 'c']);
    await settle();
    const writesBefore = harness.activeIdWrites.length;

    harness.controller.setActiveIn('left', 'a');
    harness.controller.setActiveIn('left', 'b');
    await settle();

    expect(harness.controller.activeIdIn('left')).toBe('b');
    // Each repaint used to select its own tab again, for ever.
    expect(harness.activeIdWrites.length - writesBefore).toBe(2);
  });

  it('drops a queued Refresh whose tab was left', async () => {
    const harness = await createHarness();
    harness.sessions(['a', 'b']);
    await settle();

    harness.controller.refreshSession('b');
    await vi.advanceTimersByTimeAsync(40);
    harness.controller.refreshSession('b');
    await vi.advanceTimersByTimeAsync(40);
    harness.controller.setActiveIn('left', 'a');
    await settle();

    expect(harness.controller.activeIdIn('left')).toBe('a');
  });
});

describe('controller: mid-transition output is never dropped (O4)', () => {
  it('keeps the bytes when the promote mount fails, and delivers them later', async () => {
    const harness = await createHarness();
    harness.sessions(['a', 'b']);
    await settle();
    expect(harness.controller.activeIdIn('left')).toBe('b');

    // Switch back to 'a'. Hold the worker's serialize so pty output can land
    // inside the promote window, then fail the mount: the snapshot is already
    // consumed out of the buffer, and the flush that follows finds no Terminal.
    const held = { release: (_snapshot?: string) => {} };
    heldSerialize = held;
    failMountFor = 'a';
    harness.controller.setActiveIn('left', 'a');
    await vi.advanceTimersByTimeAsync(20);
    harness.data('a', 'PRECIOUS');
    held.release();
    await settle();

    // The retry promote delivers BOTH — the snapshot the failed mount had
    // already consumed out of the buffer, and the chunk that landed mid-flight,
    // in that order. Nothing else can recover them: main keeps only a 64 KB pty
    // tail, so bytes dropped here are gone for good.
    const written = harness.term('a')!.writes.join('');
    expect(written).toContain('<snapshot a>');
    expect(written).toContain('PRECIOUS');
    expect(written.indexOf('<snapshot a>')).toBeLessThan(written.indexOf('PRECIOUS'));
  });
});

describe('controller: a hidden tab goes to the worker once its output is parsed', () => {
  /** 'b' has output to parse, and the user goes to 'a'. */
  const hideBusyTab = async (wait = 300) => {
    const harness = await createHarness();
    harness.sessions(['a', 'b']);
    await settle();
    unparsedOf.set('b', [{ data: 'QUEUED-1' }, { data: 'QUEUED-2' }]);
    harness.controller.setActiveIn('left', 'a');
    await settle(wait);
    return harness;
  };

  it('shows the other tab at once, and loses no output meanwhile', async () => {
    const harness = await hideBusyTab();
    expect(harness.term('a')!.disposed).toBe(false);
    expect(harness.display('a')).toBe('flex');
    expect(harness.display('b')).toBe('none');
    expect(workerTerms.has('b')).toBe(false);

    harness.data('b', 'MEANWHILE');
    parse('b');
    await settle(10);
    harness.data('b', 'LATER');
    await settle(10);
    expect(harness.term('b')!.writes.join('')).toBe('<attach b>MEANWHILE');
    expect(workerTerms.get('b')!.writes.join('')).toBe('<serialized b>LATER');
  });

  it('gives up after a second on the output of before, not on what came since', async () => {
    const harness = await hideBusyTab(900);
    harness.data('b', 'SINCE-1');
    harness.data('b', 'SINCE-2');
    parse('b', 3);
    await settle(200);
    expect(workerTerms.has('b')).toBe(false);
    parse('b', 3);
    await settle(10);
    expect(workerTerms.get('b')!.writes).toEqual(['<serialized b>SINCE-1SINCE-2']);
  });

  it('hands over only what is not parsed yet', async () => {
    const harness = await hideBusyTab(1100);
    harness.data('b', 'PARSED');
    harness.data('b', 'WAITING');
    parse('b', 1);
    await settle(10);
    expect(workerTerms.get('b')!.writes).toEqual(['<serialized b>WAITING']);
  });

  it('drops the pending step when the tab is shown again', async () => {
    const harness = await hideBusyTab();
    harness.controller.setActiveIn('left', 'b');
    await settle(300);
    parse('b');
    await settle(2000);
    expect(workerTerms.has('b')).toBe(false);
    expect(harness.term('b')!.disposed).toBe(false);
    expect(parseListeners.has('b')).toBe(false);
  });

  it('counts a new second when the tab is shown and hidden again', async () => {
    const harness = await hideBusyTab(600);
    harness.controller.setActiveIn('left', 'b');
    await settle(100);
    harness.controller.setActiveIn('left', 'a');
    await settle(600);
    parse('b', 1);
    await settle(10);
    expect(workerTerms.has('b')).toBe(false);
    await settle(600);
    parse('b', 1);
    await settle(10);
    expect(workerTerms.has('b')).toBe(true);
  });

  it('drops the pending step when the tab is closed', async () => {
    const harness = await hideBusyTab();
    harness.sessions(['a']);
    await settle(2000);
    expect(workerTerms.has('b')).toBe(false);
  });

  it('keeps the terminal of a tab whose image was still being decoded', async () => {
    const harness = await hideBusyTab();
    imageTabs.add('b');
    parse('b');
    await settle(2000);
    harness.data('b', 'LATER');
    expect(workerTerms.has('b')).toBe(false);
    expect(harness.term('b')!.writes.join('')).toBe('<attach b>LATER');
  });

  it('moves a kept terminal when its image is gone, with what is left to parse', async () => {
    const harness = await hideBusyTab();
    imageTabs.add('b');
    parse('b');
    await settle(2000);
    imageTabs.delete('b');
    harness.data('b', 'LEFT-1');
    harness.data('b', 'LEFT-2');
    parse('b', 2);
    await settle(10);
    expect(workerTerms.get('b')!.writes).toEqual(['<serialized b>LEFT-1LEFT-2']);
    expect(harness.term('b')!.disposed).toBe(true);
  });

  it('moves a kept terminal that has too much to parse', async () => {
    const harness = await hideBusyTab();
    imageTabs.add('b');
    parse('b');
    await settle(2000);
    harness.data('b', 'x'.repeat(1_900_000));
    parse('b', 1);
    await settle(10);
    expect(workerTerms.has('b')).toBe(false);
    harness.data('b', 'y'.repeat(200_000));
    parse('b', 2);
    await settle(10);
    expect(workerTerms.get('b')!.writes.join('')).toHaveLength(2_100_000 + 14);
  });
});

describe('controller: hydrate geometry composes with the widened repaint (#466 + #465)', () => {
  /** The steady state the two fixes have to agree about: the host fits to
   *  exactly the size the pty already has, so the hydrate is provably exact and
   *  the fit that follows is a no-op. */
  const atPtyGeometry = () => {
    ptyGeometry = { cols: 120, rows: 30 };
    geometry.propose = { cols: 120, rows: 30 };
  };

  it('builds a restored tab at the pty geometry, not at 80×24', async () => {
    // The merge hazard: `geometry` is an optional trailing argument, so losing it
    // at this call site compiles clean and silently puts the restore path back at
    // the 80×24 default — where an alternate-screen frame is mangled by
    // construction and no later fit can repair it.
    atPtyGeometry();
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();

    const mount = mountedTerms.find((m) => m.id === 'a')!;
    expect(mount.geometry).toEqual({ cols: 120, rows: 30 });
    expect(harness.term('a')!.cols).toBe(120);
  });

  it('does not nudge a restored frame that is already the pty screen', async () => {
    // Both fixes aimed at this path from opposite sides: this branch gives a
    // first activation its repaint, #466 proves the frame needs none. Nudging an
    // exact alternate-screen frame shears its bottom row, so the automatic
    // repaint must stand down.
    atPtyGeometry();
    bufferType = 'alternate';
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();

    expect(harness.term('a')!.resizes).toEqual([]);
    expect(ptyResizes).toEqual([]);
  });

  it('still nudges a restored frame whose geometry could not be proven', async () => {
    // No `termGeometry` (an older preload, or main not knowing): nothing is
    // provably exact, so the first-activation repaint this branch adds must
    // still run.
    ptyGeometry = null;
    bufferType = 'alternate';
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();

    expect(harness.term('a')!.resizes.some(([, rows]) => rows === 49)).toBe(true);
  });

  it('a manual Refresh nudges an exact frame anyway', async () => {
    // `allowExactSkip` is derived from `auto`, so the stand-down is for automatic
    // repaints only: the user pressing Refresh IS the signal that the screen is
    // wrong, whatever the geometry bookkeeping says.
    atPtyGeometry();
    bufferType = 'alternate';
    const harness = await createHarness();
    harness.sessions(['a']);
    await settle();
    expect(harness.term('a')!.resizes).toEqual([]);

    harness.controller.refreshSession('a');
    await settle();

    expect(harness.term('a')!.resizes.some(([, rows]) => rows === 29)).toBe(true);
  });
});

describe('controller: link-store wiring (focus mirror, prune, restart re-point)', () => {
  it('mirrors the focused session into the store and clears it on the last close', async () => {
    const harness = await createHarness();
    // Import AFTER createHarness: it resets the module graph so every harness
    // (and the store it wires to) is fresh — the import must share that
    // instance, not a pre-reset one.
    const { activeSession } = await import('../link-store');
    expect(activeSession()).toBeNull();

    harness.sessions(['a', 'b']);
    await settle();
    // The last inserted tab is the active one — the mirror follows it.
    expect(harness.controller.activeIdIn('left')).toBe('b');
    expect(activeSession()).toEqual({ sid: 'b', label: 'shell' });

    // Every session gone: the mirror clears (and prune drops the relations —
    // covered by the next test).
    harness.sessions([]);
    await settle();
    expect(activeSession()).toBeNull();
  });

  it('prunes every relation of a session that leaves the roster', async () => {
    const harness = await createHarness();
    const { linkProject, linkedTabsOf, linkedProjectsOf } = await import('../link-store');
    linkProject('slug-x', 'a', 'shell');

    harness.sessions(['a']);
    await settle();
    // The link survives the insert pass — 'a' is live.
    expect(linkedTabsOf('slug-x')).toEqual([{ sid: 'a', label: 'shell' }]);

    // 'a' closes: the end-of-reconcile prune drops the relation both ways.
    harness.sessions([]);
    await settle();
    expect(linkedTabsOf('slug-x')).toEqual([]);
    expect(linkedProjectsOf('a')).toEqual([]);
  });

  it('re-points every relation onto the new sid on a Restart', async () => {
    const harness = await createHarness();
    const { linkProject, linkedTabsOf, linkedProjectsOf } = await import('../link-store');
    linkProject('slug-x', 'a', 'shell');
    harness.sessions([{ id: 'a', exited: 1 }]);
    await settle();

    harness.controller.restartTab('a');
    await settle();

    // The fake termRestart resolves `{ id: 'a-reborn' }` — the restartTab
    // success path re-points the old sid's relations onto it.
    expect(linkedTabsOf('slug-x')).toEqual([{ sid: 'a-reborn', label: 'shell' }]);
    expect(linkedProjectsOf('a')).toEqual([]);
  });

  it('restart links survive a prune racing the repoint (broadcast beats the IPC reply)', async () => {
    const harness = await createHarness();
    const { linkProject, linkedTabsOf, linkedProjectsOf } = await import('../link-store');
    linkProject('slug-x', 'a', 'shell');
    harness.sessions([{ id: 'a', exited: 1 }]);
    await settle();

    // Hold the termRestart reply: main spawns the replacement and broadcasts
    // the replacement-only roster BEFORE answering the IPC.
    let release!: (value: { id: string }) => void;
    const held = new Promise<{ id: string }>((resolve) => {
      release = resolve;
    });
    (
      globalThis as unknown as {
        window: { condash: { termRestart: () => Promise<{ id: string }> } };
      }
    ).window.condash.termRestart = () => held;

    harness.controller.restartTab('a');
    await settle();
    // The replacement-only snapshot arrives while the reply is still held: the
    // old sid is gone from the roster, but its relations must NOT be pruned
    // yet — repointSid in the success path is what moves them.
    harness.sessions(['a-reborn']);
    await settle();
    expect(linkedTabsOf('slug-x')).toEqual([{ sid: 'a', label: 'shell' }]);

    release({ id: 'a-reborn' });
    await settle();
    expect(linkedTabsOf('slug-x')).toEqual([{ sid: 'a-reborn', label: 'shell' }]);
    expect(linkedProjectsOf('a')).toEqual([]);
  });

  it('a failed restart whose row was replaced clears the stranded relations', async () => {
    const harness = await createHarness();
    const { linkProject, linkedTabsOf, linkedProjectsOf } = await import('../link-store');
    linkProject('slug-x', 'a', 'shell');
    harness.sessions([{ id: 'a', exited: 1 }]);
    await settle();

    // Hold the reply, broadcast the replacement-only roster (so the old row is
    // replaced and its relations sit behind the restart protection), then let
    // the restart FAIL: the protection lifts with no repoint, and the cleanup
    // must drop the old sid's relations rather than strand them.
    let reject!: (reason: Error) => void;
    const held = new Promise<{ id: string }>((_resolve, rej) => {
      reject = rej;
    });
    (
      globalThis as unknown as {
        window: { condash: { termRestart: () => Promise<{ id: string }> } };
      }
    ).window.condash.termRestart = () => held;

    harness.controller.restartTab('a');
    await settle();
    harness.sessions(['a-reborn']);
    await settle();
    expect(linkedTabsOf('slug-x')).toEqual([{ sid: 'a', label: 'shell' }]);

    reject(new Error('respawn failed'));
    await settle();
    expect(linkedTabsOf('slug-x')).toEqual([]);
    expect(linkedProjectsOf('a')).toEqual([]);
  });
});
