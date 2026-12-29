// Shared xterm mounting helper. Both the bottom "My terms" pane and the
// Code pane's inline runner rows attach an xterm to a host element and stream
// data through the same termWrite / termResize / onTermData IPC. Putting the
// setup in one place avoids drift between the two surfaces.

import { Terminal, type FontWeight, type IDecoration, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { SerializeAddon } from '@xterm/addon-serialize';
import { ImageAddon } from '@xterm/addon-image';
import { LigaturesAddon } from '@xterm/addon-ligatures';
import '@xterm/xterm/css/xterm.css';

import type { TerminalXtermPrefs } from '@shared/types';
import { isHeldFromElsewhere } from './held-keys';
import { liveTerms } from './xterm-registry';
import { PromptDecorations } from './prompt-decorations';
import { webglPool, type WebglSlot } from './webgl-pool';
import { terminalDocumentLinks } from './terminal-document-links';

export type XtermPrefs = TerminalXtermPrefs;

export interface MountedTerm {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  serialize: SerializeAddon;
  /** Cwd parsed from OSC 7 (`file://host/path`). null until the shell emits one. */
  cwd: () => string | null;
  /** Subscribe to cwd changes (OSC 7). Returns an unsubscribe fn. */
  onCwdChange(handler: (cwd: string) => void): () => void;
  /** Most recent window title from OSC 0 / OSC 2, with the harness status
   * glyph (spinner / idle marker) stripped. null until a title is emitted. */
  termTitle: () => string | null;
  /** Subscribe to window-title changes (OSC 0 / 2). Fires only when the
   * cleaned title text changes — spinner-frame churn is coalesced. Returns an
   * unsubscribe fn. */
  onTitleChange(handler: (title: string) => void): () => void;
  /** Whether the running program reports itself busy via OSC 9;4 progress
   * (state ≠ 0). false until a progress report says otherwise. */
  progressBusy: () => boolean;
  /** Subscribe to OSC 9;4 busy/idle transitions. Returns an unsubscribe fn. */
  onProgressChange(handler: (busy: boolean) => void): () => void;
  /** Most recent prompt's exit code, if OSC 133 D was emitted. */
  lastExitCode: () => number | null;
  /** Lines (0-based, absolute buffer rows) where prompts begin (OSC 133 A). */
  promptLines: () => readonly number[];
  /** Scroll the active xterm to the previous (-1) or next (+1) prompt boundary. */
  jumpToPrompt(direction: -1 | 1): void;
  /** Re-read the current CSS theme tokens (--bg-elevated / --text) and apply
   * to this xterm. Called when the renderer flips light/dark so live terminals
   * pick up the new palette without a re-attach. User color overrides from
   * `XtermPrefs` win over the CSS fallback. */
  refreshTheme(prefs?: XtermPrefs): void;
  /** Report whether this terminal is currently visible so the shared WebGL
   * pool keeps visible terminals GPU-rendered and evicts long-hidden ones'
   * contexts (review F1 — the ~16-tab GPU-context cliff). Idempotent. */
  setVisible(visible: boolean): void;
  /** Whether a snapshot would lose an image of the normal screen: the serialize
   *  addon knows only text. An image of the alternate screen does not count: its
   *  program draws it again. */
  holdsImages(): boolean;
  /** Write output, and count it in `unparsed` until xterm has parsed it. */
  write(data: string, done?: () => void): void;
  /** What xterm has not parsed yet, in order: an image decodes asynchronously, and
   *  the text after it waits. A snapshot does not hold it. */
  unparsed(): readonly { data: string }[];
  /** Tear down the xterm. Idempotent — safe to call from both onCleanup and
   * an explicit detach (e.g. when re-siding a session). */
  dispose(): void;
}

interface MountOptions {
  /** Pixel font size — bottom pane uses 12, inline Code-pane runners use 12 too
   * but expose this so future tweaks don't have to fork the helper. */
  fontSize?: number;
  /** Buffered tail to write before live data starts arriving. Comes from
   * `termAttach` when re-attaching to an existing pty. */
  replay?: string;
  /** The pty's current winsize, from main. Without it the Terminal is built at
   * xterm's 80×24 constructor default and `replay` is parsed into that grid —
   * which is only ever the right size by accident. It matters most for a
   * full-screen TUI: `replay` then holds an alternate-screen frame drawn for the
   * pty's width, the alternate buffer never reflows on resize
   * (`Buffer._isReflowEnabled` returns `_hasScrollback`, false there), so the
   * frame is wrapped on write and frozen wrong — no later fit can repair it and
   * only a fresh repaint from the program can. Constructing at the pty's own
   * geometry makes the replay land intact instead. */
  geometry?: { cols: number; rows: number };
  /** Theme override; defaults to reading CSS custom properties. */
  theme?: ITheme;
  /** User-configured xterm preferences from settings.json. Overrides
   * fontSize / theme when set. */
  prefs?: XtermPrefs;
  /** Renderer-side custom key hook. Return false to swallow. Stacked with the
   * built-in copy/paste handler — built-ins still run first. */
  onCustomKey?: (ev: KeyboardEvent) => boolean;
}

// The live-terminal registry + refreshAllXtermThemes live in the leaf module
// `xterm-registry.ts` (no `@xterm/*` import) so use-theme can repaint terminals
// without pulling xterm into the boot chunk. mountXterm registers each term in
// `liveTerms` (added on mount, pruned on dispose).

/** The terminal colours of the active theme. A theme without `--term-*` colours
 *  leaves them undefined, and xterm keeps its own. */
function themeFromCss(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string): string | undefined =>
    css.getPropertyValue(name).trim() || undefined;
  return {
    background: token('--bg-elevated') ?? '#1f1f23',
    foreground: token('--text') ?? '#ececf1',
    cursor: token('--term-cursor'),
    cursorAccent: token('--term-cursor-ink'),
    selectionBackground: token('--term-selection'),
    black: token('--term-black'),
    red: token('--term-red'),
    green: token('--term-green'),
    yellow: token('--term-yellow'),
    blue: token('--term-blue'),
    magenta: token('--term-magenta'),
    cyan: token('--term-cyan'),
    white: token('--term-white'),
    brightBlack: token('--term-bright-black'),
    brightRed: token('--term-bright-red'),
    brightGreen: token('--term-bright-green'),
    brightYellow: token('--term-bright-yellow'),
    brightBlue: token('--term-bright-blue'),
    brightMagenta: token('--term-bright-magenta'),
    brightCyan: token('--term-bright-cyan'),
    brightWhite: token('--term-bright-white'),
  };
}

/** The user's own terminal colours over those of the theme. */
function buildTheme(prefs: XtermPrefs | undefined, fallback: ITheme): ITheme {
  const colors = (prefs?.colors ?? {}) as Record<string, string | undefined>;
  return {
    background: colors.background ?? fallback.background,
    foreground: colors.foreground ?? fallback.foreground,
    cursor: colors.cursor ?? fallback.cursor,
    cursorAccent: colors.cursor_accent ?? fallback.cursorAccent,
    selectionBackground: colors.selection_background ?? fallback.selectionBackground,
    black: colors.black ?? fallback.black,
    red: colors.red ?? fallback.red,
    green: colors.green ?? fallback.green,
    yellow: colors.yellow ?? fallback.yellow,
    blue: colors.blue ?? fallback.blue,
    magenta: colors.magenta ?? fallback.magenta,
    cyan: colors.cyan ?? fallback.cyan,
    white: colors.white ?? fallback.white,
    brightBlack: colors.bright_black ?? fallback.brightBlack,
    brightRed: colors.bright_red ?? fallback.brightRed,
    brightGreen: colors.bright_green ?? fallback.brightGreen,
    brightYellow: colors.bright_yellow ?? fallback.brightYellow,
    brightBlue: colors.bright_blue ?? fallback.brightBlue,
    brightMagenta: colors.bright_magenta ?? fallback.brightMagenta,
    brightCyan: colors.bright_cyan ?? fallback.brightCyan,
    brightWhite: colors.bright_white ?? fallback.brightWhite,
  };
}

/** Clipboard text of an OSC 52 write, or null when there is nothing to write.
 * A read request (`?`) is not base64, so it gives null and no answer: whatever
 * is sent back lands on the shell's input line, and a file shown with `cat` can
 * send the request. */
function clipboardWrite(data: string): string | null {
  const separator = data.indexOf(';');
  const selection = data.slice(0, separator);
  // `selection` can name several targets; none means the default one.
  if (separator < 0 || (selection !== '' && !/[cp]/.test(selection))) return null;
  try {
    const bytes = Uint8Array.from(atob(data.slice(separator + 1)), (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes) || null;
  } catch {
    return null;
  }
}

/** Build an xterm bound to a session id, attach it to the given host element,
 * wire write/resize/data handlers + Ctrl+C-copy / Ctrl+V-paste, and replay
 * any buffered tail. The caller still owns visibility (display: none/flex)
 * and focus management. */
declare global {
  interface Window {
    /** Test-only registry of live DOM Terminals keyed by session id. Populated
     *  by `mountXterm` so Playwright tests can read buffer text without
     *  depending on the active renderer (DOM vs canvas/WebGL). */
    __condashXterms?: Map<string, Terminal>;
    /** Test-only ordered log of session ids passed to `refreshSession` (manual
     *  Refresh or auto-refresh-on-switch). Populated by the controller only when
     *  the `data-test-xterm-registry` opt-in is set, so Playwright can assert a
     *  repaint fired without racing the fleeting resize nudge. */
    __condashRefreshLog?: string[];
    /** Test-only repaint counters: how many repaints the terminal pane has
     *  started, and how many have fully finished — nudge dip restored, trailing
     *  fit run. Populated by the controller only when the
     *  `data-test-xterm-registry` opt-in is set. A test that has to observe a
     *  *settled* grid cannot poll the geometry for it: for the length of a
     *  nudge's hold the terminal, the pty and the frame the program painted all
     *  agree on the dipped `rows - 1`, so a mid-nudge grid is indistinguishable
     *  from a finished one. Waiting for `settled` to catch `started` is the
     *  signal that no further resize is pending. */
    __condashRepaints?: { started: number; settled: number };
  }
}

export function mountXterm(
  hostElement: HTMLElement,
  sessionId: string,
  options: MountOptions = {},
): MountedTerm {
  const prefs = options.prefs ?? {};
  const fallbackTheme = options.theme ?? themeFromCss();

  const term = new Terminal({
    // Omitted (not passed as undefined) when the caller has no geometry, so
    // xterm keeps its own defaults rather than seeing an explicit undefined.
    ...(options.geometry ?? {}),
    fontFamily: prefs.font_family ?? 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontSize: prefs.font_size ?? options.fontSize ?? 12,
    lineHeight: prefs.line_height ?? 1.0,
    letterSpacing: prefs.letter_spacing ?? 0,
    fontWeight: (prefs.font_weight ?? 'normal') as FontWeight,
    fontWeightBold: (prefs.font_weight_bold ?? 'bold') as FontWeight,
    theme: buildTheme(prefs, fallbackTheme),
    cursorBlink: prefs.cursor_blink ?? true,
    cursorStyle: prefs.cursor_style ?? 'block',
    scrollback: prefs.scrollback ?? 5000,
    drawBoldTextInBrightColors: false,
    allowProposedApi: true,
  });

  const documentLinks = terminalDocumentLinks(term, hostElement, sessionId);
  term.options.linkHandler = documentLinks.handler;

  // ---- core addons ----
  const fit = new FitAddon();
  term.loadAddon(fit);

  const search = new SearchAddon();
  term.loadAddon(search);

  const serialize = new SerializeAddon();
  term.loadAddon(serialize);

  // Bare URLs retain the browser route; labelled OSC 8 uses linkHandler above.
  term.loadAddon(new WebLinksAddon((event, uri) => documentLinks.openBareUrl(event, uri)));

  // Paths and project names in plain text take the lowest link priority:
  // registered after the WebLinksAddon so OSC 8 and bare URLs keep their ranges,
  // and xterm drops intersecting lower-priority provider links.
  term.registerLinkProvider(documentLinks.pathProvider);

  // Unicode 11 width tables.
  const unicode11 = new Unicode11Addon();
  term.loadAddon(unicode11);
  try {
    term.unicode.activeVersion = '11';
  } catch {
    /* unicode service not ready yet — Unicode11Addon registers it; ignore */
  }

  // Inline image protocols (sixel + iTerm).
  const images = new ImageAddon();
  try {
    term.loadAddon(images);
  } catch {
    /* image addon optional */
  }

  // A change of screen deletes the images of the alternate one, so those left when
  // it opens are on the normal screen, below it.
  let imagesBelow = false;
  term.buffer.onBufferChange(() => (imagesBelow = images.storageUsage > 0));

  const unparsed: { data: string }[] = [];
  const write = (data: string, done?: () => void): void => {
    unparsed.push({ data });
    try {
      term.write(data, () => {
        unparsed.shift();
        done?.();
      });
    } catch (error) {
      unparsed.pop(); // refused: xterm holds too much already
      throw error;
    }
  };

  // ---- write/data wiring + clipboard copy/paste (Ctrl+C / Ctrl+V) ----
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    // The Enter that asked for this terminal, still held down, would submit in it.
    if (isHeldFromElsewhere(ev)) {
      ev.preventDefault();
      return false;
    }
    const ctrl = ev.ctrlKey && !ev.metaKey;
    if (ctrl && !ev.shiftKey && !ev.altKey && (ev.key === 'c' || ev.key === 'C')) {
      const sel = term.getSelection();
      if (sel && sel.length > 0) {
        ev.preventDefault();
        void navigator.clipboard.writeText(sel).catch(() => undefined);
        term.clearSelection();
        return false;
      }
      return true;
    }
    // Ctrl+V: read the system clipboard in the main process and paste through
    // term.paste(), which applies bracketed-paste wrapping when the program
    // has that mode on (opencode's TUI relies on it to treat a multi-line
    // paste as one block). We can't lean on xterm.js's native paste here —
    // the Electron menu's paste role does not reliably deliver a paste event
    // to the hidden textarea. The read is in main (the clipboardReadText IPC)
    // because the page has no clipboard-read permission.
    if (ctrl && !ev.shiftKey && !ev.altKey && (ev.key === 'v' || ev.key === 'V')) {
      ev.preventDefault();
      void window.condash
        .clipboardReadText()
        .then((text) => {
          if (text) term.paste(text);
        })
        .catch(() => undefined);
      return false;
    }
    if (options.onCustomKey) return options.onCustomKey(ev);
    return true;
  });

  term.open(hostElement);

  // Register for test-only buffer inspection when the test harness has opted
  // in. This is the only reliable way to read terminal content regardless of
  // whether the active renderer is DOM or canvas/WebGL.
  if (document.body.hasAttribute('data-test-xterm-registry')) {
    if (!window.__condashXterms) window.__condashXterms = new Map();
    window.__condashXterms.set(sessionId, term);
  }

  // ---- WebGL renderer, pooled (best-effort; falls back to DOM) ----
  // Every mounted tab used to hold its own WebGL context; past ~16 tabs the GPU
  // force-loses contexts and the retry churn below fires in a storm (review F1).
  // The context now lives in the shared `webglPool`, which caps live contexts
  // and disposes the least-recently-visible terminal's context on overflow —
  // xterm reverts to its DOM renderer, no data loss. `attach`/`detach` build and
  // dispose the addon; the pool decides when each runs. On GPU context loss
  // (driver reset, not overflow) we rebuild on the next frame — but only if the
  // pool still wants this terminal live, so recovery can't smuggle us past the
  // cap. After two losses we give up and stay on the DOM renderer.
  let currentWebgl: WebglAddon | null = null;
  let webglRetries = 0;
  const webglSlot: WebglSlot = {
    attach() {
      if (currentWebgl) return;
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          if (currentWebgl === webgl) currentWebgl = null;
          if (webglRetries >= 2) return;
          webglRetries++;
          // Defer one frame so the GPU process can settle, then rebuild only if
          // the pool hasn't evicted us in the meantime.
          requestAnimationFrame(() => {
            if (!currentWebgl && webglPool.has(webglSlot)) webglSlot.attach();
          });
        });
        term.loadAddon(webgl);
        currentWebgl = webgl;
      } catch {
        /* GPU unavailable; keep the default DOM renderer */
      }
    },
    detach() {
      if (!currentWebgl) return;
      try {
        currentWebgl.dispose();
      } catch {
        /* already disposed */
      }
      currentWebgl = null;
    },
  };
  webglPool.touch(webglSlot);

  // ---- ligatures (gated; loads font-ligatures behind the scenes) ----
  if (prefs.ligatures) {
    try {
      term.loadAddon(new LigaturesAddon());
    } catch {
      /* font scan failed; not fatal */
    }
  }

  // A replay is output from before: its clipboard writes must not replace what
  // the user copied since. xterm calls back before it parses the next chunk.
  let replaying = Boolean(options.replay);
  term.parser.registerOscHandler(52, (data) => {
    const text = replaying ? null : clipboardWrite(data);
    // Refused while the window does not have the focus. An exception here would stop
    // the parser for good.
    if (text) void navigator.clipboard?.writeText(text).catch(() => undefined);
    return true;
  });
  if (options.replay) write(options.replay, () => (replaying = false));

  term.onData((data) => {
    void window.condash.termWrite(sessionId, data);
  });
  term.onResize(({ cols, rows }) => {
    void window.condash.termResize(sessionId, cols, rows);
  });

  // ---- OSC 7 cwd tracking ----
  let cwd: string | null = null;
  const cwdHandlers = new Set<(cwd: string) => void>();
  term.parser.registerOscHandler(7, (data) => {
    // Format: file://host/path-with-percent-encoded-bytes
    const match = /^file:\/\/[^/]*(\/.*)$/.exec(data);
    if (!match) return false;
    try {
      const decoded = decodeURIComponent(match[1]);
      cwd = decoded;
      for (const h of cwdHandlers) h(decoded);
    } catch {
      /* malformed payload */
    }
    return true;
  });

  // ---- OSC 0 / OSC 2 window-title tracking ----
  // Harnesses announce a human summary of what the session is doing via the
  // window title — Claude Code emits OSC 0 like "✳ Ask about the weather".
  // xterm.js routes both OSC 0 and OSC 2 to `onTitleChange`. We strip the
  // leading status glyph (the idle ✳ and the ⠂/⠐ spinner frames that cycle
  // every animation tick) and coalesce: downstream handlers fire only when the
  // cleaned text actually changes, so spinner churn never reaches the tab —
  // this dedupe is the debounce, so no timer is needed.
  let title: string | null = null;
  const titleHandlers = new Set<(title: string) => void>();
  // Strip leading whitespace + symbol/"other" glyphs (spinner ⠂⠐, idle ✳),
  // but keep ASCII punctuation so path-like titles survive intact.
  const cleanTitle = (raw: string): string =>
    raw.replace(/^[\p{White_Space}\p{S}\p{C}]+/u, '').trim();
  term.onTitleChange((raw) => {
    const next = cleanTitle(raw);
    if (!next || next === title) return;
    title = next;
    for (const handler of titleHandlers) handler(next);
  });

  // ---- OSC 9;4 progress → tab busy/idle ----
  // ConEmu's progress protocol (`ESC ] 9 ; 4 ; <state> ; <pct> BEL`): state 0
  // clears (idle); 1/2/4 are determinate/error/paused; 3 is indeterminate.
  // Harnesses use it as a coarse busy signal — Claude emits 9;4;3 while working
  // and 9;4;0 when idle — so we collapse it to one busy flag and drop the
  // percentage. Non-progress OSC 9 (e.g. iTerm2 notifications) falls through.
  let busy = false;
  const busyHandlers = new Set<(busy: boolean) => void>();
  term.parser.registerOscHandler(9, (data) => {
    const parts = data.split(';');
    if (parts[0] !== '4') return false;
    const state = Number(parts[1]);
    const next = Number.isFinite(state) && state !== 0;
    if (next === busy) return true;
    busy = next;
    for (const handler of busyHandlers) handler(next);
    return true;
  });

  // ---- OSC 133 prompt boundary tracking ----
  // A = prompt-start, B = prompt-end (input begins), C = command-start (output
  // begins), D = command-end + optional exit code: "133;D;<exit>".
  // The prompt-line + decoration bookkeeping lives in PromptDecorations
  // (prompt-decorations.ts) so it stays index-aligned and scrollback-bounded —
  // the previous inline version pushed a second decoration entry per command,
  // growing the list for the life of the tab.
  let lastExitCode: number | null = null;
  const makePromptDecoration = (line: number, exit: number | null): IDecoration | null => {
    try {
      const marker = term.registerMarker(
        line - (term.buffer.active.baseY + term.buffer.active.cursorY),
      );
      if (!marker) return null;
      const dec = term.registerDecoration({ marker, x: 0, width: 1, layer: 'top' });
      if (!dec) return null;
      dec.onRender((el) => {
        // CSS tokens, not hex literals, so the marker colours flip with the
        // theme (the decoration element lives in the document, so `var()`
        // resolves live — no getComputedStyle snapshot needed). Success /
        // failure reuse the palette's running-green and warn-red.
        const colour =
          exit === null ? 'var(--accent)' : exit === 0 ? 'var(--col-running)' : 'var(--warn)';
        el.style.background = colour;
        el.style.opacity = '0.85';
        el.style.borderRadius = '1px';
      });
      return dec;
    } catch {
      /* decoration failures are non-fatal */
      return null;
    }
  };
  const prompts = new PromptDecorations<IDecoration>(makePromptDecoration);
  term.parser.registerOscHandler(133, (data) => {
    const parts = data.split(';');
    const kind = parts[0];
    const buf = term.buffer.active;
    const line = buf.baseY + buf.cursorY;
    if (kind === 'A') {
      prompts.start(line, lastExitCode, buf.baseY);
    } else if (kind === 'D') {
      const code = parts[1] !== undefined ? Number(parts[1]) : null;
      lastExitCode = Number.isFinite(code) ? (code as number) : null;
      // Recolour the most recent prompt with the resolved exit code.
      prompts.end(lastExitCode);
    }
    // 'B' (prompt-end) and 'C' (command-start) currently only used as data
    // boundaries; no decoration needed.
    return true;
  });

  const jumpToPrompt = (direction: -1 | 1): void => {
    const buf = term.buffer.active;
    const cursorAbs = buf.baseY + buf.cursorY;
    const sorted = [...prompts.promptLines()].sort((a, b) => a - b);
    let target: number | null = null;
    if (direction < 0) {
      for (let i = sorted.length - 1; i >= 0; i--) {
        if (sorted[i] < cursorAbs) {
          target = sorted[i];
          break;
        }
      }
    } else {
      for (const line of sorted) {
        if (line > cursorAbs) {
          target = line;
          break;
        }
      }
    }
    if (target === null) return;
    // scrollToLine takes a viewport-relative offset; convert.
    term.scrollToLine(Math.max(0, target - term.rows + 1));
  };

  // Track the user-prefs override so refreshTheme can re-merge against the
  // freshly-read CSS tokens after a light/dark flip.
  let activePrefs: XtermPrefs = prefs;
  const refreshTheme = (next?: XtermPrefs): void => {
    if (next) activePrefs = next;
    term.options.theme = buildTheme(activePrefs, themeFromCss());
  };

  let disposed = false;
  const mounted: MountedTerm = {
    term,
    fit,
    search,
    serialize,
    cwd: () => cwd,
    onCwdChange: (handler) => {
      cwdHandlers.add(handler);
      return () => cwdHandlers.delete(handler);
    },
    termTitle: () => title,
    onTitleChange: (handler) => {
      titleHandlers.add(handler);
      return () => titleHandlers.delete(handler);
    },
    progressBusy: () => busy,
    onProgressChange: (handler) => {
      busyHandlers.add(handler);
      return () => busyHandlers.delete(handler);
    },
    lastExitCode: () => lastExitCode,
    promptLines: () => prompts.promptLines(),
    jumpToPrompt,
    refreshTheme,
    setVisible(visible: boolean) {
      if (disposed) return;
      if (visible) webglPool.show(webglSlot);
      else webglPool.hide(webglSlot);
    },
    holdsImages: () =>
      images.storageUsage > 0 && (term.buffer.active.type === 'normal' || imagesBelow),
    write,
    unparsed: () => unparsed,
    dispose() {
      if (disposed) return;
      disposed = true;
      liveTerms.delete(mounted);
      window.__condashXterms?.delete(sessionId);
      // Drop our pool slot before term.dispose() (which disposes the WebglAddon).
      webglPool.remove(webglSlot);
      prompts.dispose();
      documentLinks.dispose();
      term.dispose();
    },
  };
  liveTerms.add(mounted);
  return mounted;
}
