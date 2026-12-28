import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isHeldFromElsewhere, trackHeldKeys } from './held-keys';

const button = {} as EventTarget;
const terminal = {} as EventTarget;
const otherTerminal = {} as EventTarget;

describe('isHeldFromElsewhere', () => {
  let listeners: Record<string, (event: unknown) => void>;
  const send = (
    type: 'keydown' | 'keyup',
    target: EventTarget,
    repeat = false,
    key = 'Enter',
  ): KeyboardEvent => {
    const event = {
      code: key,
      key,
      target,
      repeat,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as KeyboardEvent;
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

  it.each([
    ['Enter', true],
    [' ', true],
    ['Tab', false],
    ['ArrowDown', false],
    ['a', false],
  ])('stops %j held from elsewhere: %s', (key, isStopped) => {
    const times = isStopped ? 1 : 0;
    expect(send('keydown', button, false, key).preventDefault).not.toHaveBeenCalled();
    expect(send('keydown', button, true, key).preventDefault).not.toHaveBeenCalled();
    const held = send('keydown', terminal, true, key);
    expect(held.preventDefault).toHaveBeenCalledTimes(times);
    expect(held.stopImmediatePropagation).toHaveBeenCalledTimes(times);
  });

  it.each([
    ['Enter', true, 1],
    [' ', true, 1],
    ['Tab', true, 0],
    ['Enter', false, 0],
  ])('stops %j held on a control (%s): %d', (key, isControl, times) => {
    const target = { matches: () => isControl } as unknown as EventTarget;
    expect(send('keydown', target, false, key).preventDefault).not.toHaveBeenCalled();
    expect(send('keydown', target, true, key).preventDefault).toHaveBeenCalledTimes(times);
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
