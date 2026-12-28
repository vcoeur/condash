#!/usr/bin/env node
// Stage a controlled multi-tab terminal output flood and capture what it costs.
//
// The 2026-07-21 performance audit derived exact complexity for every stage of
// the terminal byte path but measured no constants, so it could not say which
// stage dominates wall-clock, whether the 12 ms flush timer actually fires at
// 12 ms under load, whether the pty ever genuinely pauses, or how much of the
// perceived lag is GC. This harness produces those numbers.
//
// Complements scripts/perf-baseline.mjs: that one samples CPU across idle and
// interaction windows on a resting app; this one drives N tabs at a known byte
// rate and reads the in-app perf counters (src/main/perf-log.ts) back out.
//
// GC is measured, not assumed: --trace-gc is on by default because major-GC
// pauses present exactly as the reported lag while being invisible to every
// counter the app records itself. Turning it off is an explicit choice.
//
// ## Isolation
//
// The harness runs against a THROWAWAY user-data dir and a THROWAWAY conception,
// both under /tmp, and asserts that isolation at runtime before applying any
// load. This is not tidiness — an earlier version drove the user's real app
// state and did real damage:
//
//   - it changed the user's own settings.json (`perf.enabled` among them) and
//     never restored it;
//   - it appended to the same `.condash/perf/<day>.jsonl` the user's own running
//     instance was writing, silently mixing two instances' records.
//
// Isolation removes that entire class, and removes the need for a restore path
// that a Ctrl-C would skip anyway.
//
// ## Memory safety
//
// N tabs at MemoryMax=8G each is 8N GB of nominal headroom, and the documented
// field failure is systemd-oomd killing at MemoryHigh under whole-machine PSI
// pressure — which per-tab caps by construction do not prevent. So the harness
// checks actual available memory before spawning and refuses to run a load it
// estimates the machine cannot absorb. --force overrides, deliberately loudly.
//
// ## The load
//
// Worst-case saturation, to stress the byte path. At the default --rate 512k:
//   chunk = round(512·1024 / 64) = 8192 raw bytes, base64 → 4·ceil(8192/3)
//     = 10924 chars, `tr -d` joins them into ONE line, `echo` adds a newline
//   10925 B/chunk × 64 chunks/s = 699 200 B/s ≈ 683 KB/s per tab
// Nothing a real program writes looks like this: read the results as an upper
// bound, not as a portrait of a typical tab.
//
// ## Renderer CPU profile (--renderer-profile)
//
// Everything above measures the MAIN process: the in-app perf counters
// and GC. Three of the 2026-07-21 audit's highest-ranked findings are
// RENDERER-side and were completely unmeasured — F6 (Code-pane run rows
// never demote, so N previously-expanded rows = N ANSI parsers on the UI
// thread), F7 (one shared Web Worker for every hidden tab; a tab-switch awaits
// `worker.serialize` behind a 10 s watchdog), F8 (the renderer main thread copies
// every hidden tab's bytes twice — IPC structured-clone deserialize on
// `onTermData`, then a second structured-clone serialize into the worker's
// `postMessage`). Audit note 04 named the missing experiment outright: "a
// renderer performance trace under a synthetic multi-tab output flood" to settle
// "which stage dominates wall-clock — OSC scan vs structured clone vs xterm
// parse". `--renderer-profile` is that experiment.
//
// It is a FLAG on this script, not a sibling, on purpose (decided 2026-07-23).
// The one property this harness exists to guarantee is isolation — an earlier
// version drove the user's real app state and did real damage (see ## Isolation),
// and that whole class was closed by asserting isolation at runtime. A sibling
// script would have had to re-derive or import the sandbox, the launch env, the
// two runtime assertions, the memory guard and the tab ceiling; a flag reuses
// every one of them literally in place, so there is exactly one launch path and
// it cannot drift. The renderer trace is a small, opt-in insertion inside
// `runWindow` (attach a CDP Profiler around the existing flood, write the
// `.cpuprofile`), and the assert-don't-assume posture the rest of the file has is
// extended to it: a profile with no samples, or one whose samples are all
// synthetic `(idle)`/`(program)`, means the profiler never attached to the busy
// renderer, and the run says so loudly rather than reporting a clean-looking
// empty trace (exactly the failure `--trace-gc` hid for weeks).
//
// What the flood reaches, and what it does not:
//   - F7/F8 ARE reached. In the sandbox the default layout has the terminal pane
//     open on the terminal view, so spawning N `my`-side tabs leaves ONE visible
//     DOM Terminal and demotes the other N-1 into the shared worker (a demote
//     REMOVES the tab's DOM element, so `document.querySelectorAll('.xterm')`
//     collapsing to 1 is the runtime proof that N-1 tabs are worker-owned — the
//     harness asserts it). Every hidden tab's flood bytes then travel the F8
//     double-copy path on the renderer main thread, and the harness also drives a
//     few tab switches so the F7 serialize/hydrate round-trip is in the trace.
//   - F6 is NOT reached and is deliberately scoped out. Code-pane run rows need a
//     code-SIDE session started from a repo's Run button (real repo, real
//     worktree, real `make run`), which the flood — all `my`-side terminal tabs —
//     has no path to stage. Faking it would measure a different thing; the trace
//     covers the hidden-tab worker + double-copy path (F7/F8), which the terminal
//     flood does reach, and F6 is left for a harness that can stage a code run.
//
// The CDP Profiler attaches to the PAGE's main execution context, so it measures
// the renderer MAIN thread only — which is precisely where F8's double copy and
// the visible tab's ANSI parse run. The worker thread's own parse of the hidden
// tabs is a SEPARATE context this page profile does not see (and is not what F8
// claims): F8 is about the main-thread copy cost, and that is what this settles.
//
// Output:
//   /tmp/perf-load/perf.jsonl           per-window counter records
//   /tmp/perf-load/gc.log               raw --trace-gc output
//   /tmp/perf-load/renderer.cpuprofile  --renderer-profile only
//   /tmp/perf-load/summary.json         totals of the run
//
// Analyse a written .cpuprofile with `scripts/analyze-cpuprofile.mjs`, which
// aggregates self-time by function and ranks the top consumers.
//
// Usage:
//   node scripts/perf-load.mjs --tabs 8 --rate 512k --duration 60s
//   node scripts/perf-load.mjs --renderer-profile --tabs 8 --duration 45s
//
//   --rate                 per-tab byte rate, before base64 (default 512k).
//   --renderer-profile     attach a CDP CPU Profiler to the renderer main thread
//                          for the flood window and write a .cpuprofile. Opt-in.
//   --profiler-interval    CDP sampling interval in microseconds (default 250 —
//                          finer than V8's 1000 default so the OSC/clone/parse
//                          split resolves, coarse enough that the sampler is not
//                          itself a load under machine contention).

import { _electron as electron } from 'playwright';
import { createWriteStream, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { freemem, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const OUT_DIR = '/tmp/perf-load';

/** Refuse to spawn more than this without --force. Not a technical limit — a
 *  speed bump in front of a load that can take the whole session down. */
const MAX_TABS_UNFORCED = 12;
/** Rough per-tab working set (shell + flood pipeline + the app's buffers). Used
 *  only to compare a planned run against free memory. */
const EST_TAB_BYTES = 96 * 1024 * 1024;
/** Never plan a run that would leave the machine below this. */
const RESERVE_BYTES = 2 * 1024 ** 3;
/** One --trace-gc record, e.g.
 *  `[123:0x…]   842 ms: Scavenge 12.3 (18.0) -> 9.1 (18.0) MB, 1.20 / 0.00 ms`.
 *  Matched on the collector name after the timestamp so Electron's own stdout
 *  chatter is not counted as GC evidence. */
const GC_RECORD = /\bms:\s+(Scavenge|Mark-Compact|Mark-sweep|Minor|Incremental)/;

/** Chunks per second the flood emits. 64 approximates a chatty agent. Shared
 *  by `floodCommand` and `effectiveRate`, which must agree on it. */
const FLOOD_CHUNKS_PER_SEC = 64;

/** Default per-tab byte rate, before base64. */
const DEFAULT_RATE_BYTES_PER_SEC = 512 * 1024;

/** Default CDP CPU-profile sampling interval, microseconds. Finer than V8's
 *  1000 default so the OSC-scan / structured-clone / xterm-parse split the audit
 *  asked about resolves into distinct frames rather than blurring into one
 *  sample; still coarse enough that the sampler's own wakeups are not a material
 *  load on a machine already under contention (this run is launched at ~6 load).
 *  Overridable with --profiler-interval. */
const DEFAULT_PROFILER_INTERVAL_US = 250;

/** Tab switches to drive across the profiled flood window, so the F7
 *  serialize/hydrate round-trip (promote pulls `worker.serialize`, demote runs
 *  the main-thread SerializeAddon) lands in the trace rather than only the steady
 *  F8 double-copy. Kept small: the point is to SAMPLE the switch path under a
 *  saturated worker, not to benchmark switching. */
const RENDERER_PROFILE_TAB_SWITCHES = 6;

/** Below this fraction of non-synthetic samples the renderer was effectively idle
 *  for the whole trace, which means the Profiler never attached to the busy page
 *  (or the flood never reached it). Treated as a hard failure — a clean-looking
 *  empty profile is the exact class of silent hole `--trace-gc` hid for weeks. */
const PROFILE_BUSY_FLOOR = 0.05;

/** Smallest rate that still produces a load. Below this the flood's `head -c`
 *  goes to 1 byte whatever the rate, so the run would not be the one asked for.
 *  Reject rather than clamp: a typo'd
 *  rate is a mistake to surface, not a load to invent. */
const MIN_RATE_BYTES_PER_SEC = 64;

/** Parse `512k` / `2M` / `1024` into bytes per second. */
function parseRate(text) {
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM]?)$/.exec(text);
  if (!match) throw new Error(`Bad --rate '${text}' (expected e.g. 512k, 2M, 4096)`);
  const mult = { k: 1024, K: 1024, m: 1024 ** 2, M: 1024 ** 2, '': 1 }[match[2]];
  const rate = Math.round(Number(match[1]) * mult);
  if (rate < MIN_RATE_BYTES_PER_SEC) {
    throw new Error(
      `--rate '${text}' resolves to ${rate} B/s, below the ${MIN_RATE_BYTES_PER_SEC} B/s floor. ` +
        `A rate this low emits no measurable load.`,
    );
  }
  return rate;
}

/** Parse `60s` / `2m` / `90` into milliseconds. */
function parseDuration(text) {
  const match = /^(\d+(?:\.\d+)?)\s*([smSM]?)$/.exec(text);
  if (!match) throw new Error(`Bad --duration '${text}' (expected e.g. 60s, 2m)`);
  const mult = { s: 1000, S: 1000, m: 60_000, M: 60_000, '': 1000 }[match[2]];
  return Math.round(Number(match[1]) * mult);
}

function parseArgs(argv) {
  const args = {
    tabs: 8,
    rate: DEFAULT_RATE_BYTES_PER_SEC,
    durationMs: parseDuration('60s'),
    traceGc: true,
    force: false,
    rendererProfile: false,
    profilerIntervalUs: DEFAULT_PROFILER_INTERVAL_US,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    switch (flag) {
      case '--tabs':
        args.tabs = Number.parseInt(value, 10);
        i++;
        break;
      case '--rate':
        args.rate = parseRate(value);
        i++;
        break;
      case '--duration':
        args.durationMs = parseDuration(value);
        i++;
        break;
      case '--no-trace-gc':
        args.traceGc = false;
        break;
      case '--renderer-profile':
        args.rendererProfile = true;
        break;
      case '--profiler-interval':
        args.profilerIntervalUs = Number.parseInt(value, 10);
        i++;
        break;
      case '--force':
        args.force = true;
        break;
      default:
        // A bare word is rejected too: ignored, it would silently run the default load.
        throw new Error(
          flag.startsWith('--')
            ? `Unknown flag ${flag}`
            : `Unexpected argument '${flag}' — every option is a flag`,
        );
    }
  }
  if (!Number.isInteger(args.tabs) || args.tabs < 1) throw new Error('--tabs must be a positive int');
  if (args.rendererProfile && (!Number.isInteger(args.profilerIntervalUs) || args.profilerIntervalUs < 1)) {
    throw new Error('--profiler-interval must be a positive integer number of microseconds');
  }
  return args;
}

/** Available memory (bytes). Prefers MemAvailable, which unlike `freemem()`
 *  accounts for reclaimable page cache and is what the kernel itself uses to
 *  decide whether an allocation can be satisfied. */
async function availableBytes() {
  try {
    const meminfo = await readFile('/proc/meminfo', 'utf8');
    const match = /^MemAvailable:\s+(\d+) kB$/m.exec(meminfo);
    if (match) return Number(match[1]) * 1024;
  } catch {
    /* not Linux, or /proc unavailable — fall back */
  }
  return freemem();
}

/**
 * Refuse a run the machine plausibly cannot absorb.
 *
 * The audit documented this exact machine dying to memory pressure with five
 * agent tabs live, and the project notes flagged that staging an 8-tab flood
 * risked reproducing the very condition under study. A harness that can take the
 * user's session down is not a measuring instrument.
 */
async function assertMemorySafe({ tabs, force }) {
  const available = await availableBytes();
  const needed = tabs * EST_TAB_BYTES + RESERVE_BYTES;
  const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)}G`;
  console.log(
    `[perf-load] memory: ${gb(available)} available of ${gb(totalmem())}, ` +
      `plan needs ~${gb(needed)} for ${tabs} tabs`,
  );

  const problems = [];
  if (tabs > MAX_TABS_UNFORCED) problems.push(`--tabs ${tabs} exceeds the ${MAX_TABS_UNFORCED}-tab ceiling`);
  if (needed > available) problems.push(`plan needs ~${gb(needed)} but only ${gb(available)} is available`);
  if (problems.length === 0) return;

  const detail = problems.join('; ');
  if (!force) {
    throw new Error(
      `refusing to run: ${detail}.\n` +
        `  This machine's documented failure mode is systemd-oomd killing tabs at MemoryHigh under\n` +
        `  whole-machine pressure — which per-tab caps do NOT prevent. Close some tabs, lower --tabs,\n` +
        `  or pass --force if you accept the risk of losing the session.`,
    );
  }
  console.warn(`[perf-load] WARNING: ${detail} — proceeding because --force was given.`);
}

/**
 * A shell one-liner that emits `rate` bytes/second in small chunks until killed.
 *
 * Deliberately many small writes rather than a few big ones: the per-chunk costs
 * (the OSC scan, the flow controller's batching decision) are what the audit
 * ranked, and a handful of huge writes would amortise exactly the thing being
 * measured. 64 chunks/second approximates a chatty agent.
 *
 * KNOWN LIMITATION — process creation. Each iteration forks `head`, `base64`,
 * `tr` and `sleep`, so the default 8 tabs drive ~2000 process creations/second.
 * A meaningful share of the load is therefore process creation rather than the
 * terminal byte path under study: constants read off a run are upper bounds.
 */
function floodCommand(rate) {
  const chunkBytes = Math.max(1, Math.round(rate / FLOOD_CHUNKS_PER_SEC));
  // `head -c` from /dev/urandom then base64 keeps the bytes printable, so xterm
  // parses real text rather than discarding control junk.
  return (
    `while true; do head -c ${chunkBytes} /dev/urandom | base64 | tr -d '\\n'; echo; ` +
    `sleep ${(1 / FLOOD_CHUNKS_PER_SEC).toFixed(4)}; done`
  );
}

/** Bytes/second the command would emit for a requested `rate` if every sleep
 *  were the only thing costing time — a NOMINAL CEILING, not a measurement.
 *
 *  `floodCommand` sizes its `head -c` in RAW bytes and then base64-encodes them,
 *  which expands 3 bytes to 4, plus a newline per chunk. Reporting the requested
 *  rate therefore understated the real load by about a third and gave the
 *  operator a wrong mental model of how hard the machine was being hit.
 *
 *  But it is a ceiling: emitting a chunk and forking four processes for it takes
 *  wall-clock the fixed
 *  `sleep` never subtracts, so the loop's real period is longer than its sleep.
 *  Measured 2026-07-23, a flood run printing a 682.8 KB/s ceiling delivered
 *  566 KB/s — 17 % low, which is the documented fork overhead showing up exactly
 *  where the arithmetic says it cannot. So this is labelled "nominal" wherever
 *  it is printed, and `summarise` checks the bytes the app actually counted
 *  against it. */
function effectiveRate(rate) {
  const chunkBytes = Math.max(1, Math.round(rate / FLOOD_CHUNKS_PER_SEC));
  return (Math.ceil(chunkBytes / 3) * 4 + 1) * FLOOD_CHUNKS_PER_SEC;
}

/**
 * Create the throwaway user-data dir + conception this run drives.
 *
 * Both live under /tmp and are removed afterwards. Nothing the harness does
 * reaches the user's real `~/.config/condash` or their conception — no settings
 * to restore, no logs to evict, no perf JSONL shared with a live instance.
 */
async function makeSandbox() {
  const root = await mkdtemp(join(tmpdir(), 'condash-perf-sandbox-'));
  const userDataDir = join(root, 'user-data');
  const conceptionPath = join(root, 'conception');
  // A conception is just a directory with these two trees; the harness only
  // needs somewhere for `.condash/` to land.
  await mkdir(userDataDir, { recursive: true });
  await mkdir(join(conceptionPath, 'projects'), { recursive: true });
  await mkdir(join(conceptionPath, 'knowledge'), { recursive: true });
  return { root, userDataDir, conceptionPath };
}

/** Run one load window end to end and return its perf records. */
/**
 * Warn when `src/` is newer than the bundles the run is about to measure.
 *
 * Existence is not currency, and the gap is not theoretical: on 2026-07-22 a
 * reading was taken against a `dist-electron/` seven weeks older than the tree,
 * so the run measured old code while reporting the current version back. The
 * preflight above would have passed it, and so would the renderer assertion — a
 * stale bundle mounts perfectly well.
 *
 * A warning rather than a throw: editing a source comment after building makes
 * the tree newer without changing what runs, and refusing to measure over that
 * would be worse than saying so. Naming the delta is what makes it actionable —
 * "42 days" reads very differently from "20 seconds".
 */
async function warnIfBuildStale(entries) {
  const newestSource = await newestMtime(join(repoRoot, 'src'));
  if (newestSource === 0) return;
  let oldestBundle = Infinity;
  for (const entry of entries) {
    oldestBundle = Math.min(oldestBundle, (await stat(entry)).mtimeMs);
  }
  if (newestSource <= oldestBundle) return;
  const staleMs = newestSource - oldestBundle;
  const age =
    staleMs > 86_400_000
      ? `${(staleMs / 86_400_000).toFixed(1)} days`
      : `${(staleMs / 60_000).toFixed(1)} min`;
  console.warn(
    `[perf-load] WARNING: src/ is ${age} newer than the built bundles. This run measures the ` +
      `BUILD, not the working tree — re-run \`npm run build\` unless that is what you want.`,
  );
}

/** Newest mtime under `dir`, recursively. 0 when the tree is unreadable. */
async function newestMtime(dir) {
  let newest = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestMtime(path));
    } else if (entry.isFile()) {
      newest = Math.max(newest, (await stat(path)).mtimeMs);
    }
  }
  return newest;
}

/**
 * Aggregate a CDP CPU profile into self-time by function, plus the synthetic-vs-
 * busy split that proves the profiler saw a running renderer.
 *
 * Self-time is the time a function spent on TOP of the stack: each entry in
 * `profile.samples` names the node then executing and `profile.timeDeltas[i]`
 * (microseconds) is how long until the next sample, so summing timeDeltas per top
 * node and grouping by its callFrame gives self-time per function — the same
 * reduction Chrome DevTools' "Self time" column performs. V8 folds non-JS time
 * into synthetic nodes: `(idle)` (thread parked), `(program)` (VM work not
 * attributed to a JS frame — where native structured-clone / postMessage cost
 * tends to land), `(garbage collector)`, `(root)`. If those are essentially the
 * whole trace, the profiler attached but the renderer never ran the flood.
 *
 * @param profile the `Profiler.stop` payload.
 * @returns sample count, wall/busy ms, busy fraction, and functions ranked by
 *   self-time (descending).
 */
function summariseCpuProfile(profile) {
  const nodeById = new Map();
  for (const node of profile.nodes) nodeById.set(node.id, node);
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  const synthetic = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);
  const selfByKey = new Map();
  let totalUs = 0;
  let syntheticUs = 0;
  for (let i = 0; i < samples.length; i++) {
    const node = nodeById.get(samples[i]);
    if (!node) continue;
    // The first delta is the gap from profile start to the first sample (dead
    // time before tracing began); clamp negatives a paused VM can emit.
    const us = Math.max(0, deltas[i] ?? 0);
    totalUs += us;
    const name = node.callFrame.functionName || '(anonymous)';
    if (synthetic.has(name)) {
      syntheticUs += us;
      continue;
    }
    const url = node.callFrame.url || '(native)';
    const key = `${name}\x00${url}:${node.callFrame.lineNumber}`;
    const entry = selfByKey.get(key);
    if (entry) entry.selfUs += us;
    else selfByKey.set(key, { name, url, line: node.callFrame.lineNumber, selfUs: us });
  }
  const ranked = [...selfByKey.values()].sort((a, b) => b.selfUs - a.selfUs);
  const busyUs = totalUs - syntheticUs;
  return {
    samples: samples.length,
    wallMs: totalUs / 1000,
    busyMs: busyUs / 1000,
    busyFraction: totalUs > 0 ? busyUs / totalUs : 0,
    ranked,
  };
}

/**
 * Wait out the flood window, clicking through tabs at even intervals so the F7
 * promote (a hidden tab's `worker.serialize` round-trip) and its paired demote
 * (the previous active tab's main-thread SerializeAddon) are sampled, not just
 * the steady F8 double copy. Best-effort: the flood is the measurement, so a
 * click that misses a tab element is logged and skipped rather than aborting the
 * trace. Clicks use the stable `data-sid` the column renders (column.tsx).
 */
async function driveFloodWithSwitches({ window, sids, durationMs }) {
  const switches = Math.min(RENDERER_PROFILE_TAB_SWITCHES, Math.max(0, sids.length - 1));
  if (switches === 0) {
    await window.waitForTimeout(durationMs);
    return;
  }
  const step = Math.floor(durationMs / (switches + 1));
  for (let n = 0; n < switches; n++) {
    await window.waitForTimeout(step);
    // Rotate through the earlier (hidden) tabs; the last-spawned starts visible.
    const sid = sids[n % sids.length];
    try {
      await window.locator(`.terminal-tab[data-sid="${sid}"]`).first().click({ timeout: 2000 });
    } catch (err) {
      const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
      console.warn(`[perf-load] tab switch to ${sid} skipped: ${msg}`);
    }
  }
  await window.waitForTimeout(Math.max(0, durationMs - step * switches));
}

/**
 * Attach a CDP CPU Profiler to the renderer main thread for the flood window and
 * write the `.cpuprofile`. Asserts the trace is real — samples present and the
 * renderer actually busy — rather than trusting the flag fired: a profile that is
 * all `(idle)`/`(program)` means the profiler never attached to the busy page, and
 * that is the silent-empty-capture failure the rest of this harness exists to
 * refuse (see --trace-gc). `page.context().newCDPSession(page)` is the documented
 * Playwright path and works against the Electron renderer page (verified against
 * playwright 1.59.1's Profiler protocol on 2026-07-23).
 *
 * @returns the written path and the self-time summary.
 */
async function captureRendererProfile({ window, sids, durationMs, intervalUs }) {
  const client = await window.context().newCDPSession(window);
  await client.send('Profiler.enable');
  await client.send('Profiler.setSamplingInterval', { interval: intervalUs });
  await client.send('Profiler.start');
  console.log(
    `[perf-load] renderer CPU profiler started (interval ${intervalUs}µs), ` +
      `tracing ${(durationMs / 1000).toFixed(0)}s with ${Math.min(RENDERER_PROFILE_TAB_SWITCHES, Math.max(0, sids.length - 1))} tab switches…`,
  );

  await driveFloodWithSwitches({ window, sids, durationMs });

  const { profile } = await client.send('Profiler.stop');
  await client.detach().catch(() => {});

  const profilePath = join(OUT_DIR, 'renderer.cpuprofile');
  await writeFile(profilePath, JSON.stringify(profile), 'utf8');
  const summary = summariseCpuProfile(profile);

  if (summary.samples === 0) {
    throw new Error(
      `renderer profile captured ZERO samples → ${profilePath}. The CDP Profiler did not attach to ` +
        `the renderer page, so there is no renderer measurement here — do not read one off this run.`,
    );
  }
  if (summary.busyFraction < PROFILE_BUSY_FLOOR) {
    throw new Error(
      `renderer profile is ${(100 - summary.busyFraction * 100).toFixed(1)}% synthetic ` +
        `(idle/program/gc) across ${summary.samples} samples → ${profilePath}. The renderer was ` +
        `essentially idle for the whole trace, so the profiler attached to a page the flood never ` +
        `reached. Refusing to claim a renderer measurement.`,
    );
  }
  console.log(
    `[perf-load] renderer profile OK — ${summary.samples} samples, ` +
      `${summary.wallMs.toFixed(0)}ms wall, ${(summary.busyFraction * 100).toFixed(0)}% busy (non-idle) ` +
      `→ ${profilePath}`,
  );
  const top = summary.ranked
    .slice(0, 5)
    .map((f, i) => `    ${i + 1}. ${(f.selfUs / 1000).toFixed(0)}ms  ${f.name}  ${f.url}`)
    .join('\n');
  console.log(`[perf-load] top renderer self-time (see analyze-cpuprofile.mjs for full ranking):\n${top}`);
  return { profilePath, summary };
}

async function runWindow({ tabs, rate, durationMs, traceGc, sandbox, rendererProfile, profilerIntervalUs }) {
  // Both halves of the build are prerequisites, and checking only the main one
  // actively misled: `npm run build` satisfied a main-only guard while the
  // renderer was still missing or stale, so the guard passed and the run
  // measured an app with no renderer at all. Name which half is missing.
  const mainEntry = join(repoRoot, 'dist-electron', 'main', 'index.js');
  const rendererEntry = join(repoRoot, 'dist', 'index.html');
  for (const [half, entry] of [
    ['main', mainEntry],
    ['renderer', rendererEntry],
  ]) {
    if (!existsSync(entry)) {
      throw new Error(`Missing ${half} bundle ${entry} — run \`npm run build\` first.`);
    }
  }
  await warnIfBuildStale([mainEntry, rendererEntry]);

  const gcLogPath = join(OUT_DIR, 'gc.log');
  const args = [mainEntry, `--user-data-dir=${sandbox.userDataDir}`];
  if (traceGc) args.push('--js-flags=--trace-gc');

  // "nominal ceiling", not "on the wire": `effectiveRate` is an upper bound the
  // loop approaches from below, and a flood run printing 682.8 KB/s here
  // delivered 566 KB/s. `summarise` prints what actually arrived.
  console.log(`[perf-load] ${tabs} tabs, ` +
    `${(rate / 1024).toFixed(1)} KB/s each ` +
    `(nominal ceiling ~${(effectiveRate(rate) / 1024).toFixed(1)} KB/s after encoding), ` +
    `${(durationMs / 1000).toFixed(0)}s, trace-gc ${traceGc}`);

  const app = await electron.launch({
    args,
    cwd: repoRoot,
    env: {
      ...process.env,
      // The conception override the main process honours (settings.ts) — this is
      // what keeps the flood's perf records out of the user's real tree.
      CONDASH_CONCEPTION_PATH: sandbox.conceptionPath,
      // Load the built renderer, not the Vite dev server. `isDev` in
      // src/main/index.ts:187 is `!app.isPackaged && CONDASH_FORCE_PROD !== '1'`,
      // and this launch is unpackaged — so without this the app loads
      // http://localhost:5600, which only exists while `npm run dev` runs, and
      // comes up with a dead renderer. The Playwright fixture and
      // perf-baseline.mjs both set it for the same reason.
      CONDASH_FORCE_PROD: '1',
      // Isolation backstop, inert while CONDASH_FORCE_PROD is set: the dev
      // `app.setPath('userData', …)` redirect (index.ts:197) only runs when
      // `isDev`, so in forced-prod mode `--user-data-dir` alone carries the
      // isolation — verified 2026-07-22 by the runtime assertion below, which
      // reads the live path rather than trusting either mechanism. Kept so
      // dropping the prod force can never silently re-point the run at the
      // user's real settings.json.
      CONDASH_DEV_USER_DATA_DIR: sandbox.userDataDir,
    },
  });

  // Stream --trace-gc straight to disk. Buffering it in an array grew without
  // bound for the whole run, in the harness's own heap, on a machine the harness
  // is deliberately pushing toward memory pressure — and losing the harness took
  // every byte of GC evidence with it.
  //
  // BOTH streams: V8 writes --trace-gc to stdout, Electron writes its own
  // diagnostics to stderr, and capturing only stderr left gc.log holding twelve
  // lines of Electron noise and zero GC records on every run since the flag was
  // added. `gcRecords` counts what actually landed, so the run reports whether
  // GC was measured instead of the header comment asserting it.
  const gcStream = createWriteStream(gcLogPath);
  let gcRecords = 0;
  // A chunk boundary can fall mid-line, so carry the tail into the next chunk
  // rather than counting a split record twice or not at all.
  let gcPartialLine = '';
  const countGcRecords = (text) => {
    const lines = (gcPartialLine + text).split('\n');
    gcPartialLine = lines.pop() ?? '';
    for (const line of lines) if (GC_RECORD.test(line)) gcRecords++;
  };
  app.process().stdout?.on('data', (chunk) => {
    gcStream.write(chunk);
    countGcRecords(chunk.toString());
  });
  app.process().stderr?.on('data', (chunk) => {
    gcStream.write(chunk);
    // The app-scope backstop warns on stderr when it could not cap condash's own
    // scope, which is exactly the state a flood must not run in. Surface it
    // instead of burying it in gc.log.
    const text = chunk.toString();
    if (text.includes('app-scope backstop not applied')) {
      console.warn(`[perf-load] WARNING: ${text.trim()}`);
    }
  });

  try {
    // Assert the isolation actually took, in the MAIN process, before any load.
    // `--user-data-dir` is the documented Electron switch for this, but a silent
    // failure here would mean writing to the user's real settings.json — the
    // exact damage this design exists to prevent, so it gets a runtime check
    // rather than trust.
    const liveUserData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
    if (!liveUserData.startsWith(sandbox.root)) {
      throw new Error(
        `isolation failed: app userData is '${liveUserData}', outside the sandbox '${sandbox.root}'. ` +
          `Refusing to run — this would mutate your real settings.json.`,
      );
    }
    console.log(`[perf-load] isolated: userData=${liveUserData}`);

    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');

    // Assert the RENDERER actually loaded, before any load — same posture as the
    // isolation assertion above, for the same reason: a silent failure here is a
    // plausible, invalid reading rather than a crash. A dev-mode launch points at
    // the Vite dev URL and, with no dev server up, leaves a chrome-error page.
    // Measured 2026-07-22, that dead renderer reported `pauses: 0` where the real path pauses 4 times — flow control cannot
    // engage when nothing consumes.
    //
    // The check is a MOUNTED #root, not the presence of `window.condash`: the
    // preload still runs on the error page, so every IPC call below succeeds
    // against a renderer that draws nothing. Presence of the API proves nothing.
    const pageUrl = window.url();
    try {
      await window.waitForSelector('#root > *', { timeout: 30_000 });
    } catch {
      throw new Error(
        `renderer did not load: page is '${pageUrl}', #root never gained a child. ` +
          `A chrome-error:// URL is the flagship case — the app booted in dev mode and the Vite ` +
          `server it wants is not running, so navigation failed outright (CONDASH_FORCE_PROD lost ` +
          `from the launch env). A localhost URL means dev mode with the server up but the app ` +
          `not mounting; a file:// URL means the built renderer bundle is broken or stale. ` +
          `Refusing to measure a dead renderer.`,
      );
    }
    console.log(`[perf-load] renderer loaded: ${pageUrl}`);

    // Through the app's own IPC: the running process caches prefs, so a file edit
    // would not take effect.
    await window.evaluate(() => window.condash.perfSetEnabled(true));

    const command = floodCommand(rate);
    const sids = await window.evaluate(
      async ([count, cmd]) => {
        const ids = [];
        for (let i = 0; i < count; i++) {
          const { id } = await window.condash.termSpawn({ side: 'my', command: cmd });
          ids.push(id);
        }
        return ids;
      },
      [tabs, command],
    );
    console.log(`[perf-load] spawned ${sids.length} tabs, running…`);

    let rendererProfileResult = null;
    if (rendererProfile) {
      // Let visibility settle so the N-1 non-active tabs demote into the shared
      // worker. A demote REMOVES the tab's DOM element (controller.syncVisibility),
      // so `.xterm` collapsing toward 1 is the runtime proof the hidden-tab
      // worker path (F7/F8) is actually engaged — a profile of N live DOM
      // Terminals would measure the F6-shaped on-thread parse instead, a
      // different finding. Assert it rather than assume it.
      await window.waitForTimeout(1500);
      const liveTerms = await window.evaluate(() => document.querySelectorAll('.xterm').length);
      if (tabs > 1 && liveTerms >= tabs) {
        throw new Error(
          `renderer profile precondition failed: ${liveTerms} live DOM terminals for ${tabs} tabs — ` +
            `none demoted to the worker, so the F7/F8 hidden-tab path is NOT exercised. The terminal ` +
            `pane must be open on the terminal view (the sandbox default) for demotion to run.`,
        );
      }
      console.log(
        `[perf-load] ${liveTerms} live DOM terminal(s) of ${tabs} tabs — ` +
          `${tabs - liveTerms} demoted to the shared worker (F7/F8 double-copy path active).`,
      );
      rendererProfileResult = await captureRendererProfile({
        window,
        sids,
        durationMs,
        intervalUs: profilerIntervalUs,
      });
    } else {
      await window.waitForTimeout(durationMs);
    }

    const vitals = await window.evaluate(async () => window.condash.perfVitals());
    console.log(
      `[perf-load] loop p99 ${vitals.loop?.p99 ?? '—'} ms, ` +
        `max ${vitals.loop?.max ?? '—'} ms, heap ${(vitals.heapUsed / 1024 ** 2).toFixed(0)} MB`,
    );

    await window.evaluate(
      async ([ids]) => {
        for (const id of ids) await window.condash.termClose(id);
      },
      [sids],
    );

    return { vitals, sids, rendererProfile: rendererProfileResult };
  } finally {
    await app.close().catch(() => {});
    await new Promise((done) => gcStream.end(done));
    // Verify the GC evidence exists rather than assuming the flag produced it.
    // gc.log held zero records for every run between the flag being added and
    // 2026-07-22, because the harness captured the wrong stream — a silent hole
    // in the one signal that is invisible to every in-app counter.
    if (traceGc) {
      if (gcRecords === 0) {
        console.warn(
          `[perf-load] WARNING: --trace-gc was on but ${gcLogPath} holds ZERO GC ` +
            `records. GC is UNMEASURED for this run — do not read a GC conclusion off it.`,
        );
      } else {
        console.log(`[perf-load] ${gcRecords} GC records → ${gcLogPath}`);
      }
    }
  }
}

/** Read back the perf JSONL the app wrote for this run. */
async function readPerfRecords(conceptionPath) {
  const day = new Date().toISOString().slice(0, 10);
  const path = join(conceptionPath, '.condash', 'perf', `${day}.jsonl`);
  try {
    const text = await readFile(path, 'utf8');
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

/** Records this harness knows how to compare. See `PERF_SCHEMA_VERSION`.
 *
 *  v3 also emits windows in which no session moved bytes (v2 discarded them), so
 *  a v3 file can contain records whose `sessions` map is empty. Every total
 *  below sums per-session fields, so those windows contribute zero — but they DO enter `records.length` and the loop-p99
 *  distribution. Under this load every window carries traffic, so this is
 *  inert here; it is not inert for an idle capture.
 */
const EXPECTED_SCHEMA = 4;

/** Fraction of the nominal ceiling below which the delivered byte count is
 *  reported as a divergence rather than a rounding difference. The flood's
 *  documented fork overhead lands it around 0.83, so this is deliberately below
 *  that: the point is to catch a load that did not run, not to relitigate a
 *  known and explained shortfall on every invocation. */
const DELIVERY_FLOOR = 0.7;
/** …and the ceiling. `effectiveRate` is an upper bound by construction, so
 *  exceeding it means the model is wrong, not that the run went well. */
const DELIVERY_CEILING = 1.05;

/** Sum the per-session counters of one window into `totals`, in place. */
function accumulate(totals, record) {
  for (const session of Object.values(record.sessions)) {
    totals.bytes += session.bytes ?? 0;
    totals.oscMs += session.oscMs ?? 0;
    totals.batches += session.batches ?? 0;
    totals.pauses += session.pauses ?? 0;
    totals.watchdogs += session.watchdogs ?? 0;
  }
}

const emptyTotals = () => ({
  bytes: 0,
  oscMs: 0,
  batches: 0,
  pauses: 0,
  watchdogs: 0,
});

/** Aggregate the per-window records into the numbers the audit asked for.
 *
 *  Records are dropped rather than averaged when their schema does not match:
 *  v4.96.0 wrote `loop` values carrying a fixed ~10 ms offset, and because the
 *  JSONL is one file per day, an upgrade mid-day leaves both meanings in one
 *  file. Silently mixing them would shift the result by more than the effect
 *  under study. */
function summarise(records, { rate, tabs, durationMs }) {
  const usable = records.filter((r) => r.schema === EXPECTED_SCHEMA);
  const skipped = records.length - usable.length;
  if (skipped > 0) {
    console.warn(
      `[perf-load] skipped ${skipped} record(s) not at schema ${EXPECTED_SCHEMA} ` +
        `— pre-v4.97 loop values are offset by the sampler resolution, and schema-2 files ` +
        `hold only windows in which a session moved bytes. Neither is comparable with v3.`,
    );
  }
  records = usable;
  if (records.length === 0) return null;
  const loopP99 = records.map((r) => r.loop.p99).sort((a, b) => a - b);
  const totals = emptyTotals();
  for (const record of records) accumulate(totals, record);

  // The nominal ceiling is what `effectiveRate` can know; this is what arrived.
  // Without the comparison a broken one-liner — a quoting slip, a shell without
  // the builtin, a rate typo — exits 0 behind a plausible-looking summary.
  const expectedBytes = (effectiveRate(rate) * tabs * durationMs) / 1000;
  const deliveredFraction = expectedBytes > 0 ? totals.bytes / expectedBytes : null;
  if (deliveredFraction !== null && (deliveredFraction < DELIVERY_FLOOR || deliveredFraction > DELIVERY_CEILING)) {
    console.warn(
      `[perf-load] WARNING: delivered ${(totals.bytes / 1024 ** 2).toFixed(1)} MB against a nominal ` +
        `${(expectedBytes / 1024 ** 2).toFixed(1)} MB (${(deliveredFraction * 100).toFixed(0)}% of ` +
        `ceiling). Outside ${(DELIVERY_FLOOR * 100).toFixed(0)}-${(DELIVERY_CEILING * 100).toFixed(0)}%, ` +
        `so the load is not the one requested — check the generated command actually runs under ` +
        `the tab's $SHELL before reading anything else off this run.`,
    );
  }

  return {
    rateBytesPerSec: rate,
    // NOMINAL — an upper bound the loop approaches from below, never a
    // measurement. `deliveredFractionOfNominal` is what actually arrived.
    nominalRateBytesPerSec: effectiveRate(rate),
    windows: records.length,
    loopP99Median: loopP99[Math.floor(loopP99.length / 2)],
    loopMaxObserved: Math.max(...records.map((r) => r.loop.max)),
    ...totals,
    deliveredFractionOfNominal:
      deliveredFraction === null ? null : Number(deliveredFraction.toFixed(3)),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await assertMemorySafe(args);

  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const sandbox = await makeSandbox();
  console.log(`[perf-load] sandbox: ${sandbox.root}`);

  // Ctrl-C skips `finally`, so without this the sandbox is left behind under
  // /tmp on the one exit path an operator is most likely to take when a load
  // run misbehaves.
  const cleanUpAndExit = () => {
    rmSync(sandbox.root, { recursive: true, force: true });
    process.exit(130);
  };
  process.once('SIGINT', cleanUpAndExit);
  process.once('SIGTERM', cleanUpAndExit);

  let stats;
  try {
    const window = await runWindow({ ...args, sandbox });
    if (window.rendererProfile) {
      console.log(
        `\n[perf-load] renderer CPU profile → ${window.rendererProfile.profilePath}\n` +
          `[perf-load] rank it: node scripts/analyze-cpuprofile.mjs ${window.rendererProfile.profilePath}`,
      );
    }
    const records = await readPerfRecords(sandbox.conceptionPath);
    await writeFile(
      join(OUT_DIR, 'perf.jsonl'),
      records.map((r) => JSON.stringify(r)).join('\n') + '\n',
      'utf8',
    );
    stats = summarise(records, args);
  } finally {
    // Results already live under OUT_DIR; the sandbox itself is disposable.
    await rm(sandbox.root, { recursive: true, force: true }).catch(() => {});
  }

  await writeFile(join(OUT_DIR, 'summary.json'), JSON.stringify(stats, null, 2), 'utf8');
  console.log(`\n[perf-load] summary → ${join(OUT_DIR, 'summary.json')}`);
  if (!stats) {
    console.log('  no records (was recording enabled?)');
    return;
  }
  console.log(
    `  loop p99 median ${stats.loopP99Median} ms, max ${stats.loopMaxObserved} ms, ` +
      `bytes ${(stats.bytes / 1024 ** 2).toFixed(1)} MB ` +
      `(${((stats.deliveredFractionOfNominal ?? 0) * 100).toFixed(0)}% of nominal), ` +
      `osc ${stats.oscMs.toFixed(0)} ms, pauses ${stats.pauses}, watchdogs ${stats.watchdogs}`,
  );
}

main().catch((err) => {
  console.error('[perf-load]', err);
  process.exit(1);
});
