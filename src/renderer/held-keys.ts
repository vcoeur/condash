/** Each key that is down, and the element that had the focus when it was pressed. */
const pressedOn = new Map<string, EventTarget | null>();

/** What each key activates. Space does not follow a link: there it scrolls. */
const CONTROLS_OF: Record<string, string> = {
  Enter: 'button, a, summary, [role="button"]',
  ' ': 'button, summary, [role="button"]',
};

/** Follow the keys of the whole window, and stop an Enter or a Space that is still held
 *  once it has pressed a control, or once the focus moved. Called at the start of the
 *  app, to hear each key first. */
export function trackHeldKeys(): void {
  window.addEventListener(
    'keydown',
    (event) => {
      // A repeat of a key not known as down is a real press: its release was not seen.
      const isHeld = event.repeat && pressedOn.has(event.code);
      if (!isHeld) pressedOn.set(event.code, focusedBy(event));
      // The Enter that closed a window would press what gets the focus back. Tab and
      // the arrows go on: they are held to move the focus.
      if (event.key !== 'Enter' && event.key !== ' ') return;
      // The browser clicks a button at each repeat of Enter.
      if (isHeldFromElsewhere(event) || (isHeld && isOnControl(event))) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  window.addEventListener('keyup', (event) => pressedOn.delete(event.code), true);
  // The release may happen in another window, and the next press of the same key can
  // then come marked as a repeat.
  window.addEventListener('blur', () => pressedOn.clear());
}

/** The element that has the focus, which `target` hides when it is in a shadow root. */
function focusedBy(event: KeyboardEvent): EventTarget | null {
  return event.composedPath()[0] ?? null;
}

/** Whether this key activates the element that has the focus. */
function isOnControl(event: KeyboardEvent): boolean {
  return !!(focusedBy(event) as Partial<Element> | null)?.matches?.(CONTROLS_OF[event.key]);
}

/** Whether this keydown repeats a key that was pressed on another element. */
export function isHeldFromElsewhere(event: KeyboardEvent): boolean {
  return event.repeat && pressedOn.get(event.code) !== focusedBy(event);
}
