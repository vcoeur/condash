import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clampPaneHeight } from './persistence';
import { createResizeHandlers } from './resize';

const WINDOW_HEIGHT = 400;

/** The two window events a drag listens to, driven by hand (no DOM here). */
const listeners = new Map<string, (event: { clientY: number }) => void>();

beforeEach(() => {
  listeners.clear();
  vi.stubGlobal('window', {
    innerHeight: WINDOW_HEIGHT,
    addEventListener: (type: string, listener: (event: { clientY: number }) => void) =>
      listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => vi.unstubAllGlobals());

/** Drag the height handle through `positions`; returns the saved height. */
function dragHeight(savedHeight: number, positions: number[]): number {
  const [saved, setSaved] = createSignal(savedHeight);
  const [splitRatio, setSplitRatio] = createSignal(0.5);
  const handlers = createResizeHandlers({
    savedPaneHeight: saved,
    setSavedPaneHeight: setSaved,
    paneHeight: () => clampPaneHeight(saved(), WINDOW_HEIGHT),
    setWindowHeight: () => WINDOW_HEIGHT,
    splitRatio,
    setSplitRatio,
    refitAll: () => {},
  });
  handlers.startHeightDrag({ button: 0, clientY: 100, preventDefault: () => {} } as MouseEvent);
  for (const clientY of positions) listeners.get('mousemove')!({ clientY });
  listeners.get('mouseup')!({ clientY: positions.at(-1) ?? 100 });
  return saved();
}

describe('terminal height drag', () => {
  it('keeps the saved height when the press slips by less than 3 px', () => {
    // 900 is taller than this window can show: a slip must not replace it by the cap.
    expect(dragHeight(900, [101, 102, 98])).toBe(900);
    expect(dragHeight(200, [102, 100])).toBe(200);
  });

  it('follows the pointer from the third pixel, also back over the start', () => {
    expect(dragHeight(200, [103])).toBe(197);
    expect(dragHeight(200, [90, 99])).toBe(201);
  });
});
