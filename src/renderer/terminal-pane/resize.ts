import type { Setter } from 'solid-js';
import { clampPaneHeight, MAX_SPLIT_RATIO, MIN_SPLIT_RATIO, writeLayout } from './persistence';

/** A press on the height handle that moves less than this is a slip, not a drag. */
const DRAG_THRESHOLD_PX = 3;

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

  const startSplitterDrag = (startEvent: MouseEvent, container: HTMLElement): void => {
    if (startEvent.button !== 0) return;
    startEvent.preventDefault();
    const rect = container.getBoundingClientRect();
    const onMove = (e: MouseEvent) => {
      const ratio = (e.clientX - rect.left) / rect.width;
      const clamped = Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio));
      deps.setSplitRatio(clamped);
      scheduleRefit();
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
      if (!dragging) return;
      const next = clampPaneHeight(startHeight + delta, window.innerHeight);
      // No visible change: keep a saved height the window is currently capping.
      if (next === deps.paneHeight()) return;
      deps.setSavedPaneHeight(next);
      scheduleRefit();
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

  return { startSplitterDrag, startHeightDrag, onWindowResize };
}
