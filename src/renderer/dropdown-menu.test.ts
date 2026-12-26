import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEffect, createRoot } from 'solid-js';
import { createDropdownMenu } from './dropdown-menu';

/**
 * What no menu of the app uses yet: a cursor menu opened with the keyboard, or
 * that gives the focus back. The rest runs for real in `tests/menu-arrow-keys.spec.ts`.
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

function press(key: string): void {
  listeners.keydown({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() });
}

function mount(entries: object[]) {
  const element = fakeElement(entries);
  const mounted = createRoot((dispose) => ({ menu: createDropdownMenu(), dispose }));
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

  it('gives the focus of a cursor menu back to the element passed to openAt', () => {
    const entry = fakeElement();
    const card = fakeElement();
    const { menu, element, dispose } = mount([entry]);
    menu.openAt(10, 10, card as unknown as HTMLElement);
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

  it('closes a cursor menu on a click on that element, even the trigger, and not inside', () => {
    const entry = fakeElement();
    const card = fakeElement();
    const { menu, element, dispose } = mount([entry]);
    menu.setTrigger(card as unknown as HTMLElement);
    menu.openAt(10, 10, card as unknown as HTMLElement);
    menu.setMenu(element);
    listeners.click({ target: entry });
    expect(menu.isOpen()).toBe(true);
    listeners.click({ target: card });
    expect(menu.isOpen()).toBe(false);
    dispose();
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
