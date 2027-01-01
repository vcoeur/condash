import { app, BrowserWindow, dialog, ipcMain, shell, webContents } from 'electron';
import { promises as fs } from 'node:fs';
import { basename, dirname, join, parse } from 'node:path';
import { pathToFileURL } from 'node:url';
import { toPosix } from '../../shared/path';
import type { OpenedConception } from '../../shared/types';
import {
  prependRecent,
  readSettings,
  removeRecent,
  settingsPath,
  updateSettings,
} from '../settings';
import { resolveConceptionConfigPath } from '../effective-config';
import { assertInitTargetAllowed, detectConceptionState, initConception } from '../conception-init';
import { contentMark } from '../content-mark';
import { htmlToPdf } from '../export-pdf';
import { readPdfPlace } from '../pdf-place';
import { locatePath, requirePathUnder, requirePathUnderWorkspace } from '../path-bounds';
import {
  conceptionToOpen,
  currentPage,
  isConceptionOpen,
  setOpenConception,
  switchFrom,
} from '../open-conception';
import { followOnScreen, setWatchedConception, unfollowOnScreen } from '../watcher';
import { setMentionConception, syncPerfLogging } from '../terminals';
import { disposeRepoWatchers } from '../repo-watchers';
import { readHelpDoc } from '../help';
import { atomicWrite } from '../atomic-write';
import { findExportTargetProblem } from '../note-export-target';
import { readNoteImage } from '../note-image';
import { ExportTooHeavyError, MAX_EXPORT_CHARACTERS } from '../../shared/html-note/export/limits';
import {
  requireId,
  requireMainWindowSender,
  requireNonEmptyString,
  requireStringArray,
} from './utils';

/** Backstop cap on renderer-built payloads handed to `exportNotePdf` / `saveSvg`. */
const MAX_EXPORT_HTML_CHARS = 8 * 1024 * 1024;

/**
 * Bound a renderer-supplied path for `openPath` / `showInFolder`: it must
 * resolve under one of the workspace roots (active conception +
 * `workspace_path` + `worktrees_path` + configured repo paths), with one
 * exact-file exemption — the per-machine `settings.json`, which the Settings
 * modal's "open externally" affordance targets and which lives under
 * Electron's userData dir, outside every workspace root. Returns the
 * realpath.
 */
async function requireOpenablePath(target: string): Promise<string> {
  try {
    const [real, settingsReal] = await Promise.all([
      fs.realpath(target),
      fs.realpath(settingsPath()),
    ]);
    if (real === settingsReal) return real;
  } catch {
    // settings.json may not exist yet, or the target may not resolve —
    // either way fall through to the workspace bound, which throws the
    // uniform error for unresolvable paths.
  }
  return requirePathUnderWorkspace(target);
}

/**
 * Ask where to save an HTML export, and write it there. Same trust boundary as
 * `exportNotePdf`: `defaultPath` only seeds the dialog.
 */
async function saveHtmlExport(defaultPath: string, html: string): Promise<string | null> {
  const result = await dialog.showSaveDialog({
    title: 'Export as HTML',
    defaultPath,
    filters: [{ name: 'HTML', extensions: ['html'] }],
  });
  if (result.canceled || !result.filePath) return null;
  const problem = await findExportTargetProblem(result.filePath);
  if (problem) throw new Error(problem.message);
  // Not in place: the target may be a hard link to a note.
  await atomicWrite(result.filePath, html);
  return toPosix(result.filePath);
}

/**
 * Wire OS-level / shell-out / app-info handlers — anything whose body just
 * plumbs to Electron, the OS shell, or app metadata. Conception path
 * mutation lives here too because the picker dialog and the openExternal
 * filter are both shell-side concerns.
 *
 * `onConceptionPicked` is invoked after the user picks a new conception
 * folder so main entry can refresh the window title.
 */
export function registerSystemIpc(opts: {
  onConceptionPicked: (path: string) => void;
  onRecentsChange?: () => void;
}): void {
  const fireRecentsChange = (): void => {
    opts.onRecentsChange?.();
  };
  // openInEditor accepts an arbitrary path on purpose — this is the user's
  // "open this file in $EDITOR" affordance and the renderer hands it
  // whatever the user picked (resources file, sibling note, log line, …).
  // No workspace bound: a compromised renderer could already exfiltrate
  // anything the renderer-side store holds, and this handler only delegates
  // to `shell.openPath` (no shell expansion, no command injection vector).
  // Trust boundary documented here so a future audit doesn't re-flag it.
  ipcMain.handle('openInEditor', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('openInEditor', path);
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
  });

  ipcMain.handle('getConceptionPath', async (event) => {
    requireMainWindowSender(event);
    const { lastConceptionPath: conceptionPath } = await readSettings();
    return conceptionPath ? toPosix(conceptionPath) : null;
  });

  /**
   * Path to the conception's editable config file. Prefers `condash.json`
   * (canonical) and falls back to `configuration.json` for legacy trees.
   * Returns the canonical path even when neither file exists, so a first
   * save creates `condash.json`.
   */
  ipcMain.handle('getConceptionConfigPath', async (event) => {
    requireMainWindowSender(event);
    const { lastConceptionPath: conceptionPath } = await readSettings();
    if (!conceptionPath) return null;
    return toPosix(await resolveConceptionConfigPath(conceptionPath));
  });

  ipcMain.handle('pdfToFileUrl', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('pdfToFileUrl', path);
    // Bound the file:// URL to the conception subtree — without this, a
    // compromised renderer can synthesise a webview src for any file on disk
    // (e.g. ~/.ssh/id_rsa) by passing an absolute path. `requirePathUnder`
    // is the one realpath-bound primitive (path-bounds.ts): both sides are
    // realpathed so symlink traversal is defeated, and the returned canonical
    // path is what the URL is built from.
    const { lastConceptionPath: conceptionPath } = await readSettings();
    if (!conceptionPath) {
      throw new Error('pdfToFileUrl: no conception path is set');
    }
    const real = await requirePathUnder(path, conceptionPath);
    return {
      url: pathToFileURL(real).href,
      filename: basename(real),
    };
  });

  ipcMain.handle('locateInConception', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('locateInConception', path);
    const { lastConceptionPath: conceptionPath } = await readSettings();
    return conceptionPath ? locatePath(path, conceptionPath) : 'outside';
  });

  ipcMain.handle('contentMark', async (event, path: string, isOfPage?: boolean) => {
    requireMainWindowSender(event);
    requireNonEmptyString('contentMark', path);
    const { lastConceptionPath: conceptionPath } = await readSettings();
    return conceptionPath ? contentMark(path, conceptionPath, isOfPage === true) : null;
  });

  ipcMain.handle('readPdfPlace', (event, webContentsId: number) => {
    requireMainWindowSender(event);
    const webview = webContents.fromId(requireId('readPdfPlace', webContentsId));
    return webview?.hostWebContents === event.sender ? readPdfPlace(webview) : null;
  });

  ipcMain.handle('followOnScreen', (event, path: string) => {
    requireMainWindowSender(event);
    return followOnScreen(requireNonEmptyString('followOnScreen', path));
  });

  ipcMain.handle('unfollowOnScreen', (event, path: string) => {
    requireMainWindowSender(event);
    unfollowOnScreen(requireNonEmptyString('unfollowOnScreen', path));
  });

  ipcMain.handle('exportNotePdf', async (event, path: string, html: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('exportNotePdf', path);
    requireNonEmptyString('exportNotePdf', html);
    // Backstop against a runaway payload — a real note (mermaid SVGs
    // included) stays far below this.
    if (html.length > MAX_EXPORT_HTML_CHARS) {
      throw new Error('exportNotePdf: document exceeds the export size cap');
    }
    // `path` only seeds the save dialog's default name/location — it is
    // never read or written, and the write target is whatever the user picks
    // in the dialog. So no workspace bound, mirroring openInEditor's
    // documented trust boundary above.
    const defaultPath = path.replace(/\.[^./\\]*$/, '') + '.pdf';
    const result = await dialog.showSaveDialog({
      title: 'Export as PDF',
      defaultPath,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const pdf = await htmlToPdf(html);
    await fs.writeFile(result.filePath, pdf);
    return toPosix(result.filePath);
  });

  ipcMain.handle(
    'exportNoteHtml',
    async (event, path: string, html: string, missingImages: string[]) => {
      requireMainWindowSender(event);
      requireNonEmptyString('exportNoteHtml', path);
      requireNonEmptyString('exportNoteHtml', html);
      requireStringArray('exportNoteHtml', missingImages);
      if (html.length > MAX_EXPORT_CHARACTERS) throw new ExportTooHeavyError();
      const saved = await saveHtmlExport(path.replace(/\.note\.html$/i, '') + '.html', html);
      if (saved !== null && missingImages.length > 0) {
        await dialog.showMessageBox({
          type: 'warning',
          message: 'The file was exported without some images',
          detail: `Not found in the conception, or not an image that a browser shows:\n${missingImages.join('\n')}`,
        });
      }
      return saved;
    },
  );

  ipcMain.handle('exportProjectHtml', async (event, path: string, html: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('exportProjectHtml', path);
    requireNonEmptyString('exportProjectHtml', html);
    if (html.length > MAX_EXPORT_CHARACTERS) throw new ExportTooHeavyError('project');
    const folder = dirname(path);
    return saveHtmlExport(join(folder, `${basename(folder)}.html`), html);
  });

  ipcMain.handle('readNoteImage', async (event, path: string, room: number) => {
    requireMainWindowSender(event);
    requireNonEmptyString('readNoteImage', path);
    if (!Number.isFinite(room)) throw new Error('readNoteImage: expected a number');
    const { lastConceptionPath: conceptionPath } = await readSettings();
    if (!conceptionPath) return { problem: 'missing' };
    return readNoteImage(path, conceptionPath, Math.min(room, MAX_EXPORT_CHARACTERS));
  });

  ipcMain.handle('saveSvg', async (event, defaultPath: string, svg: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('saveSvg', defaultPath);
    requireNonEmptyString('saveSvg', svg);
    if (svg.length > MAX_EXPORT_HTML_CHARS) {
      throw new Error('saveSvg: diagram exceeds the export size cap');
    }
    // Same trust boundary as `exportNotePdf`: `defaultPath` only seeds the
    // dialog, the user picks the target, nothing else is read or written.
    const result = await dialog.showSaveDialog({
      title: 'Save diagram as SVG',
      defaultPath,
      filters: [{ name: 'SVG', extensions: ['svg'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, svg, 'utf8');
    return toPosix(result.filePath);
  });

  ipcMain.handle('detectConceptionState', (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('detectConceptionState', path);
    return detectConceptionState(path);
  });

  // The renderer may only scaffold the directory it most recently picked via
  // the native dialog — the trust anchor for `initConception`, which would
  // otherwise be the one unbounded write in this IPC surface.
  let lastPickedConceptionPath: string | null = null;

  ipcMain.handle('initConception', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('initConception', path);
    await assertInitTargetAllowed(path, lastPickedConceptionPath);
    const created = await initConception(path, app.getVersion());
    return { created };
  });

  async function switchConception(folder: string): Promise<OpenedConception> {
    const opened = await conceptionToOpen(folder);
    const { path: picked, isAnother } = opened;
    await updateSettings((cur) => ({
      ...cur,
      lastConceptionPath: picked,
      recentConceptionPaths: prependRecent(cur.recentConceptionPaths, picked),
    }));
    await setOpenConception(picked);
    // Tear down repo watchers from the previous conception before re-pointing
    // them; otherwise stale `repo-events` carry paths the renderer no longer
    // tracks until the next listRepos reconciles.
    await disposeRepoWatchers();
    await setWatchedConception(picked, { isAnother });
    // Re-point perf recording at the new conception. Records live under
    // `<conception>/.condash/perf/`, so without this a session left recording
    // across a conception switch keeps writing into the previous tree.
    await syncPerfLogging(picked);
    // Re-point the tab-mention scan too, or tabs would keep being suggested
    // projects from the tree the user just left.
    setMentionConception(picked);
    opts.onConceptionPicked(picked);
    fireRecentsChange();
    return opened;
  }

  ipcMain.handle('pickConceptionPath', async (event) => {
    requireMainWindowSender(event);
    const askedBy = currentPage();
    const result = await dialog.showOpenDialog({
      title: 'Choose conception directory',
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;

    const opened = await switchFrom(askedBy, () => switchConception(toPosix(result.filePaths[0])));
    if (opened) lastPickedConceptionPath = opened.path;
    return opened;
  });

  ipcMain.handle('isConceptionOpen', (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('isConceptionOpen', path);
    return isConceptionOpen(path);
  });

  /**
   * Switch the active conception to one of the recents (e.g. driven by the
   * File → Open Recent menu). Same effect as `pickConceptionPath`'s success
   * branch — promotes the picked path to the head of recents, swaps the
   * watchers, broadcasts. Returns the path in use so the renderer can re-render
   * against the new conception without a second `getConceptionPath` round-trip.
   */
  ipcMain.handle('openConception', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('openConception', path);
    const askedBy = currentPage();
    // The conception of the session is the trust root every bounded handler measures
    // against, so this handler must not accept an arbitrary directory from
    // the renderer (a compromised renderer pointing it at `/` would unbound
    // every "bounded" read/write). Realpath the candidate, refuse filesystem
    // roots outright, and require the same conception markers the detector
    // uses everywhere else: a `projects/` tree or one of the three recognised
    // config files. Recents and the picker flow both pass — they reference
    // directories that carry the markers.
    let real: string;
    try {
      real = await fs.realpath(path);
    } catch {
      throw new Error('openConception: path does not resolve');
    }
    if (parse(real).root === real) {
      throw new Error('openConception: refusing a filesystem root');
    }
    const state = await detectConceptionState(real);
    if (!state.pathExists || (!state.hasProjects && !state.hasConfiguration)) {
      throw new Error('openConception: path does not look like a conception');
    }
    const opened = await switchFrom(askedBy, () => switchConception(toPosix(real)));
    if (!opened) throw new Error('openConception: the page that asked was reloaded');
    return opened;
  });

  ipcMain.handle('getRecentConceptionPaths', async (event) => {
    requireMainWindowSender(event);
    const { recentConceptionPaths } = await readSettings();
    return recentConceptionPaths;
  });

  ipcMain.handle('clearRecentConceptionPaths', async (event) => {
    requireMainWindowSender(event);
    await updateSettings((cur) => ({ ...cur, recentConceptionPaths: [] }));
    fireRecentsChange();
  });

  ipcMain.handle('removeRecentConceptionPath', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('removeRecentConceptionPath', path);
    await updateSettings((cur) => ({
      ...cur,
      recentConceptionPaths: removeRecent(cur.recentConceptionPaths, path),
    }));
    fireRecentsChange();
  });

  ipcMain.handle('openConceptionDirectory', async (event) => {
    requireMainWindowSender(event);
    const { lastConceptionPath: conceptionPath } = await readSettings();
    if (!conceptionPath) return;
    const error = await shell.openPath(conceptionPath);
    if (error) throw new Error(error);
  });

  ipcMain.handle('openExternal', async (event, target: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('openExternal', target);
    // shell.openExternal already filters non-http/https on most platforms but
    // we additionally clamp to safe schemes here so a hostile pty can't pop a
    // file:// or jar: handler. Local paths must go through `openPath`.
    if (!/^(https?|mailto):/i.test(target)) {
      throw new Error('openExternal: only http(s)/mailto schemes are allowed');
    }
    await shell.openExternal(target);
  });

  ipcMain.handle('openPath', async (event, target: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('openPath', target);
    // Reject anything that looks like a URL — the renderer should call
    // openExternal for those. One letter is a Windows drive, not a scheme.
    if (/^[a-z][a-z0-9+\-.]+:/i.test(target)) {
      throw new Error('openPath: target must be a path, not a URL');
    }
    // Bound to the workspace roots (+ the settings.json exemption) — the
    // legit callers pass the conception config, the global settings.json,
    // and deliverable files (project tree or a configured worktree). Only
    // openInEditor stays an unbounded shell-out, documented in path-bounds.
    const real = await requireOpenablePath(target);
    const error = await shell.openPath(real);
    if (error) throw new Error(error);
  });

  // Reveal a file/dir in the OS file manager, selected in its parent folder.
  // Delegates to Electron's shell (no shell expansion, no command-injection
  // vector) but is still bounded to the workspace roots: the legit callers
  // (tree panes, viewer headers) all pass paths inside the
  // conception or a configured worktree.
  ipcMain.handle('showInFolder', async (event, target: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('showInFolder', target);
    const real = await requireOpenablePath(target);
    shell.showItemInFolder(real);
  });

  ipcMain.handle('quitApp', (event) => {
    requireMainWindowSender(event);
    app.quit();
  });

  ipcMain.handle('closeWindow', (event) => {
    requireMainWindowSender(event);
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle('reloadWindow', (event) => {
    requireMainWindowSender(event);
    event.sender.reload();
  });

  ipcMain.handle('getAppInfo', (event) => {
    requireMainWindowSender(event);
    return {
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
    };
  });

  ipcMain.handle('readHelpDoc', (event, name: string) => {
    requireMainWindowSender(event);
    return readHelpDoc(name);
  });
}
