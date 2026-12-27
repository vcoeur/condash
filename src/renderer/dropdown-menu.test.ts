import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEffect, createRoot } from 'solid-js';
import {
  createDropdownMenu,
  isKeyOfOpenMenu,
  type CreateDropdownMenuOptions,
} from './dropdown-menu';

/**
 * What is hard to time in the running app. The rest runs for real in
 * `tests/menu-arrow-keys.spec.ts` and `tests/card-menu.spec.ts`.
 */

type Listener = (event: unknown) => void;

let listeners: Record<string, Listener>;
let frames: (() => void)[];
let fakeDocument: { body: object; activeElement: unknown };

function fakeElement(children: object[] = []) {
  const element = {
    contains: (other: unknown) => other === element || children.includes(other as object),
    closest: () => null,
    checkVisibility: () => true,
    querySelectorAll: () => children,
    getBoundingClientRect: () => ({
      top: 0,
      bottom: 20,
      left: 0,
      right: 50,
      width: 50,
      height: 20,
    }),
    focus: () => {
      fakeDocument.activeElement = element;
    },
  };
  return element;
}

/** Whether the menu kept the key for itself. */
function press(key: string, event: object = {}): boolean {
  const preventDefault = vi.fn();
  listeners.keydown({ key, preventDefault, stopPropagation: vi.fn(), ...event });
  return preventDefault.mock.calls.length > 0;
}

function mount(entries: object[], options?: CreateDropdownMenuOptions) {
  const element = fakeElement(entries);
  const mounted = createRoot((dispose) => ({ menu: createDropdownMenu(options), dispose }));
  return { ...mounted, element: element as unknown as HTMLElement };
}

describe('createDropdownMenu', () => {
  beforeEach(() => {
    listeners = {};
    frames = [];
    const listen = {
      addEventListener: (name: string, listener: Listener) => (listeners[name] = listener),
      removeEventListener: () => {},
    };
    fakeDocument = { ...listen, body: { closest: () => null }, activeElement: null };
    fakeDocument.activeElement = fakeDocument.body;
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', { ...listen, innerWidth: 1000, innerHeight: 800 });
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('gives the focus of a cursor menu back to the element named by openAt', () => {
    const entry = fakeElement();
    const card = fakeElement();
    const { menu, element, dispose } = mount([entry]);
    menu.openAt(10, 10, () => card as unknown as HTMLElement);
    menu.setMenu(element);
    frames.forEach((run) => run());
    expect(fakeDocument.activeElement).toBe(fakeDocument.body);

    press('ArrowDown');
    expect(fakeDocument.activeElement).toBe(entry);
    press('Escape');
    expect(menu.isOpen()).toBe(false);
    expect(fakeDocument.activeElement).toBe(card);
    dispose();
  });

  it('focuses the first entry of a cursor menu opened with the keyboard', () => {
    const entry = fakeElement();
    const { menu, element, dispose } = mount([entry, fakeElement()]);
    menu.openAt(10, 10, undefined, true);
    menu.setMenu(element);
    frames.forEach((run) => run());
    expect(fakeDocument.activeElement).toBe(entry);
    dispose();
  });

  it('focuses the first entry when opened again with the keyboard while open', () => {
    const entry = fakeElement();
    const card = fakeElement();
    const { menu, element, dispose } = mount([entry]);
    menu.openAt(10, 10, () => card as unknown as HTMLElement);
    menu.setMenu(element);
    frames.splice(0).forEach((run) => run());
    expect(fakeDocument.activeElement).toBe(fakeDocument.body);
    menu.openAt(30, 30, () => card as unknown as HTMLElement, true);
    frames.splice(0).forEach((run) => run());
    expect(fakeDocument.activeElement).toBe(entry);
    dispose();
  });

  it('keeps an Enter still held down from what gets the focus back', () => {
    const card = fakeElement();
    const { menu, element, dispose } = mount([fakeElement()]);
    menu.openAt(10, 10, () => card as unknown as HTMLElement, true);
    menu.setMenu(element);
    menu.close();
    expect(press('Enter', { repeat: true, target: card })).toBe(true);
    expect(press('Enter', { repeat: false, target: card })).toBe(false);
    expect(press('Enter', { repeat: true, target: fakeElement() })).toBe(false);
    dispose();
  });

  it('keeps an Enter still held down from the entries, also without arrow keys', () => {
    const { menu, element, dispose } = mount([fakeElement()], { arrowKeys: false });
    menu.openAt(10, 10);
    menu.setMenu(element);
    expect(press('Enter', { repeat: true })).toBe(true);
    expect(press('Enter', { repeat: false })).toBe(false);
    expect(press('ArrowDown')).toBe(false);
    dispose();
  });

  it('closes a cursor menu on a click on that element, even the trigger, and not inside', () => {
    const entry = fakeElement();
    const card = fakeElement();
    const { menu, element, dispose } = mount([entry]);
    menu.setTrigger(card as unknown as HTMLElement);
    menu.openAt(10, 10, () => card as unknown as HTMLElement);
    menu.setMenu(element);
    listeners.click({ target: entry });
    expect(menu.isOpen()).toBe(true);
    listeners.click({ target: card });
    expect(menu.isOpen()).toBe(false);
    dispose();
  });

  it('asks what gets the focus back when it closes, not when it opens', () => {
    const [before, after] = [fakeElement(), fakeElement()];
    let card = before;
    const { menu, element, dispose } = mount([fakeElement()]);
    menu.openAt(10, 10, () => card as unknown as HTMLElement);
    menu.setMenu(element);
    card = after;
    press('Escape');
    expect(fakeDocument.activeElement).toBe(after);
    dispose();
  });

  it('takes Escape before any window, and its other keys unless a window opened over it', () => {
    const takes = (key: string, ctrlKey = false): boolean =>
      isKeyOfOpenMenu({ key, ctrlKey } as KeyboardEvent);
    const { menu, dispose } = mount([fakeElement()]);
    expect(takes('Escape')).toBe(false);
    menu.openAt(10, 10);
    expect(takes('Escape')).toBe(true);
    expect(takes('ArrowDown')).toBe(true);
    expect(takes('s', true)).toBe(false);
    const dialog = { contains: () => false };
    fakeDocument.activeElement = { closest: () => dialog };
    expect(takes('ArrowDown')).toBe(false);
    expect(takes('Escape')).toBe(true);
    dispose();
    expect(takes('Escape')).toBe(false);
  });

  it('does not emit an unchanged position', () => {
    const { menu, element, dispose } = mount([]);
    menu.openAt(200, 10);
    let emitted = 0;
    const stop = createRoot((disposeEffect) => {
      createEffect(() => {
        menu.anchor();
        emitted += 1;
      });
      return disposeEffect;
    });
    menu.setMenu(element);
    frames.forEach((run) => run());
    expect(emitted).toBe(1);
    stop();
    dispose();
  });
});
