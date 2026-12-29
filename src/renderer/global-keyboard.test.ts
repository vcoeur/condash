/** Handler-wiring tests for the global keyboard listener, driven through a stub document. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { LayoutState, TerminalPrefs } from '@shared/types';
import type { TerminalBridge } from './terminal-bridge';
import type { TerminalPaneHandle } from './terminal-pane';

interface FakeEvent extends KeyboardEvent {
  preventDefault: ReturnType<typeof vi.fn>;
  stopPropagation: ReturnType<typeof vi.fn>;
}

function keyEvent(init: { key: string; ctrlKey?: boolean; shiftKey?: boolean }): FakeEvent {
  return {
    key: init.key,
    ctrlKey: init.ctrlKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: false,
    metaKey: false,
    composedPath: () => [],
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as FakeEvent;
}

type Listener = (event: KeyboardEvent) => void;

/** Stub `document`, create the listener inside a Solid root, and hand back
 *  the registered handlers. Events are driven into the captured listeners —
 *  the unit under test is what the handler does with an event. */
async function createKeyboardHarness({
  terminalPrefs = {},
  toggleTerminal = () => undefined,
  setShortcutsOpen = () => undefined,
  handleScreenshotPaste = () => undefined,
}: {
  terminalPrefs?: TerminalPrefs;
  toggleTerminal?: () => void;
  setShortcutsOpen?: () => void;
  handleScreenshotPaste?: () => void;
} = {}) {
  const listeners: Record<string, Listener[]> = {};
  vi.stubGlobal('document', {
    addEventListener: (type: string, listener: Listener) => {
      (listeners[type] ??= []).push(listener);
    },
    removeEventListener: (type: string, listener: Listener) => {
      listeners[type] = (listeners[type] ?? []).filter((one) => one !== listener);
    },
  });
  const { createGlobalKeyboard } = await import('./global-keyboard');
  const dispose = createRoot((disposeRoot) => {
    createGlobalKeyboard({
      layout: () => ({ terminal: true }) as LayoutState,
      terminalPrefs: () => terminalPrefs,
      getTerminalHandle: () => ({}) as TerminalPaneHandle,
      toggleTerminal,
      bridge: { handleScreenshotPaste } as unknown as TerminalBridge,
      setSearchModalOpen: () => undefined,
      setShortcutsOpen,
    });
    return disposeRoot;
  });
  return {
    listeners,
    dispatchDown: (event: KeyboardEvent) => listeners.keydown.forEach((l) => l(event)),
    dispose,
  };
}

describe('global keyboard wiring', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps a matching screenshot paste, with the shortcut of the settings, from the terminal', async () => {
    const handleScreenshotPaste = vi.fn();
    const h = await createKeyboardHarness({
      terminalPrefs: { screenshot_paste_shortcut: 'Ctrl+Shift+Space' },
      handleScreenshotPaste,
    });
    const event = keyEvent({ key: ' ', ctrlKey: true, shiftKey: true });
    h.dispatchDown(event);
    expect(handleScreenshotPaste).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    h.dispose();
  });

  it('takes an empty shortcut for the default one', async () => {
    const toggleTerminal = vi.fn();
    const handleScreenshotPaste = vi.fn();
    const h = await createKeyboardHarness({
      terminalPrefs: { shortcut: '', screenshot_paste_shortcut: '' },
      toggleTerminal,
      handleScreenshotPaste,
    });
    h.dispatchDown(keyEvent({ key: '`', ctrlKey: true }));
    expect(toggleTerminal).toHaveBeenCalledTimes(1);
    h.dispatchDown(keyEvent({ key: 'V', ctrlKey: true, shiftKey: true }));
    expect(handleScreenshotPaste).toHaveBeenCalledTimes(1);
    h.dispose();
  });

  it('leaves the keys that match no shortcut untouched', async () => {
    const h = await createKeyboardHarness();
    for (const event of [
      keyEvent({ key: 'x' }),
      keyEvent({ key: ' ' }),
      keyEvent({ key: ' ', ctrlKey: true, shiftKey: true }),
    ]) {
      h.dispatchDown(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    h.dispose();
  });

  it('yields to a text field inside a shadow root', async () => {
    const setShortcutsOpen = vi.fn();
    const h = await createKeyboardHarness({ setShortcutsOpen });
    const host = { closest: () => null };
    const textarea = { closest: () => textarea };
    const typed = { ...keyEvent({ key: '?' }), target: host, composedPath: () => [textarea, host] };
    h.dispatchDown(typed as unknown as KeyboardEvent);
    expect(setShortcutsOpen).not.toHaveBeenCalled();
    h.dispatchDown(keyEvent({ key: '?' }));
    expect(setShortcutsOpen).toHaveBeenCalledTimes(1);
    h.dispose();
  });

  it('unregisters the listeners on disposal', async () => {
    const h = await createKeyboardHarness();
    expect(h.listeners.keydown).toHaveLength(1);
    h.dispose();
    expect(Object.values(h.listeners).flat()).toEqual([]);
  });
});
