/** Each key that is down, and the element that had the focus when it was pressed. */
const pressedOn = new Map<string, EventTarget | null>();

/** What a press of Enter or Space activates. */
const CONTROLS = 'button, a, summary, [role="button"]';

/** Follow the keys of the whole window, and stop an Enter or a Space that is still held
 *  once it has pressed a control, or once the focus moved. Called at the start of the
 *  app, to hear each key first. */
export function trackHeldKeys(): void {
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.repeat || !pressedOn.has(event.code)) pressedOn.set(event.code, event.target);
      // The Enter that closed a window would press what gets the focus back. Tab and
      // the arrows go on: they are held to move the focus.
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (isHeldFromElsewhere(event) || isHeldOnControl(event)) {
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

/** Whether this keydown would press the same control again: the browser clicks a button
 *  at each repeat of Enter. */
function isHeldOnControl(event: KeyboardEvent): boolean {
  return event.repeat && !!(event.target as Partial<Element>).matches?.(CONTROLS);
}

/** Whether this keydown repeats a key that was pressed on another element. */
export function isHeldFromElsewhere(event: KeyboardEvent): boolean {
  return event.repeat && pressedOn.get(event.code) !== event.target;
}
