import { app, BrowserWindow, dialog, net, protocol, session, shell } from 'electron';
import { spawnSync } from 'node:child_process';
import { existsSync, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { guardAnswer } from './condash-file-policy';
import { decideDispatch } from './dispatch';
import { createExternalAddressGate, describeAddress } from './external-address';
import { createFloodCounter } from './flood-counter';
import { DEFAULT_LAYOUT, readSettings } from './settings';
import { setWatchedConception } from './watcher';
import { safeSend } from './safe-send';
import { rebuildSearchIndex } from './search/index-cache';
import { scheduleBootSearchKick, type BootSearchKickHandle } from './boot-search-kick';
import { setScheduledConception } from './task-scheduler';
import { setDashboardConception } from './dashboard/engine';
import { setSyncConception } from './sync/auto-engine';
import { disposeRepoWatchers } from './repo-watchers';
import {
  killAll,
  resetFlowsForWebContents,
  startMemorySampling,
  syncPerfLogging,
  setMentionConception,
  trackedSessionIds,
} from './terminals';
import { clearBootRepos } from './repos';
import { capOwnAppScopeAsync } from './tab-scope';
import { prewarmDefaultPanes } from './prewarm';
import { migrateTerminalFromConfigIfNeeded } from './settings-migrations';
import { loginPath } from './shell-env';
import { runLogJanitor } from './terminal-logger-janitor';
import { runPerfJanitor } from './perf-log';
import { sealOrphanLogs } from './seal-orphan-logs';
import { getEffectiveConceptionConfig } from './effective-config';
import { buildMenu, rebuildMenu, rebuildMenuFromSettings, setMenuWindow } from './menu';
import { registerBootstrapIpc } from './ipc/bootstrap';
import { registerAgentsIpc } from './ipc/agents';
import { registerTasksIpc } from './ipc/tasks';
import { registerProjectsIpc } from './ipc/projects';
import { registerReposIpc } from './ipc/repos';
import { registerSettingsIpc } from './ipc/settings';
import { registerSystemIpc } from './ipc/system';
import { registerTerminalIpc } from './ipc/terminal';
import { registerLogsIpc } from './ipc/logs';
import { registerTreesIpc } from './ipc/trees';
import { registerDashboardIpc } from './ipc/dashboard';
import { registerAutoSyncIpc } from './ipc/auto-sync';
import { registerVoiceIpc } from './ipc/voice';
import { instrumentIpcMain } from './ipc/instrument';
import { EVENT_CHANNELS } from '../shared/ipc-channels';

// Unified-binary dispatch (v2.24.0). The Linux bash wrapper at
// build/after-pack.cjs already routes CLI invocations to plain-Node mode
// before this file loads, so on Linux we typically never see CLI args
// here. macOS and Windows have no equivalent wrapper around the GUI
// binary; for those, this block re-execs the same binary in plain-Node
// mode against the packaged CLI bundle. Pattern: rule C from the
// design note `notes/02-unified-binary-design.md` (no args → GUI;
// `gui [args]` → GUI with `gui` stripped; anything else → CLI).
//
// In packaged Electron, `process.argv` is `[binaryPath, ...userArgs]` —
// Electron's own entry-point arg is not present. In dev / Playwright,
// the binary is invoked with an explicit app path (`electron .`) so
// `process.argv[1]` is `'.'` (or a fixture path); Electron exposes that
// as `process.defaultApp === true`. We must skip dispatch in that case,
// otherwise every dev / test boot is interpreted as a CLI invocation.
const electronProcess = process as NodeJS.Process & { defaultApp?: boolean };
if (!electronProcess.defaultApp) {
  const dispatch = decideDispatch(process.argv);
  if (dispatch.kind === 'gui') {
    process.argv.length = 0;
    process.argv.push(...dispatch.argv);
  } else {
    const cliBundle = resolveCliBundlePath();
    if (!cliBundle) {
      process.stderr.write(
        'condash: CLI bundle not found — packaged install expected.\n' +
          'For development use `npm run build && node dist-cli/condash.cjs <args>`.\n',
      );
      process.exit(1);
    }
    const result = spawnSync(process.execPath, [cliBundle, ...dispatch.cliArgs], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'inherit',
    });
    process.exit(result.status ?? 1);
  }
}

// Main-process last-resort guards. condash's terminal ptys, file watchers, and
// headless task runs fire async callbacks outside any request scope; an
// unhandled throw or promise rejection there would otherwise crash the whole
// dashboard — and with it every open terminal tab. Log and keep running so a
// single subsystem fault is never fatal. Registered after CLI dispatch (which
// has already exited for non-GUI invocations) so this only affects the GUI.
process.on('uncaughtException', (err) => {
  process.stderr.write(`condash uncaughtException: ${err?.stack ?? String(err)}\n`);
});
process.on('unhandledRejection', (reason) => {
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  process.stderr.write(`condash unhandledRejection: ${detail}\n`);
});

function resolveCliBundlePath(): string | null {
  // dist-electron/main/index.js → walk up to find the unpacked CLI bundle.
  // app.getAppPath() isn't usable before app.whenReady(), so the resolver
  // walks a few candidate layouts manually.
  const candidates: string[] = [];
  let cursor = dirname(__filename);
  for (let i = 0; i < 6; i++) {
    candidates.push(join(cursor, 'app.asar.unpacked', 'dist-cli', 'condash.cjs'));
    candidates.push(
      join(cursor, '..', 'resources', 'app.asar.unpacked', 'dist-cli', 'condash.cjs'),
    );
    candidates.push(join(cursor, 'dist-cli', 'condash.cjs'));
    cursor = dirname(cursor);
  }
  for (const candidate of candidates) {
    const absolute = resolve(candidate);
    if (existsSync(absolute)) return absolute;
  }
  return null;
}

// Wayland fractional-scaling fix.
//
// Without these flags, Electron renders at integer scale (1x) and the Wayland
// compositor up-scales the pixel buffer to the real fractional scale (1.25,
// 1.5, …) — text and icons end up blurry. The fix is twofold:
//
// 1. Force the Wayland Ozone backend so Chromium talks the Wayland protocols
//    directly (vs. running through XWayland, which always blits at 1x).
// 2. Enable WaylandFractionalScaleV1 + WaylandPerSurfaceScale so Chromium
//    negotiates wp_fractional_scale_v1 with the compositor and renders the
//    real scale per-surface.
//
// We only apply this when XDG_SESSION_TYPE=wayland — on X11 Linux sessions,
// forcing the Wayland backend would crash. The flags MUST be appended before
// app.whenReady(); putting them at module-top makes that obvious.
//
// Override hatch: CONDASH_FORCE_DEVICE_SCALE_FACTOR=<n> falls back to a fixed
// integer scale (Chromium then renders at that scale and the compositor
// down-scales) — useful as a last-ditch escape if a specific compositor still
// renders blurry.
if (process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland') {
  // Strongly prefer native Wayland over XWayland — XWayland always blits at
  // integer scale, which produces blurry text on fractional-scaled monitors
  // (1.25, 1.5, …). The `wayland` hint (vs. `auto`) is more reliable in
  // Electron 33 when both DISPLAY and WAYLAND_DISPLAY are exported. We also
  // set ELECTRON_OZONE_PLATFORM_HINT in package.json's dev script as a
  // belt-and-suspenders — some Electron paths read the env earlier than the
  // cmdline switch.
  app.commandLine.appendSwitch('ozone-platform-hint', 'wayland');
  app.commandLine.appendSwitch(
    'enable-features',
    'UseOzonePlatform,WaylandFractionalScaleV1,WaylandWindowDecorations',
  );
}
const forcedScale = process.env.CONDASH_FORCE_DEVICE_SCALE_FACTOR;
if (forcedScale) {
  app.commandLine.appendSwitch('force-device-scale-factor', forcedScale);
}

// Register a custom scheme for serving local files (images embedded in note
// markdown via relative paths, the HTML preview and its assets). The renderer
// is loaded over file:// (prod) or http:// (dev), neither of which can resolve
// cross-directory file:// images under our CSP. The custom scheme is restricted
// to files inside the active conception path and is the only way relative-path
// images surface in note view. See `renderMarkdown` for the matching
// renderer-side rewrite.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'condash-file',
    privileges: { standard: true, supportFetchAPI: true, secure: true, bypassCSP: false },
  },
]);

const DEV_URL = 'http://localhost:5600';

// Idle delay before the deferred boot search-index rebuild (S8). Waited after
// `ready-to-show` so the full-tree re-read lands well clear of the renderer's
// first listProjects/listRepos burst and the chokidar install — search uses the
// on-disk fallback until the index is live, so the gap is invisible to the user.
const SEARCH_INDEX_BUILD_IDLE_MS = 500;
// Unconditional backstop for the deferred kick: if `ready-to-show` already fired
// on a still-not-visible window (its once-listener then never refires) and no
// `show`/`focus` follows, the index would never build this session (W4). After
// this delay, kick regardless — the disk-scan fallback covers the wait.
const SEARCH_INDEX_BUILD_BACKSTOP_MS = 30_000;
// Treat the build as "dev" when not packaged AND not explicitly forced into
// production mode. CONDASH_FORCE_PROD=1 is set by the Playwright fixture so
// tests load the real file:// build instead of the Vite dev URL.
const isDev = !app.isPackaged && process.env.CONDASH_FORCE_PROD !== '1';

// Dev and the installed prod binary share the same Electron product name
// ("condash"), so by default both resolve `app.getPath('userData')` to
// `~/.config/condash` — running `npm run dev` while the prod app is open
// makes them race for `settings.json`, window-state, and the IPC socket.
// In dev, redirect userData to `~/.config/condash-dev` so the two
// instances are fully isolated. Must run before `app.whenReady()` (and
// before any IPC handler that reads userData), which is why this lives
// at module top-level.
if (isDev) {
  const devUserData =
    process.env.CONDASH_DEV_USER_DATA_DIR ?? join(homedir(), '.config', 'condash-dev');
  app.setPath('userData', devUserData);
}

// Give Chromium no network at all: the rule fails every host, IP addresses
// included. A previewed page could otherwise leak text through DNS prefetch or
// WebRTC over TCP, which no content policy stops. condash's own requests are
// made by Node, which this does not touch.
app.commandLine.appendSwitch(
  'host-resolver-rules',
  isDev ? 'MAP * ~NOTFOUND, EXCLUDE localhost' : 'MAP * ~NOTFOUND',
);

let mainWindow: BrowserWindow | null = null;

// Cached conception path used by the note-asset protocol handler.
// Updated on boot and whenever the user switches conceptions so that
// embedded images in notes don't trigger a disk read per request.
let cachedConceptionPath: string | null = null;

// Handle for the deferred boot search-index kick. Cleared when the user
// switches conceptions before the kick fires, so we never rebuild the index
// for a conception that is no longer active (S1).
let bootSearchKickHandle: BootSearchKickHandle | null = null;

// Handle for the recurring log-janitor interval. Cleared and re-created
// whenever the active conception changes so the sweep targets the right
// tree.
let janitorInterval: ReturnType<typeof setInterval> | null = null;

function windowTitleFor(path: string | null): string {
  return path ? `Condash - ${path}` : 'Condash';
}

/** True only for the app's own top-level window contents — the guard behind
 *  the media permission grant. A `<webview>` guest (`type: 'webview'`),
 *  devtools, or a background page all fail the type check, so they can never
 *  open the mic through condash. */
function isOwnWindowContents(contents: Electron.WebContents | null): boolean {
  return contents !== null && contents.getType() === 'window';
}

function isWebview(contents: Electron.WebContents | null): boolean {
  return contents?.getType() === 'webview';
}

function updateWindowTitle(path: string | null): void {
  if (!mainWindow) return;
  mainWindow.setTitle(windowTitleFor(path));
}

async function createWindow(initialPath: string | null): Promise<BrowserWindow> {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#1a1a1a',
    show: false,
    title: windowTitleFor(initialPath),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // <webview> is used for the in-modal PDF viewer (`file://`) and HTML
      // preview (`condash-file://`, whose pages are untrusted). Each webview is
      // sandboxed separately.
      webviewTag: true,
    },
  });

  // Electron resets the title to the page <title> on load — pin our path-aware
  // title against any such update.
  win.on('page-title-updated', (event) => {
    event.preventDefault();
  });

  // Defensive backstop: a stray <a href> click in rendered markdown must never
  // replace the renderer with a blank file:// page. The renderer-side click
  // routers in note-modal / help-modal handle every link type explicitly; this
  // catches anything that slips through and routes http(s)/mailto out to the
  // OS browser instead of letting Chromium navigate the BrowserWindow itself.
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (/^(https?|mailto):/i.test(url)) {
      void shell
        .openExternal(url)
        .catch((err) => console.error('[shell] openExternal failed', url, err));
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) {
      void shell
        .openExternal(url)
        .catch((err) => console.error('[shell] openExternal failed', url, err));
    }
    return { action: 'deny' };
  });

  // Any re-navigation (manual reload, the render-process-gone recovery reload)
  // discards the page's JS context and with it the termAck listener — reset
  // flow control for every session bound to this window so bytes counted
  // in-flight to the old context can't pin a pty paused forever (L2). Covers
  // code-side sessions, which the renderer's reconcile never re-attaches.
  win.webContents.on('did-start-loading', () => {
    resetFlowsForWebContents(win.webContents);
  });

  win.once('ready-to-show', () => win.show());

  if (isDev) {
    await win.loadURL(DEV_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    await win.loadFile(join(__dirname, '../../dist/index.html'));
  }

  return win;
}

/**
 * Serve files referenced from note-view markdown (images via relative path),
 * and previewed HTML pages with their assets, over a `condash-file:///abs/path`
 * URL. The requested path must resolve under the current conception path. The
 * renderer rewrites relative `<img src="…">` to this scheme; see
 * `renderer/markdown.ts`.
 *
 * Every answer is guarded, whatever its type: an SVG opened as a page can hold
 * scripts too.
 */
function registerNoteAssetProtocol(): void {
  protocol.handle('condash-file', async (request) =>
    guardAnswer(await answerNoteAssetRequest(request), request.url),
  );
}

async function answerNoteAssetRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  // The renderer formats URLs as `condash-file:///<abs-path>` (triple
  // slash, empty host). Chromium's URL parser for standard schemes can't
  // hold an empty host though — it shifts the first path segment into the
  // host slot, so what we get back is `condash-file://<seg0>/<seg1>/…`.
  // Re-stitch host + pathname to recover the original absolute path. Both
  // shapes are decoded individually to handle %-escaped segments uniformly,
  // then joined with the leading `/` re-added by the pathname itself.
  const host = decodeURIComponent(url.host);
  const path = decodeURIComponent(url.pathname);
  const requested = host ? `/${host}${path}` : path;
  const root = cachedConceptionPath;
  if (!root) return new Response('no conception path', { status: 403 });
  // Reject `..` traversal at the URL layer before we touch the filesystem.
  if (requested.split(/[/\\]/).some((seg) => seg === '..')) {
    return new Response('forbidden', { status: 403 });
  }
  // Require the resolved path to live inside the conception tree. This
  // blocks absolute-path tricks (`condash-file:///etc/passwd`) and symbolic
  // links that leave the conception.
  const resolved = await fsp.realpath(requested).catch(() => null);
  const rootResolved = await fsp.realpath(root).catch(() => root);
  if (!resolved || !isPathUnder(resolved, rootResolved)) {
    return new Response('forbidden', { status: 403 });
  }
  return net.fetch(pathToFileURL(resolved).toString());
}

// `child.startsWith(parent + sep)` test that handles both `/` and `\` so a
// Windows realpath result with backslashes still gets the trailing-separator
// terminator that prevents `/foo-evil/` from matching `/foo`.
function trail(s: string): string {
  if (s.endsWith('/') || s.endsWith('\\')) return s;
  // sep('\\') only matters on Windows; on POSIX the realpath always uses '/'.
  return process.platform === 'win32' ? s + '\\' : s + '/';
}
function isPathUnder(child: string, parent: string): boolean {
  const c = trail(child);
  const p = trail(parent);
  return c === p || c.startsWith(p);
}

/**
 * Wire every IPC handler. Per-domain modules under `ipc/` own the actual
 * handler bodies; this dispatcher just calls each module's
 * `register*Ipc(opts?)` once at app start. New verbs go in (or alongside)
 * the matching domain module — keep this body a flat list of registrations.
 *
 * The per-domain split:
 *   • projects — listProjects, getProject, step.*, listProjectFiles,
 *     setStatus, createProject, note.*, settings.read/writeRaw,
 *     createProjectNote, get/setProjectStar.
 *   • trees — read{Knowledge,Resources,Skills}Tree, tree.*, search.
 *   • repos — listRepos, listReposForPrimary, invalidateGitStatus,
 *     getDirtyDetails, listOpenWith, launchOpenWith, forceStopRepo.
 *   • settings — theme/layout/welcome/cardMinWidth/treeExpansion/getSettingsPath.
 *   • system — shell-out + app-info + conception path mutation + note-PDF
 *     export.
 *   • terminal — every term.* verb.
 */
function registerIpc(): void {
  registerBootstrapIpc();
  registerProjectsIpc();
  registerAgentsIpc();
  registerTasksIpc();
  registerTreesIpc();
  registerReposIpc();
  registerTerminalIpc();
  registerVoiceIpc();
  registerLogsIpc();
  registerDashboardIpc();
  registerAutoSyncIpc();
  registerSettingsIpc({ onLayoutChange: rebuildMenu });
  registerSystemIpc({
    onConceptionPicked: (picked) => {
      cachedConceptionPath = picked;
      updateWindowTitle(picked);
      // Drop any boot repo-prewarm slot: it was warmed for the old tree (or for
      // the new tree during a fast boot-time switch) and must never be awaited by
      // a later listRepos, which would hand back the wrong tree's repos (B5).
      clearBootRepos();
      // Cancel the deferred boot search-index kick for the previous conception;
      // the watcher for the new conception will build its own index (S1).
      bootSearchKickHandle?.clear();
      bootSearchKickHandle = null;
      void rebuildMenuFromSettings();
      startJanitor(picked);
      // Re-point the task scheduler at the newly picked conception.
      void setScheduledConception(picked);
      // Re-point the live terminal-tab dashboard engine.
      void setDashboardConception(picked);
      // Re-point the auto-sync commit engine.
      void setSyncConception(picked);
      // Heal any orphan "running" logs in the newly-picked conception so
      // the Logs pane reflects reality on first render. Sessions are NOT
      // killed on a conception switch, so skip every tracked sid — a quiet
      // live tab must not be stamped with a recovery footer (E4).
      void sealOrphanLogs(picked, trackedSessionIds()).catch((err) => {
        process.stderr.write(`condash seal-orphan-logs: ${(err as Error).message}\n`);
      });
    },
    onRecentsChange: () => {
      void rebuildMenuFromSettings();
    },
  });
}

const requestExternalAddress = createExternalAddressGate<Electron.WebContents>({
  confirm: confirmExternalAddress,
  isGone: (webview) => webview.isDestroyed(),
  open: (address) => shell.openExternal(address),
});

async function confirmExternalAddress(
  address: string,
  webview: Electron.WebContents,
): Promise<{ accepted: boolean; block: boolean }> {
  const window = BrowserWindow.fromWebContents(webview.hostWebContents);
  if (!window) return { accepted: false, block: false };
  const cancelButton = 0;
  const openButton = 1;
  const { response, checkboxChecked } = await dialog.showMessageBox(window, {
    type: 'question',
    title: 'Open address',
    message: 'This document wants to open an address outside condash.',
    detail: `${describeAddress(address)}\n\nThe address may contain text taken from the document.`,
    buttons: ['Cancel', 'Open'],
    defaultId: cancelButton,
    cancelId: cancelButton,
    noLink: true,
    checkboxLabel: 'Block further requests from this page',
  });
  return { accepted: response === openButton, block: checkboxChecked };
}

/**
 * Give a new `<webview>` the same hardened defaults as the main window, so one
 * written without the right attributes gets neither Node nor a shared context.
 */
function hardenWebviewPreferences(
  _event: Electron.Event,
  webPreferences: Electron.WebPreferences,
): void {
  webPreferences.contextIsolation = true;
  webPreferences.nodeIntegration = false;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  // Ours use no preload, and it would run with elevated access in the guest.
  delete webPreferences.preload;
}

/** Far above what a busy page sends, far below what blocks the main process. */
const MAX_WEBVIEW_EVENTS_PER_SECOND = 1000;

/**
 * End a page that floods the main process: each of these events is handled
 * here, so enough of them freeze the whole app.
 */
function stopFloodingWebview(webview: Electron.WebContents): void {
  const countEvent = createFloodCounter(MAX_WEBVIEW_EVENTS_PER_SECOND, () => {
    const host = webview.hostWebContents;
    webview.forcefullyCrashRenderer();
    safeSend(host, EVENT_CHANNELS.previewStopped, undefined);
  });
  webview.on('console-message', countEvent);
  webview.on('page-title-updated', countEvent);
  webview.on('page-favicon-updated', countEvent);
  webview.on('did-change-theme-color', countEvent);
  webview.on('did-navigate-in-page', countEvent);
  webview.on('will-navigate', countEvent);
}

/**
 * Take Escape before the page, which may block keys or hang, and press it in the
 * app, which closes its top dialog. The PDF viewer keeps its keys: it runs in
 * contents of its own, inside the webview, that do not emit this event.
 */
function takeEscapeFromWebview(webview: Electron.WebContents): void {
  webview.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'Escape') return;
    event.preventDefault();
    const host = webview.hostWebContents;
    host.focus();
    host.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  });
}

/**
 * Keep a webview on its document and off the network.
 *
 * A web address is never opened without asking: a script can change the page
 * address by itself, or wait for any click, with stolen text in the address.
 */
function guardWebview(webview: Electron.WebContents): void {
  // WebRTC ignores content policies. This stops its UDP traffic; the
  // `host-resolver-rules` switch stops its TCP connections.
  webview.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  const requestAddress = (url: string): void =>
    void requestExternalAddress(url, webview).catch((err) =>
      console.error('[shell] opening an address from a webview failed', url, err),
    );
  webview.on('will-navigate', (event, url) => {
    event.preventDefault();
    requestAddress(url);
  });
  webview.setWindowOpenHandler(({ url }) => {
    requestAddress(url);
    return { action: 'deny' };
  });
  stopFloodingWebview(webview);
  takeEscapeFromWebview(webview);
}

// At module top-level, so it is wired before any window or webview is created.
app.on('web-contents-created', (_event, contents) => {
  // Electron emits this on the contents that hosts the webview.
  contents.on('will-attach-webview', hardenWebviewPreferences);
  if (contents.getType() === 'webview') guardWebview(contents);
});

// Renderer-crash recovery. An OOM kill or a GPU/network-service cascade can
// dispose the main renderer frame while the main process keeps running (and its
// pty handlers keep feeding output at the dead frame). Without recovery the
// window is left blank/wedged; reload it so the dashboard comes back. A
// 'clean-exit' is a normal teardown (window close), not a crash — skip it.
app.on('render-process-gone', (_event, contents, details) => {
  process.stderr.write(
    `condash render-process-gone: reason=${details.reason} exitCode=${details.exitCode ?? '?'}\n`,
  );
  if (details.reason === 'clean-exit') return;
  const win = BrowserWindow.fromWebContents(contents);
  // Only reload when the crashed contents is a window's top frame — a <webview>
  // (the in-modal PDF viewer) crashing must not blow away the whole window.
  if (win && !win.isDestroyed() && win.webContents === contents) {
    win.reload();
  }
});

// A GPU / network / utility helper crashing (seen in the OOM cascade as
// "Network service crashed") is recoverable — Electron respawns these — but log
// it so the pattern is visible next time.
app.on('child-process-gone', (_event, details) => {
  process.stderr.write(
    `condash child-process-gone: type=${details.type} reason=${details.reason}` +
      `${details.name ? ` name=${details.name}` : ''}\n`,
  );
});

app.whenReady().then(async () => {
  // Before the first registration: the wrapper only covers handlers registered
  // after it is installed.
  instrumentIpcMain();
  registerIpc();
  registerNoteAssetProtocol();
  // A <webview> shows an untrusted document and gets no permission: clipboard,
  // notifications and full screen included. `media`, for push-to-talk
  // dictation, goes only to the app's own top-level window contents. Every
  // other permission class keeps the no-handler default (auto-approve), which
  // the app's own clipboard use relies on. The OS mic prompt fires only on
  // first use, never at boot.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (isWebview(webContents)) {
      callback(false);
      return;
    }
    if (permission !== 'media') {
      callback(true);
      return;
    }
    callback(isOwnWindowContents(webContents));
  });
  // The synchronous check variant Chromium consults before/alongside the
  // request: same scoping, audio capture only (the check carries a mediaType).
  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission, _requestingOrigin, details) => {
      if (isWebview(webContents)) return false;
      if (permission !== 'media') return true;
      return details.mediaType === 'audio' && isOwnWindowContents(webContents);
    },
  );
  // Warm the login-shell PATH cache so the first terminal / launcher spawn
  // doesn't pay the probe-shell latency. Fire-and-forget; resolveLoginPath
  // swallows its own failures and falls back to the inherited PATH.
  void loginPath();
  // Begin per-tab memory sampling so the terminal meter tracks each scoped
  // tab's cgroup usage. Cheap + unref'd; inert on hosts without memory scopes.
  startMemorySampling();
  // One-shot: copy any pre-existing terminal block out of configuration.json
  // and into settings.json. Idempotent — does nothing once settings owns
  // the data. Runs before window creation so the renderer's first
  // termGetPrefs always sees the post-migration state.
  await migrateTerminalFromConfigIfNeeded();
  const settings = await readSettings();
  const conceptionPath = settings.lastConceptionPath;
  cachedConceptionPath = conceptionPath;
  // Prewarm the two cold scans that gate the default panes — the project-README
  // parse (Projects pane) and the repo git-status fan-out (Code pane) — in
  // parallel with createWindow below (S1). Fire-and-forget: never delays first
  // paint, swallows its own errors, and only runs when a conception is set.
  if (conceptionPath) prewarmDefaultPanes(conceptionPath);
  // Open the perf recorder if the user opted in. Fire-and-forget so it can never
  // delay first paint; a no-op unless `terminal.perf.enabled` is true.
  void syncPerfLogging(conceptionPath);
  // Point the tab-mention scan at the same conception: it recognises that
  // tree's project slugs and nothing else.
  setMentionConception(conceptionPath);
  // The menu only needs the just-read settings — build it up front.
  buildMenu(settings.layout ?? DEFAULT_LAYOUT, {
    paths: settings.recentConceptionPaths ?? [],
    current: conceptionPath,
  });
  // Create the window concurrently with arming the watcher + task scheduler.
  // None of the three depend on each other: createWindow only loads the
  // renderer, and the renderer's first IPC calls (listProjects / listRepos)
  // read the FS / git directly — they need neither the chokidar watcher (push
  // events only; `ignoreInitial: true`, so none fire at setup) nor the
  // scheduler to be ready. Running them in parallel lets the window paint while
  // the watcher builds the in-memory search index and the scheduler arms,
  // rather than serialising both awaits ahead of first paint.
  const [createdWindow] = await Promise.all([
    createWindow(conceptionPath),
    // Attach the FS watcher but DEFER its full-tree search-index rebuild (S8) —
    // it's kicked below after the window is ready to show.
    setWatchedConception(conceptionPath, { deferIndexBuild: true }),
    // Arm the per-task scheduler (capability 1) for the active conception.
    setScheduledConception(conceptionPath),
    // Arm the live terminal-tab dashboard engine (opt-in; inert until enabled).
    setDashboardConception(conceptionPath),
    // Arm the auto-sync commit engine (opt-in; inert until enabled).
    setSyncConception(conceptionPath),
  ]);
  mainWindow = createdWindow;
  setMenuWindow(mainWindow);
  // S8: kick the deferred boot search-index rebuild — a full-tree re-read of
  // ~700 files — only after `ready-to-show`, then on an idle timer, so it never
  // competes with the renderer's first listProjects/listRepos and the chokidar
  // install for the cold page cache. Search stays correct in the gap: search()
  // falls back to a disk scan while the in-memory index is still unbuilt
  // (search/index.ts + index-cache.ts).
  if (conceptionPath) {
    bootSearchKickHandle = scheduleBootSearchKick({
      win: mainWindow,
      idleMs: SEARCH_INDEX_BUILD_IDLE_MS,
      backstopMs: SEARCH_INDEX_BUILD_BACKSTOP_MS,
      onKick: () => {
        // Defensive: if the user switched conceptions between the kick trigger
        // and the idle-delayed rebuild, don't index the wrong tree.
        if (cachedConceptionPath !== conceptionPath) return;
        void rebuildSearchIndex(conceptionPath).catch((err) =>
          process.stderr.write(`condash rebuildSearchIndex: ${(err as Error).message}\n`),
        );
      },
    });
  }
  // App-scope memory backstop, off the pre-window critical path (S5) and fully
  // asynchronous: `capOwnAppScopeAsync` runs its systemd probe + `set-property`
  // via execFile, so a hung or slow systemd user manager can never freeze the
  // main process. (The former blocking `spawnSync` could stall the main process
  // for up to 5 s if the user manager hung — long enough to block every pending
  // IPC, including a live terminal's data forwarding.) Fire-and-forget: its only
  // real constraint is being in place before the first terminal tab could spawn,
  // a post-window user action. It caps condash's own app scope so a child that
  // escapes per-tab scoping (a probe edge case, a stale pre-cap instance, a
  // non-tab helper) trips condash's cgroup OOM instead of the machine's global
  // one (the 2026-07-05 crash recurred exactly this way). Linux + systemd only; a
  // no-op elsewhere. Reads settings.json (the app scope is condash-global, not
  // per-conception). Messages + skip-reason semantics are unchanged from the
  // former sync call site.
  void capOwnAppScopeAsync(settings.terminal?.memory).then((appScopeCap) => {
    if (appScopeCap.applied) {
      process.stderr.write(
        `condash app-scope backstop: ${appScopeCap.unit} MemoryMax=${appScopeCap.max} ` +
          `MemorySwapMax=${appScopeCap.swapMax}\n`,
      );
    } else if (
      appScopeCap.skipped === 'no-scope' ||
      appScopeCap.skipped === 'set-property-failed'
    ) {
      // 'disabled' / 'unsupported' are expected (opt-out / non-Linux); only the
      // surprising misses warrant a line so a silently-uncapped app scope is
      // diagnosable.
      process.stderr.write(`condash app-scope backstop not applied: ${appScopeCap.skipped}\n`);
    }
  });
  // Background maintenance — independent of first paint, so kick it after the
  // window is up rather than ahead of it. Sweep `.condash/logs/` for expired
  // day-directories (once now + every 24 h; bounded by the effective
  // `terminal.logging.retentionDays` / `maxDirMb`, defaults 14 days / 500 MB),
  // and seal any orphan logs left looking "running forever" by an abrupt exit
  // (SIGKILL / OS shutdown / dev hot reload) so the Logs UI shows "ended ?".
  if (conceptionPath) {
    startJanitor(conceptionPath);
    void sealOrphanLogs(conceptionPath, trackedSessionIds()).catch((err) => {
      process.stderr.write(`condash seal-orphan-logs: ${(err as Error).message}\n`);
    });
  }
  mainWindow.on('closed', () => {
    mainWindow = null;
    setMenuWindow(null);
  });

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const settings = await readSettings();
      mainWindow = await createWindow(settings.lastConceptionPath);
      setMenuWindow(mainWindow);
      mainWindow.on('closed', () => {
        mainWindow = null;
        setMenuWindow(null);
      });
    }
  });

  // Auto-update is disabled. The dashboard is installed/upgraded
  // out-of-band (apt / dpkg / make install) so the in-app updater would
  // race against the system package manager; left here as a no-op so
  // electron-updater stays a tracked dependency without firing on launch.
});

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') {
    // macOS: the app stays alive without windows, but the pty sessions were
    // attached to the closed window — stop them now. No quit is in flight,
    // so the flush completes naturally; idempotent with the before-quit path.
    void killAll();
  } else {
    // Other platforms: quit. The before-quit handler below intercepts the
    // first signal and awaits killAll before letting the app exit.
    app.quit();
  }
});

// Cmd-Q on macOS bypasses window-all-closed; before-quit covers it. Linux/
// Windows funnel through here from window-all-closed's app.quit() too.
//
// Electron exits as soon as before-quit returns unless we preventDefault —
// a fire-and-forget killAll would be cut off mid-flush (terminal loggers
// lose their final write). So: on the first quit signal, hold the quit,
// await killAll (internally bounded ~1 s), then re-issue app.quit(), which
// passes straight through the guard.
let quitFlushStarted = false;
let quitFlushDone = false;
app.on('before-quit', (event) => {
  if (quitFlushDone) return;
  event.preventDefault();
  if (quitFlushStarted) return; // re-entrant Cmd-Q while the flush runs
  quitFlushStarted = true;
  void disposeRepoWatchers();
  // Tear down the scheduler + dashboard alongside the terminal sessions. An
  // in-flight scheduled headless run is a separate `setsid` pty whose
  // kill-timeout is a main-process timer that dies with the app, so without this
  // an `interactive`-mode run reparents to init and survives the quit.
  // setScheduledConception(null) SIGKILLs every live task run;
  // setDashboardConception(null) clears the engine interval. Their pty sets are
  // disjoint from killAll's interactive sessions, so the three don't race.
  void setSyncConception(null);
  void Promise.all([setScheduledConception(null), setDashboardConception(null), killAll()]).finally(
    () => {
      quitFlushDone = true;
      app.quit();
    },
  );
});

/** Run the terminal-logs janitor for `conceptionPath`. Pulls the
 * effective config so settings-level overrides apply. Errors are
 * swallowed locally — a janitor failure must not crash app start nor
 * propagate into the IPC layer. */
async function runJanitorSafe(conceptionPath: string): Promise<void> {
  try {
    const config = await getEffectiveConceptionConfig(conceptionPath);
    await runLogJanitor(conceptionPath, config.terminal?.logging);
  } catch (err) {
    process.stderr.write(`condash terminal-logs janitor: ${(err as Error).message}\n`);
  }
  // Separate try: a failure pruning terminal logs must not leave perf records
  // unpruned, and vice versa. `.condash/perf/` previously had no janitor at all,
  // so recording left on grew without limit in a directory nothing reports.
  try {
    await runPerfJanitor(conceptionPath);
  } catch (err) {
    process.stderr.write(`condash perf janitor: ${(err as Error).message}\n`);
  }
}

/** Start (or re-point) the 24-hour log-janitor interval for `conceptionPath`.
 *  Clears any existing interval first so conception switches don't leave
 *  stale sweepers targeting the old tree. */
function startJanitor(conceptionPath: string): void {
  if (janitorInterval) clearInterval(janitorInterval);
  void runJanitorSafe(conceptionPath);
  janitorInterval = setInterval(() => void runJanitorSafe(conceptionPath), 24 * 60 * 60 * 1000);
}
