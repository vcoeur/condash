import type { Setter } from 'solid-js';
import { clampPaneHeight, MAX_SPLIT_RATIO, MIN_SPLIT_RATIO, writeLayout } from './persistence';

/** A press on the height handle that moves less than this is a slip, not a drag. */
const DRAG_THRESHOLD_PX = 3;

/** How far one press of an arrow key moves a divider. */
const KEY_STEP_PX = 20;

/** The pixels that an arrow key moves a divider by, or 0 for any other key. */
export function stepOfKey(event: KeyboardEvent, lessKey: string, moreKey: string): number {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return 0;
  if (event.key === lessKey) return -KEY_STEP_PX;
  return event.key === moreKey ? KEY_STEP_PX : 0;
}

export interface ResizeDeps {
  /** The user's chosen height, the one that is persisted. */
  savedPaneHeight: () => number;
  setSavedPaneHeight: Setter<number>;
  /** The chosen height capped to the current window. */
  paneHeight: () => number;
  setWindowHeight: Setter<number>;
  splitRatio: () => number;
  setSplitRatio: Setter<number>;
  /** Re-fit every live terminal to its host — called on every drag tick so the
   *  canvas tracks the dragged divider in real time. The controller owns the
   *  guarded fit (`fitWhenReady`): a drag can take a host to zero height, where
   *  `proposeDimensions()` clamps to a degenerate 2×1 grid that must never reach
   *  the pty. */
  refitAll: () => void;
}

/** Splitter + height drag handlers + window-resize listener for the
 *  bottom terminal pane. Ratio + height are persisted to localStorage on
 *  drag-end. Each drag installs window-level move/up listeners that clean
 *  up after themselves. */
export function createResizeHandlers(deps: ResizeDeps): {
  startSplitterDrag: (e: MouseEvent, container: HTMLElement) => void;
  startHeightDrag: (e: MouseEvent) => void;
  /** Change the height of the pane, as a drag of that many pixels does. */
  changeHeightBy: (pixels: number) => void;
  /** Change the width of the left column, as a drag of that many pixels does. */
  changeSplitBy: (pixels: number, container: HTMLElement) => void;
  onWindowResize: () => void;
} {
  // fit() only calls term.resize() when the computed cols/rows actually change,
  // and term.onResize (→ termResize IPC) fires only on a real change — so an
  // unchanged drag tick sends no pty resize.
  const refit = (): void => deps.refitAll();

  // Coalesce the per-mousemove refit to one call per animation frame: a splitter
  // drag fires mousemove far faster than 60 fps, and each fit() measures char
  // cells (a layout read). The signal-driven CSS resize still tracks the pointer
  // synchronously; only the xterm canvas fit is throttled to the frame.
  let refitRaf: number | null = null;
  const scheduleRefit = (): void => {
    if (refitRaf !== null) return;
    refitRaf = requestAnimationFrame(() => {
      refitRaf = null;
      refit();
    });
  };
  const cancelScheduledRefit = (): void => {
    if (refitRaf === null) return;
    cancelAnimationFrame(refitRaf);
    refitRaf = null;
  };

  const persist = (): void => {
    writeLayout({ paneHeight: deps.savedPaneHeight(), splitRatio: deps.splitRatio() });
  };

  const setRatio = (ratio: number): void => {
    deps.setSplitRatio(Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio)));
    scheduleRefit();
  };
  const setHeight = (height: number): void => {
    const next = clampPaneHeight(height, window.innerHeight);
    // No visible change: keep a saved height the window is currently capping.
    if (next === deps.paneHeight()) return;
    deps.setSavedPaneHeight(next);
    scheduleRefit();
  };

  const changeHeightBy = (pixels: number): void => {
    setHeight(deps.paneHeight() + pixels);
    persist();
  };
  const changeSplitBy = (pixels: number, container: HTMLElement): void => {
    setRatio(deps.splitRatio() + pixels / container.getBoundingClientRect().width);
    persist();
  };

  const startSplitterDrag = (startEvent: MouseEvent, container: HTMLElement): void => {
    if (startEvent.button !== 0) return;
    startEvent.preventDefault();
    const rect = container.getBoundingClientRect();
    const onMove = (e: MouseEvent) => {
      setRatio((e.clientX - rect.left) / rect.width);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      // Settle the final size exactly, dropping any frame still pending.
      cancelScheduledRefit();
      refit();
      persist();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startHeightDrag = (startEvent: MouseEvent): void => {
    if (startEvent.button !== 0) return;
    startEvent.preventDefault();
    const startY = startEvent.clientY;
    const startHeight = deps.paneHeight();
    let dragging = false;
    const onMove = (e: MouseEvent) => {
      const delta = startY - e.clientY;
      if (Math.abs(delta) >= DRAG_THRESHOLD_PX) dragging = true;
      if (dragging) setHeight(startHeight + delta);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      // Settle the final size exactly, dropping any frame still pending.
      cancelScheduledRefit();
      refit();
      persist();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // The height is applied to the DOM first, so one refit measures the final host.
  const onWindowResize = (): void => {
    deps.setWindowHeight(window.innerHeight);
    refit();
  };

  return { startSplitterDrag, startHeightDrag, changeHeightBy, changeSplitBy, onWindowResize };
}
