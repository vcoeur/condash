import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isHeldFromElsewhere, trackHeldKeys } from './held-keys';

const control = (selector: string): EventTarget =>
  ({ matches: (selectors: string) => selectors.split(', ').includes(selector) }) as never;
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
    host = target,
  ): KeyboardEvent => {
    const event = {
      code: key,
      key,
      target: host,
      composedPath: () => [target, host],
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
    ['Enter', 'button', 1],
    [' ', 'button', 1],
    ['Enter', '[role="button"]', 1],
    [' ', '[role="button"]', 1],
    ['Enter', 'a', 1],
    [' ', 'a', 0],
    ['Tab', 'button', 0],
    ['Enter', 'input', 0],
  ])('stops %j held on %s: %d', (key, selector, times) => {
    const target = control(selector);
    expect(send('keydown', target, false, key).preventDefault).not.toHaveBeenCalled();
    expect(send('keydown', target, true, key).preventDefault).toHaveBeenCalledTimes(times);
  });

  it('stops an Enter held on a button of a shadow root', () => {
    const host = {} as EventTarget;
    const inside = control('button');
    expect(send('keydown', inside, false, 'Enter', host).preventDefault).not.toHaveBeenCalled();
    expect(send('keydown', inside, true, 'Enter', host).preventDefault).toHaveBeenCalledOnce();
  });

  it('presses a control again after the window lost the focus, once', () => {
    const target = control('button');
    send('keydown', target);
    listeners.blur({});
    expect(send('keydown', target, true).preventDefault).not.toHaveBeenCalled();
    expect(send('keydown', target, true).preventDefault).toHaveBeenCalledOnce();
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
