/**
 * Lifecycle unit tests for `terminals.ts` (M8c): the spawn wiring and the kill
 * pipeline, driven through the same fake-pty / fake-webContents seam as
 * `terminals-attach.test.ts` (which owns the attach ↔ flow-control coverage).
 *
 * Covers what the extracted pure helpers + the attach seam don't:
 *   - spawn → `onData` fan-out into the rolling buffer and byte counter;
 *   - `onExit` ordering — the internals §4 pin that batched output is flushed to
 *     the renderer *before* the `termExit` push, and the exited row lingers until
 *     an explicit close;
 *   - the kill pipeline (§4): SIGTERM the group, a bounded grace, then SIGHUP and
 *     SIGKILL a still-alive group — with the PID-recycle guard skipping both when
 *     the original pty exited during the grace — plus `killAll` clearing the map.
 *
 * `process.kill` is mocked in the kill tests so no real signal ever leaves the
 * test; the fake pty pids are above Linux's max pid so the afterEach cleanup's
 * real `process.kill` can only ESRCH (never hit a live group). electron,
 * node-pty, the settings / login-shell / memory-scope reads, and — for the
 * conception path — the effective-config read and the sidecar file
 * writes are all mocked, so no Electron runtime or real pty is involved.
 */
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { WebContents } from 'electron';
import { BATCH_FLUSH_BYTES } from './terminal-flow';
import { EVENT_CHANNELS } from '../shared/ipc-channels';

interface FakePty {
  pid: number;
  onDataCb?: (data: string) => void;
  onExitCb?: (e: { exitCode: number; signal?: number }) => void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (e: { exitCode: number }) => void): void;
  write: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
}

const hoisted = vi.hoisted(() => {
  const spawned: FakePty[] = [];
  // Above Linux's absolute max pid (2^22) so a real `process.kill(-pid, …)` in
  // the afterEach cleanup can only ESRCH — never signal a live process group.
  let nextPid = 2_000_000_000;
  return { spawned, nextPid: () => nextPid++ };
});

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
// Only a `force_stop:` goes through it here: one that never ends.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(() => ({ unref: vi.fn(), on: vi.fn() })),
}));
vi.mock('node-pty', () => ({
  spawn: vi.fn(() => {
    const pty: FakePty = {
      pid: hoisted.nextPid(),
      onData(cb) {
        this.onDataCb = cb;
      },
      onExit(cb) {
        this.onExitCb = cb;
      },
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    hoisted.spawned.push(pty);
    return pty;
  }),
}));
vi.mock('./settings', () => ({
  readSettings: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => undefined),
}));
vi.mock('./shell-env', () => ({
  spawnEnv: vi.fn(async () => ({})),
  spawnPtyEnv: vi.fn(async () => ({ TERM: 'xterm-256color' })),
}));
vi.mock('./tab-scope', () => ({
  wrapWithMemoryScope: (program: string, argv: string[]) => ({ program, argv }),
  cgroupPathFor: () => undefined,
  readCgroupMemory: () => undefined,
  readCgroupMemoryEvents: () => undefined,
}));
vi.mock('./effective-config', () => ({
  getEffectiveConceptionConfig: vi.fn(async () => ({})),
}));
vi.mock('./file-transcript', () => ({
  sidecarTranscriptPath: vi.fn(() => '/fake/conception/.condash/transcripts/sid.ndjson'),
  readFileTranscript: vi.fn(() => ''),
}));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  readlink: vi.fn(async () => '/fake/live-cwd'),
}));
vi.mock('./terminal-document', () => ({
  resolveTerminalDocument: vi.fn(async () => ({ path: '/fake/conception/guide.md' })),
}));
vi.mock('./terminal-links', () => ({ findTerminalLinks: vi.fn(async () => []) }));
// Keep real fs everywhere except the two write ops a conception spawn/close
// performs (the sidecar mkdir + rm), which we neutralise.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, mkdirSync: vi.fn(), rmSync: vi.fn() };
});

import {
  attachTerminal,
  closeSession,
  getTerminalPrefs,
  killAll,
  listTerminalSessions,
  spawnTerminal,
  terminalDocument,
  terminalLinks,
  writeTerminal,
} from './terminals';
import { readSettings } from './settings';
import { spawnEnv } from './shell-env';
import { getEffectiveConceptionConfig } from './effective-config';
import { resolveTerminalDocument } from './terminal-document';
import { findTerminalLinks } from './terminal-links';

interface FakeWebContents {
  id: number;
  destroyed: boolean;
  crashed: boolean;
  isDestroyed(): boolean;
  isCrashed(): boolean;
  send: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
  removeListener: ReturnType<typeof vi.fn>;
}

let nextWcId = 1;
function makeWebContents(): FakeWebContents {
  return {
    id: nextWcId++,
    destroyed: false,
    crashed: false,
    isDestroyed() {
      return this.destroyed;
    },
    isCrashed() {
      return this.crashed;
    },
    send: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
  };
}

/** Spawn one 'my'-side session with no conception (no sidecar). */
async function spawnSession(wc: FakeWebContents): Promise<{ id: string; pty: FakePty }> {
  const { id } = await spawnTerminal(null, wc as unknown as WebContents, { side: 'my' });
  return { id, pty: hoisted.spawned[hoisted.spawned.length - 1] };
}

/** Spawn one 'my'-side session under a conception. */
async function spawnConceptionSession(wc: FakeWebContents): Promise<{ id: string; pty: FakePty }> {
  const { id } = await spawnTerminal('/fake/conception', wc as unknown as WebContents, {
    side: 'my',
  });
  return { id, pty: hoisted.spawned[hoisted.spawned.length - 1] };
}

/** The event channels `wc` received, in send order. */
function sentChannels(wc: FakeWebContents): string[] {
  return wc.send.mock.calls.map(([channel]) => channel as string);
}

let killSpy: MockInstance | null = null;

describe('terminal document session ownership', () => {
  it('requires the live owning sender and original conception', async () => {
    const owner = makeWebContents();
    const other = makeWebContents();
    const { id, pty } = await spawnConceptionSession(owner);
    await expect(
      terminalDocument(id, 'guide.md', other as unknown as WebContents, '/fake/conception'),
    ).rejects.toThrow('not active');
    await expect(
      terminalDocument(id, 'guide.md', owner as unknown as WebContents, '/other/conception'),
    ).rejects.toThrow('not active');
    await expect(
      terminalDocument('unknown', 'guide.md', owner as unknown as WebContents, '/fake/conception'),
    ).rejects.toThrow('not active');
    await expect(
      terminalDocument(id, 'guide.md', owner as unknown as WebContents, '/fake/conception'),
    ).resolves.toEqual({ path: '/fake/conception/guide.md' });
    expect(resolveTerminalDocument).toHaveBeenLastCalledWith(
      'guide.md',
      process.platform === 'linux'
        ? '/fake/live-cwd'
        : listTerminalSessions().find((session) => session.id === id)!.cwd,
      '/fake/conception',
    );
    pty.onExitCb!({ exitCode: 1 });
    await expect(
      terminalDocument(id, 'guide.md', owner as unknown as WebContents, '/fake/conception'),
    ).rejects.toThrow('not active');
  });
});

describe('terminal link lookup places', () => {
  it('come from the session, for its owner, and shrink when it ends or is elsewhere', async () => {
    const owner = makeWebContents();
    const { id, pty } = await spawnConceptionSession(owner);
    const find = (sender: FakeWebContents, conception: string) =>
      terminalLinks(id, 'a/b', ['slug'], sender as unknown as WebContents, conception, true);
    const cwd =
      process.platform === 'linux'
        ? '/fake/live-cwd'
        : listTerminalSessions().find((session) => session.id === id)!.cwd;
    const places = { cwd, conception: '/fake/conception', linkedSlugs: ['slug'] };

    expect(await find(makeWebContents(), '/fake/conception')).toEqual([]);
    expect(findTerminalLinks).not.toHaveBeenCalled();
    await find(owner, '/fake/conception');
    expect(findTerminalLinks).toHaveBeenLastCalledWith('a/b', places, true);
    await find(owner, '/other/conception');
    expect(findTerminalLinks).toHaveBeenLastCalledWith(
      'a/b',
      { ...places, conception: null },
      true,
    );
    pty.onExitCb!({ exitCode: 1 });
    await find(owner, '/fake/conception');
    expect(findTerminalLinks).toHaveBeenLastCalledWith('a/b', { ...places, cwd: null }, true);
  });
});

/** Spy `process.kill`: record every real signal with the pid it is for, a negative
 *  one for a process group, and send none. A probe (signal 0) is not recorded:
 *  `isGroupAlive` answers the one of the group, and `leaderProbe` the one of the
 *  leader's own pid, with the code of the error it throws. */
function mockProcessKill(): {
  signals: Array<[pid: number, signal: string]>;
  state: { isGroupAlive: boolean; leaderProbe: 'found' | 'ESRCH' | 'EPERM' };
} {
  const signals: Array<[pid: number, signal: string]> = [];
  const state: ReturnType<typeof mockProcessKill>['state'] = {
    isGroupAlive: true,
    leaderProbe: 'found',
  };
  killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (signal !== 0) {
      signals.push([pid, String(signal)]);
      return true;
    }
    const groupProbe = state.isGroupAlive ? 'found' : 'ESRCH';
    const answer = pid < 0 ? groupProbe : state.leaderProbe;
    if (answer !== 'found') throw Object.assign(new Error(answer), { code: answer });
    return true;
  });
  return { signals, state };
}

const platform = process.platform;

afterEach(async () => {
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  killSpy?.mockRestore();
  killSpy = null;
  // Clear any session this test left in the module-level map. Real process.kill
  // on the out-of-range fake pids only ESRCHes, so this can't signal anything.
  for (const pty of hoisted.spawned) pty.onExitCb?.({ exitCode: 0 });
  await killAll();
  hoisted.spawned.length = 0;
});

describe('terminals spawn wiring (M8c)', () => {
  it('fans onData out to the rolling buffer', async () => {
    const wc = makeWebContents();
    const { id, pty } = await spawnSession(wc);
    pty.onDataCb!('hello ');
    pty.onDataCb!('world');
    // The rolling buffer captured it — a fresh renderer replays it on re-attach.
    const attach = attachTerminal(id, makeWebContents() as unknown as WebContents);
    expect(attach?.output).toContain('hello world');
  });

  it('delivers batched output before the exit notification, with the exit code (§4)', async () => {
    const wc = makeWebContents();
    const { id, pty } = await spawnSession(wc);
    // Below BATCH_FLUSH_BYTES → held pending until a flush; none has run yet.
    pty.onDataCb!('final tail');
    expect(sentChannels(wc)).not.toContain(EVENT_CHANNELS.termData);

    pty.onExitCb!({ exitCode: 3 });
    const channels = sentChannels(wc);
    const dataIdx = channels.indexOf(EVENT_CHANNELS.termData);
    const exitIdx = channels.indexOf(EVENT_CHANNELS.termExit);
    expect(dataIdx).toBeGreaterThanOrEqual(0);
    expect(exitIdx).toBeGreaterThan(dataIdx);
    const exitPayload = wc.send.mock.calls.find(
      ([channel]) => channel === EVENT_CHANNELS.termExit,
    )?.[1];
    // The payload carries the death verdict alongside the raw code: a non-zero
    // exit is abnormal, so the renderer keeps the row instead of auto-closing.
    expect(exitPayload).toMatchObject({
      id,
      code: 3,
      abnormal: true,
      death: { kind: 'failed', exitCode: 3 },
    });
  });

  it('marks a clean exit as not abnormal so its tab still auto-closes', async () => {
    const wc = makeWebContents();
    const { id, pty } = await spawnSession(wc);
    pty.onExitCb!({ exitCode: 0 });
    const exitPayload = wc.send.mock.calls.find(
      ([channel]) => channel === EVENT_CHANNELS.termExit,
    )?.[1];
    expect(exitPayload).toMatchObject({ id, code: 0, abnormal: false, death: { kind: 'clean' } });
  });

  it('classifies a SIGKILLed session as killed rather than a clean exit', async () => {
    // The field failure this instrumentation exists for: node-pty reports
    // exitCode 0 for a SIGKILLed process, so before the signal was captured an
    // OOM kill was byte-identical to `exit 0` everywhere condash looked.
    const wc = makeWebContents();
    const { id, pty } = await spawnSession(wc);
    pty.onExitCb!({ exitCode: 0, signal: 9 });
    const exitPayload = wc.send.mock.calls.find(
      ([channel]) => channel === EVENT_CHANNELS.termExit,
    )?.[1];
    expect(exitPayload).toMatchObject({
      id,
      code: 0,
      abnormal: true,
      death: { kind: 'killed', signal: 9 },
    });
  });

  it('a burst past BATCH_FLUSH_BYTES flushes before exit and still orders termData ahead of termExit', async () => {
    const wc = makeWebContents();
    const { pty } = await spawnSession(wc);
    pty.onDataCb!('x'.repeat(BATCH_FLUSH_BYTES)); // flushes immediately (one termData)
    pty.onDataCb!('trailing'); // pending
    pty.onExitCb!({ exitCode: 0 });
    const channels = sentChannels(wc);
    // Two termData sends (the immediate burst + the flushed trailing bytes),
    // both before the single termExit.
    expect(channels.filter((c) => c === EVENT_CHANNELS.termData).length).toBe(2);
    expect(channels.lastIndexOf(EVENT_CHANNELS.termData)).toBeLessThan(
      channels.indexOf(EVENT_CHANNELS.termExit),
    );
  });

  it('keeps the exited session row (with its code) until an explicit close', async () => {
    const wc = makeWebContents();
    const { id, pty } = await spawnSession(wc);
    pty.onExitCb!({ exitCode: 0 });
    const row = listTerminalSessions().find((s) => s.id === id);
    expect(row?.exited).toBe(0);
    // The pty is nulled on exit — a later write is a no-op, not a throw.
    writeTerminal(id, 'ignored');
    expect(pty.write).not.toHaveBeenCalled();

    await closeSession(id);
    expect(listTerminalSessions().find((s) => s.id === id)).toBeUndefined();
  });

  it('getTerminalPrefs returns settings.terminal directly and ignores effective config (M14)', async () => {
    const settingsTerminal = { shell: '/bin/zsh', scrollback: 10000 };
    vi.mocked(getEffectiveConceptionConfig).mockClear();
    vi.mocked(readSettings).mockResolvedValueOnce({
      lastConceptionPath: '/fake/conception',
      terminal: settingsTerminal,
    } as unknown as Awaited<ReturnType<typeof readSettings>>);
    vi.mocked(getEffectiveConceptionConfig).mockResolvedValueOnce({
      terminal: { shell: '/bin/override', scrollback: 1 },
    } as unknown as Awaited<ReturnType<typeof getEffectiveConceptionConfig>>);
    const prefs = await getTerminalPrefs();
    expect(prefs).toBe(settingsTerminal);
    expect(getEffectiveConceptionConfig).not.toHaveBeenCalled();
  });
});

describe('terminals kill pipeline (M8c, §4)', () => {
  it('SIGTERMs the group, hangs it up after the grace, then SIGKILLs it', async () => {
    vi.useFakeTimers();
    const { id, pty } = await spawnSession(makeWebContents());
    const { signals } = mockProcessKill();

    const stop = closeSession(id);
    // SIGTERM alone: with a SIGHUP beside it, a program that handles only the
    // SIGTERM would end before its clean shutdown.
    await vi.advanceTimersByTimeAsync(499);
    expect(signals).toEqual([[-pty.pid, 'SIGTERM']]);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals.slice(1)).toEqual([[-pty.pid, 'SIGHUP']]);
    await vi.advanceTimersByTimeAsync(99);
    expect(signals).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals.slice(2)).toEqual([[-pty.pid, 'SIGKILL']]);
    // The wait for an exit that is never reported.
    await vi.advanceTimersByTimeAsync(500);
    await stop;

    expect(signals).toHaveLength(3);
    expect(listTerminalSessions().find((s) => s.id === id)).toBeUndefined();
  });

  it('sends nothing more to a group that ended during the grace', async () => {
    vi.useFakeTimers();
    const { id, pty } = await spawnSession(makeWebContents());
    const { signals, state } = mockProcessKill();

    const stop = closeSession(id);
    await vi.advanceTimersByTimeAsync(300);
    state.isGroupAlive = false;
    state.leaderProbe = 'ESRCH';
    pty.onExitCb!({ exitCode: 0 });
    await vi.advanceTimersByTimeAsync(200);
    await stop;

    expect(signals).toEqual([[-pty.pid, 'SIGTERM']]);
  });

  it('does not SIGKILL a group that ended at the SIGHUP', async () => {
    vi.useFakeTimers();
    const { id, pty } = await spawnSession(makeWebContents());
    const { signals, state } = mockProcessKill();

    const stop = closeSession(id);
    await vi.advanceTimersByTimeAsync(550);
    state.isGroupAlive = false;
    state.leaderProbe = 'ESRCH';
    pty.onExitCb!({ exitCode: 0, signal: 1 });
    await vi.advanceTimersByTimeAsync(50);
    await stop;

    expect(signals).toEqual([
      [-pty.pid, 'SIGTERM'],
      [-pty.pid, 'SIGHUP'],
    ]);
  });

  it.each(['found', 'EPERM'] as const)(
    'sends nothing more when a process has the pid of the ended leader again (probe: %s)',
    async (leaderProbe) => {
      vi.useFakeTimers();
      const { id, pty } = await spawnSession(makeWebContents());
      const { signals, state } = mockProcessKill();
      // EPERM: the process belongs to another user.
      state.leaderProbe = leaderProbe;

      const stop = closeSession(id);
      // The pid was recycled during the grace, so the group is a foreign one.
      pty.onExitCb!({ exitCode: 0 });
      await vi.advanceTimersByTimeAsync(500);
      await stop;

      expect(signals).toEqual([[-pty.pid, 'SIGTERM']]);
    },
  );

  it('hangs up and SIGKILLs what a leader that ended during the grace left in its group', async () => {
    vi.useFakeTimers();
    const { id, pty } = await spawnSession(makeWebContents());
    const { signals, state } = mockProcessKill();

    const stop = closeSession(id);
    // The leader ends at the SIGTERM. A child that ignores it keeps the group
    // alive, and so no process can have the pid of the leader.
    pty.onExitCb!({ exitCode: 0 });
    state.leaderProbe = 'ESRCH';
    await vi.advanceTimersByTimeAsync(600);
    await stop;

    expect(signals).toEqual([
      [-pty.pid, 'SIGTERM'],
      [-pty.pid, 'SIGHUP'],
      [-pty.pid, 'SIGKILL'],
    ]);
  });

  it('sends no signal on Windows, and ends the pty after the grace', async () => {
    vi.useFakeTimers();
    const { id, pty } = await spawnSession(makeWebContents());
    const { signals } = mockProcessKill();
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

    const stop = closeSession(id);
    expect(pty.kill.mock.calls).toEqual([[]]);
    // No SIGHUP, and so no wait after it.
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.kill.mock.calls).toEqual([[], []]);
    await vi.advanceTimersByTimeAsync(500);
    await stop;

    expect(signals).toEqual([]);
  });

  it('skips the grace entirely when the group is already gone after SIGTERM', async () => {
    const { id, pty } = await spawnSession(makeWebContents());
    const { signals, state } = mockProcessKill();
    state.isGroupAlive = false;

    const stop = closeSession(id);
    pty.onExitCb!({ exitCode: 0 });
    await stop;

    expect(signals).toEqual([[-pty.pid, 'SIGTERM']]);
    expect(listTerminalSessions().find((s) => s.id === id)).toBeUndefined();
  });

  it('killAll joins a stop under way, and waits for the exit to be reported', async () => {
    vi.useFakeTimers();
    const { id, pty } = await spawnSession(makeWebContents());
    const { signals } = mockProcessKill();

    const stop = closeSession(id);
    await vi.advanceTimersByTimeAsync(200);
    let hasQuit = false;
    const quit = killAll().then(() => (hasQuit = true));
    // The SIGKILL came at 600 ms, but node-pty has not reported the exit yet.
    await vi.advanceTimersByTimeAsync(500);
    expect(signals).toContainEqual([-pty.pid, 'SIGKILL']);
    expect(hasQuit).toBe(false);
    pty.onExitCb!({ exitCode: 0 });
    await Promise.all([stop, quit]);

    expect(signals.map(([, signal]) => signal)).toEqual(['SIGTERM', 'SIGHUP', 'SIGKILL']);
    expect(listTerminalSessions()).toEqual([]);
  });

  /** Start the run of a repository whose `force_stop:` never ends. */
  async function spawnRunWithHangingForceStop(): Promise<void> {
    // The answer that the prefs test queued was never asked for.
    vi.mocked(getEffectiveConceptionConfig).mockReset().mockResolvedValue({});
    vi.mocked(getEffectiveConceptionConfig).mockResolvedValueOnce({
      repositories: [{ name: 'app', run: 'serve', force_stop: 'hang' }],
    } as unknown as Awaited<ReturnType<typeof getEffectiveConceptionConfig>>);
    const wc = makeWebContents() as unknown as WebContents;
    await spawnTerminal('/fake/conception', wc, { side: 'code', repo: 'app' });
  }

  it('killAll waits for a slow force_stop, then for the SIGKILL after it', async () => {
    await spawnRunWithHangingForceStop();
    const { signals } = mockProcessKill();
    const sent = (): string[] => signals.map(([, signal]) => signal);
    vi.useFakeTimers();
    let hasQuit = false;
    const quit = killAll().then(() => (hasQuit = true));
    // The limit of a force_stop, then the grace.
    await vi.advanceTimersByTimeAsync(3499);
    expect(sent()).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toEqual(['SIGTERM', 'SIGHUP']);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent()).toEqual(['SIGTERM', 'SIGHUP', 'SIGKILL']);
    expect(hasQuit).toBe(false);
    // The wait for an exit that is never reported.
    await vi.advanceTimersByTimeAsync(500);
    await quit;
    expect(listTerminalSessions()).toEqual([]);
  });

  it('killAll gives up on a stop that does not end', async () => {
    await spawnRunWithHangingForceStop();
    let endForceStopStart!: (env: NodeJS.ProcessEnv) => void;
    vi.mocked(spawnEnv).mockReturnValueOnce(
      new Promise((resolve) => (endForceStopStart = resolve)),
    );
    mockProcessKill();
    vi.useFakeTimers();
    let hasQuit = false;
    const quit = killAll().then(() => (hasQuit = true));
    await vi.advanceTimersByTimeAsync(4599);
    expect(hasQuit).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await quit;
    // The stop itself ends later.
    endForceStopStart({});
    await vi.advanceTimersByTimeAsync(4100);
    expect(listTerminalSessions()).toEqual([]);
  });

  it('killAll SIGTERMs every session and clears the map', async () => {
    const wc = makeWebContents();
    const a = await spawnSession(wc);
    const b = await spawnSession(wc);
    const { signals, state } = mockProcessKill();
    state.isGroupAlive = false; // fast path — no grace, no SIGKILL

    const stop = killAll();
    for (const { pty } of [a, b]) pty.onExitCb!({ exitCode: 0 });
    await stop;

    expect(signals).toEqual([
      [-a.pty.pid, 'SIGTERM'],
      [-b.pty.pid, 'SIGTERM'],
    ]);
    expect(listTerminalSessions().filter((s) => s.id === a.id || s.id === b.id)).toHaveLength(0);
  });
});
