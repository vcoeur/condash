import { clipboard, ipcMain } from 'electron';
import {
  ackTerminal,
  attachTerminal,
  closeSession,
  getTerminalPrefs,
  listTerminalSessions,
  resizeTerminal,
  setSessionSide,
  setTerminalPrefs,
  restartSession,
  spawnTerminal,
  syncPerfLogging,
  tabsContext,
  terminalGeometry,
  terminalDocument,
  terminalLinks,
  writeTerminal,
} from '../terminals';
import { perfLog, readVitals } from '../perf-log';
import { latestScreenshot } from '../screenshot';
import { requireScreenshotDir } from '../path-bounds';
import { readSettings } from '../settings';
import type { TermSide, TermSpawnRequest } from '../../shared/types';
import { TERM_ACK_CHANNEL } from '../../shared/ipc-channels';
import {
  requireEnum,
  requireMainWindowSender,
  requireNonEmptyString,
  requireRecord,
} from './utils';
import { decodeRendererReport } from './perf-report-decode';

/** The two terminal sides a session can live on — the allow-set for the
 *  `termSetSide` enum decoder. */
const TERM_SIDES: ReadonlySet<TermSide> = new Set(['my', 'code']);

/** Longest text searched for links: a few times the renderer's window of wrapped lines. */
const MAX_LINK_TEXT = 8192;

/** Wire every term.* IPC handler. Called once from main entry. */
export function registerTerminalIpc(): void {
  ipcMain.handle('termSpawn', async (event, request: unknown) => {
    requireMainWindowSender(event);
    const spawnRequest = requireRecord('termSpawn', request) as unknown as TermSpawnRequest;
    const { lastConceptionPath: conceptionPath } = await readSettings();
    return spawnTerminal(conceptionPath, event.sender, spawnRequest);
  });

  ipcMain.handle('perfVitals', (event) => {
    requireMainWindowSender(event);
    return readVitals(perfLog);
  });

  ipcMain.handle('perfSetEnabled', async (event, enabled: unknown) => {
    requireMainWindowSender(event);
    // setTerminalPrefs REPLACES the whole `terminal` block — it is not a patch
    // despite the parameter name. Merge over the current prefs, or flipping this
    // toggle would silently wipe the shell, shortcuts, logging, and memory caps.
    const current = await getTerminalPrefs();
    await setTerminalPrefs({ ...current, perf: { enabled: enabled === true } });
    const { lastConceptionPath } = await readSettings();
    await syncPerfLogging(lastConceptionPath);
    return readVitals(perfLog);
  });

  // One message per renderer drain window (2.5 s), never per frame — see
  // `perf-renderer.ts`. The reply is the renderer's authority on whether to keep
  // sampling, so a recording that stopped without its push landing (a window
  // created after the broadcast, a dropped event) still winds the renderer down.
  ipcMain.handle('perfRendererReport', (event, report: unknown) => {
    requireMainWindowSender(event);
    const decoded = decodeRendererReport(report);
    if (decoded) perfLog.recordRendererReport(decoded);
    return { recording: perfLog.isEnabled() };
  });

  ipcMain.handle('termRestart', async (event, id: unknown) => {
    requireMainWindowSender(event);
    const { lastConceptionPath: conceptionPath } = await readSettings();
    return restartSession(conceptionPath, requireNonEmptyString('termRestart', id));
  });

  ipcMain.handle('termWrite', (event, id: unknown, data: string) => {
    requireMainWindowSender(event);
    writeTerminal(requireNonEmptyString('termWrite', id), data);
  });

  // Read the system clipboard from the main process. The renderer's
  // navigator.clipboard.readText() is permission-gated (no clipboard-read
  // permission handler is wired) and unreliable in Electron, so terminal
  // paste reads through here instead. See xterm-mount.ts's Ctrl+V handler.
  ipcMain.handle('clipboardReadText', (event) => {
    requireMainWindowSender(event);
    return clipboard.readText();
  });

  // Renderer → main flow-control credit: the preload `termData` forwarder acks
  // the bytes it delivered so main can release pty backpressure. High-frequency
  // and reply-less in spirit; a malformed `bytes` is ignored rather than thrown
  // so a stray ack never surfaces as a renderer error. The echoed flow `epoch`
  // lets main drop an ack that raced a flow reset (re-attach); a malformed
  // epoch is passed as undefined, which the flow treats as "no epoch check".
  ipcMain.handle(TERM_ACK_CHANNEL, (event, id: unknown, bytes: unknown, epoch: unknown) => {
    requireMainWindowSender(event);
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return;
    const ackEpoch = typeof epoch === 'number' && Number.isFinite(epoch) ? epoch : undefined;
    ackTerminal(requireNonEmptyString(TERM_ACK_CHANNEL, id), bytes, ackEpoch);
  });

  ipcMain.handle('termResize', (event, id: unknown, cols: number, rows: number) => {
    requireMainWindowSender(event);
    resizeTerminal(requireNonEmptyString('termResize', id), cols, rows);
  });

  ipcMain.handle('termGeometry', (event, id: unknown) => {
    requireMainWindowSender(event);
    return terminalGeometry(requireNonEmptyString('termGeometry', id));
  });

  ipcMain.handle('termResolveDocument', async (event, id: unknown, uri: unknown) => {
    requireMainWindowSender(event);
    const { lastConceptionPath } = await readSettings();
    if (!lastConceptionPath) throw new Error('No conception is open');
    return terminalDocument(
      requireNonEmptyString('termResolveDocument', id),
      requireNonEmptyString('termResolveDocument', uri),
      event.sender,
      lastConceptionPath,
    );
  });

  // Existence checks behind the links in plain text, deliberately unbounded: the
  // hover lights up for any printable path (a screenshot under ~/Pictures), while
  // opening stays bounded by the verb that opens the target.
  ipcMain.handle('termFindLinks', async (event, ...request: unknown[]) => {
    const [id, text, slugs, fresh] = request;
    requireMainWindowSender(event);
    const printed = requireNonEmptyString('termFindLinks', text);
    if (printed.length > MAX_LINK_TEXT) return [];
    const linkedSlugs = Array.isArray(slugs)
      ? slugs.filter((slug): slug is string => typeof slug === 'string')
      : [];
    const { lastConceptionPath } = await readSettings();
    return terminalLinks(
      requireNonEmptyString('termFindLinks', id),
      printed,
      linkedSlugs,
      event.sender,
      lastConceptionPath,
      fresh === true,
    );
  });

  ipcMain.handle('termClose', (event, id: unknown) => {
    requireMainWindowSender(event);
    closeSession(requireNonEmptyString('termClose', id));
  });

  ipcMain.handle('termList', (event) => {
    requireMainWindowSender(event);
    return listTerminalSessions();
  });

  ipcMain.handle('termTabsContext', (event) => {
    requireMainWindowSender(event);
    return tabsContext();
  });

  ipcMain.handle('termAttach', (event, id: unknown) => {
    requireMainWindowSender(event);
    return attachTerminal(requireNonEmptyString('termAttach', id), event.sender);
  });

  ipcMain.handle('termSetSide', (event, id: unknown, side: unknown) => {
    requireMainWindowSender(event);
    return setSessionSide(
      requireNonEmptyString('termSetSide', id),
      requireEnum('termSetSide', side, TERM_SIDES),
    );
  });

  ipcMain.handle('termGetPrefs', async (event) => {
    requireMainWindowSender(event);
    return (await getTerminalPrefs()) ?? {};
  });

  ipcMain.handle('termSetPrefs', async (event, prefs: unknown) => {
    requireMainWindowSender(event);
    const prefsRecord = requireRecord('termSetPrefs', prefs);
    // Validate the whole nested patch through the config schema before it
    // is persisted — `terminal.shell` becomes the pty program on the next
    // spawn, so a malformed payload must be rejected at this boundary, not
    // discovered at spawn time. `config-schema` (≈45 ms of zod construction) is
    // dynamic-imported here so this write-path handler is the only thing that
    // pulls it — the pre-window boot graph stays zod-free. `terminal` is a
    // global (per-machine) key, so its shape comes from the global schema.
    const { globalSettingsSchema } = await import('../config-schema');
    const terminalPrefsSchema = globalSettingsSchema.shape.terminal;
    const parsed = terminalPrefsSchema.safeParse(prefsRecord);
    if (!parsed.success) {
      throw new Error(`termSetPrefs: invalid terminal prefs — ${parsed.error.message}`);
    }
    await setTerminalPrefs(parsed.data ?? {});
  });

  ipcMain.handle('termLatestScreenshot', async (event, dir: string) => {
    requireMainWindowSender(event);
    // Bound the renderer-supplied directory to `terminal.screenshot_dir`
    // from settings — without this a compromised renderer could pass any
    // path through and have us stat it. `requireScreenshotDir` realpaths
    // both sides so a symlinked target outside the configured root is
    // rejected too.
    const canonical = await requireScreenshotDir(dir);
    return latestScreenshot(canonical);
  });
}
