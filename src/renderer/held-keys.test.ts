import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isHeldFromElsewhere, trackHeldKeys } from './held-keys';

const button = {} as EventTarget;
const terminal = {} as EventTarget;
const otherTerminal = {} as EventTarget;

describe('isHeldFromElsewhere', () => {
  let listeners: Record<string, (event: unknown) => void>;
  const send = (type: 'keydown' | 'keyup', target: EventTarget, repeat = false): KeyboardEvent => {
    const event = { code: 'Enter', target, repeat } as KeyboardEvent;
    listeners[type](event);
    return event;
  };
  const isIgnored = (target: EventTarget, repeat: boolean): boolean =>
    isHeldFromElsewhere(send('keydown', target, repeat));

  beforeEach(() => {
    listeners = {};
    vi.stubGlobal('window', {
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        listeners[type] = listener;
      },
    });
    trackHeldKeys();
    listeners.blur({});
  });

  it('ignores the repeats of a key pressed elsewhere until its release', () => {
    expect(isIgnored(button, false)).toBe(false);
    expect(isIgnored(terminal, true)).toBe(true);
    expect(isIgnored(terminal, true)).toBe(true);
    send('keyup', terminal);
    expect(isIgnored(terminal, false)).toBe(false);
    expect(isIgnored(terminal, true)).toBe(false);
    expect(isIgnored(otherTerminal, true)).toBe(true);
  });

  it('takes a new press when the release was never seen', () => {
    send('keydown', button);
    expect(isIgnored(terminal, false)).toBe(false);
    expect(isIgnored(terminal, true)).toBe(false);
  });

  it('takes a press marked as a repeat after the window lost the focus', () => {
    send('keydown', button);
    listeners.blur({});
    expect(isIgnored(terminal, true)).toBe(false);
    expect(isIgnored(terminal, true)).toBe(false);
  });
});
