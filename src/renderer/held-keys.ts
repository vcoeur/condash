/** Each key that is down, and the element that had the focus when it was pressed. */
const pressedOn = new Map<string, EventTarget | null>();

/** Follow the keys of the whole window. Called at the start of the app: a key can be
 *  held before the first terminal exists. */
export function trackHeldKeys(): void {
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.repeat || !pressedOn.has(event.code)) pressedOn.set(event.code, event.target);
    },
    true,
  );
  window.addEventListener('keyup', (event) => pressedOn.delete(event.code), true);
  // The release may happen in another window, and the next press of the same key can
  // then come marked as a repeat.
  window.addEventListener('blur', () => pressedOn.clear());
}

/** Whether this keydown repeats a key that was pressed on another element. */
export function isHeldFromElsewhere(event: KeyboardEvent): boolean {
  return event.repeat && pressedOn.get(event.code) !== event.target;
}
