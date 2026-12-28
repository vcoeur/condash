import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clampPaneHeight } from './persistence';
import { createResizeHandlers, stepOfKey } from './resize';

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

/** The handlers over plain signals, and what they saved. */
function setUp(savedHeight: number) {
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
  return { handlers, saved, splitRatio };
}

/** Drag the height handle through `positions`; returns the saved height. */
function dragHeight(savedHeight: number, positions: number[]): number {
  const { handlers, saved } = setUp(savedHeight);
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

describe('the arrows on a divider', () => {
  const press = (key: string, modifiers = {}) =>
    stepOfKey({ key, ...modifiers } as KeyboardEvent, 'ArrowDown', 'ArrowUp');

  it('move by one step, and only without a modifier', () => {
    expect(press('ArrowUp')).toBe(20);
    expect(press('ArrowDown')).toBe(-20);
    expect(press('ArrowLeft')).toBe(0);
    expect(press('ArrowUp', { ctrlKey: true })).toBe(0);
  });

  it('stop at the limits of the height, and keep a height that the window caps', () => {
    const { handlers, saved } = setUp(130);
    handlers.changeHeightBy(-20);
    expect(saved()).toBe(120);
    const capped = setUp(900);
    capped.handlers.changeHeightBy(20);
    expect(capped.saved()).toBe(900);
    capped.handlers.changeHeightBy(-20);
    expect(capped.saved()).toBe(320);
  });

  it('stop at the limits of the columns', () => {
    const { handlers, splitRatio } = setUp(200);
    const container = { getBoundingClientRect: () => ({ width: 200 }) } as HTMLElement;
    handlers.changeSplitBy(20, container);
    expect(splitRatio()).toBeCloseTo(0.6);
    for (let presses = 0; presses < 9; presses++) handlers.changeSplitBy(20, container);
    expect(splitRatio()).toBe(0.85);
  });
});
