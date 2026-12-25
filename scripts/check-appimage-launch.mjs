#!/usr/bin/env node
/**
 * Prove that a built AppImage starts: `--version` answers from the CLI, and the
 * condash window opens both without arguments and with those of the desktop
 * entry inside the AppImage, which a menu icon runs. A sandbox abort leaves the
 * CLI working, so `--version` alone proves nothing about the window.
 *
 * Runs on a private Xvfb display with a throwaway HOME, so it is safe on a
 * desktop session. Needs `Xvfb` and `xwininfo` (packages xvfb, x11-utils).
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const VERSION_TIMEOUT_MS = 60_000;
const EXTRACT_TIMEOUT_MS = 30_000;
const DISPLAY_TIMEOUT_MS = 10_000;
const WINDOW_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 5_000;

const children = [];

function isolatedEnvironment(home) {
  mkdirSync(join(home, 'tmp'));
  // Built from nothing: an inherited ELECTRON_DISABLE_SANDBOX or APPDIR would
  // hide the failure this check exists for, and WAYLAND_DISPLAY would open the
  // window on the real desktop.
  return {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    TMPDIR: join(home, 'tmp'),
    XDG_SESSION_TYPE: 'x11',
    ELECTRON_OZONE_PLATFORM_HINT: 'x11',
    // The runtime would otherwise need libfuse2, which CI images may lack.
    APPIMAGE_EXTRACT_AND_RUN: '1',
  };
}

/** Start a program in its own process group, so its helpers stop with it. */
function start(command, args, options) {
  const child = spawn(command, args, { ...options, detached: true });
  child.once('error', (error) => {
    child.startError = error;
  });
  children.push(child);
  return child;
}

function signalGroup(child, signal) {
  if (child.pid === undefined) return false;
  try {
    return process.kill(-child.pid, signal);
  } catch {
    return false;
  }
}

/** What the app wrote, without the runtime's list of extracted files. */
function withoutFileList(output, env) {
  return output
    .split('\n')
    .filter((line) => !line.startsWith(env.TMPDIR) || line.includes(' '))
    .join('\n');
}

async function checkVersion(appImage, env, log) {
  const expected = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ).version;
  if (expected === '0.0.0' && process.env.CI) {
    throw new Error('package.json still has the placeholder version 0.0.0: set it before building');
  }
  const app = start(appImage, ['--version'], { env, stdio: ['ignore', 'pipe', log] });
  let printed = '';
  app.stdout.setEncoding('utf8').on('data', (chunk) => {
    printed += chunk;
  });
  const [status] = await once(app, 'close', {
    signal: AbortSignal.timeout(VERSION_TIMEOUT_MS),
  }).catch((error) => {
    throw new Error(`--version did not finish: ${error.cause ?? error}`);
  });
  // Not anchored to a line start: extract-and-run lists the extracted files on
  // the same stdout, and its buffering can split a path around the answer.
  const answer = printed.match(/condash (\S+)\n/)?.[1];
  // A source build keeps the placeholder version, and the CLI then reports git's.
  if (status !== 0 || !answer || (expected !== '0.0.0' && answer !== expected)) {
    throw new Error(
      `--version: expected ${expected}, got exit ${status} and:\n${withoutFileList(printed, env)}`,
    );
  }
  console.log(`--version printed ${answer} (package version ${expected})`);
}

async function stopAll() {
  while (children.length > 0) {
    const child = children.at(-1);
    signalGroup(child, 'SIGTERM');
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    while (signalGroup(child, 0) && Date.now() < deadline) await sleep(100);
    signalGroup(child, 'SIGKILL');
    children.pop();
  }
}

/** The arguments a menu icon passes, read from the desktop entry inside the AppImage. */
function desktopEntryArguments(appImage, env, home) {
  const result = spawnSync(appImage, ['--appimage-extract', '*.desktop'], {
    cwd: home,
    env,
    encoding: 'utf8',
    timeout: EXTRACT_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (result.status !== 0) {
    throw new Error(
      `Cannot extract the desktop entry: ${result.error ?? `exit ${result.status}`}\n${result.stderr}`,
    );
  }
  const extracted = join(home, 'squashfs-root');
  const entry = readdirSync(home).includes('squashfs-root')
    ? readdirSync(extracted).find((name) => name.endsWith('.desktop'))
    : undefined;
  if (!entry) throw new Error('The AppImage has no desktop entry');
  const mainGroup = readFileSync(join(extracted, entry), 'utf8').split(
    /^\[(?!Desktop Entry\])/m,
  )[0];
  const command = mainGroup.match(/^Exec *= *(\S.*)$/m)?.[1];
  if (!command) throw new Error(`${entry} has no Exec line`);
  console.log(`${entry} runs: ${command}`);
  const [, ...args] = command.match(/"[^"]*"|\S+/g);
  return args.filter((arg) => !/^%[a-zA-Z]$/.test(arg)).map((arg) => arg.replace(/^"(.*)"$/, '$1'));
}

async function startDisplay() {
  // `-displayfd` makes Xvfb pick a free display and report it once it is ready.
  const server = start(
    'Xvfb',
    ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'],
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe'] },
  );
  // A server that is missing or dies reports no display, and Node would exit with
  // nothing left to wait for. `once` also rejects on the server's `error`.
  const [number] = await Promise.race([
    once(server.stdio[3], 'data', { signal: AbortSignal.timeout(DISPLAY_TIMEOUT_MS) }),
    once(server, 'close').then(() => Promise.reject()),
  ]).catch(() => {
    throw new Error(`Xvfb did not start: ${server.startError ?? 'no display reported'}`);
  });
  return `:${String(number).trim()}`;
}

function xwininfo(display, args) {
  const result = spawnSync('xwininfo', ['-display', display, ...args], {
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (result.error?.code === 'ENOENT') throw new Error('xwininfo not found (package x11-utils)');
  return result.stdout ?? '';
}

/** The app shows its window only once the page is ready to paint, so a mapped one counts. */
function visibleWindow(display) {
  for (const [, id] of xwininfo(display, ['-root', '-tree']).matchAll(/(0x[0-9a-f]+) "Condash/g)) {
    const details = xwininfo(display, ['-id', id]);
    if (details.includes('Map State: IsViewable')) return details.trim();
  }
  return null;
}

async function checkWindow(appImage, args, env, log) {
  const launch = args.length > 0 ? `with \`${args.join(' ')}\`` : 'without arguments';
  const display = await startDisplay();
  const app = start(appImage, args, {
    env: { ...env, DISPLAY: display },
    stdio: ['ignore', log, log],
  });
  const deadline = Date.now() + WINDOW_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (app.startError) throw app.startError;
    const details = visibleWindow(display);
    if (details) {
      console.log(`The condash window opened ${launch}:\n${details}`);
      return;
    }
    if (app.exitCode !== null || app.signalCode !== null) {
      throw new Error(
        `Started ${launch}, the app exited (${app.signalCode ?? app.exitCode}) without a window`,
      );
    }
    await sleep(250);
  }
  throw new Error(`Started ${launch}, no condash window after ${WINDOW_TIMEOUT_MS / 1000} s`);
}

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/check-appimage-launch.mjs <path-to-AppImage>');
  process.exit(1);
}
const appImage = resolve(process.argv[2]);
const home = mkdtempSync(join(tmpdir(), 'condash-launch-'));
const logFile = join(home, 'app.log');
const log = openSync(logFile, 'a');

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    for (const child of children) {
      // Xvfb removes its socket from /tmp/.X11-unix only when it can exit itself.
      signalGroup(child, child.spawnfile === 'Xvfb' ? 'SIGTERM' : 'SIGKILL');
    }
    rmSync(home, { recursive: true, force: true });
    process.exit(1);
  });
}

const env = isolatedEnvironment(home);
try {
  await checkVersion(appImage, env, log);
  const menuArguments = desktopEntryArguments(appImage, env, home);
  await checkWindow(appImage, [], env, log);
  // The first window must be gone, or it would count for the second launch.
  await stopAll();
  await checkWindow(appImage, menuArguments, env, log);
} catch (error) {
  process.exitCode = 1;
  console.error(`AppImage launch check failed: ${error.message}`);
  console.error(`--- app output ---\n${withoutFileList(readFileSync(logFile, 'utf8'), env)}`);
} finally {
  await stopAll();
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
