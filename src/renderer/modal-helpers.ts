import { onCleanup, onMount } from 'solid-js';

/**
 * Wire a capture-phase document `keydown` listener that calls `onClose`
 * on Esc, with `preventDefault` + `stopPropagation` so the same key
 * doesn't fire on a modal stacked beneath.
 *
 * Pass-6 added the stopPropagation in nine modals as a tactical patch;
 * pass-7 extracts the resulting boilerplate so each modal that wants
 * the standard "Esc closes me" shape can call this hook in one line.
 *
 * The note-modal and settings-modal need a richer Esc shape (note's
 * Esc cycles through pending-view-switch / find-bar / dirty / close;
 * settings gates Esc on the unsaved-edits confirm) — those keep their
 * inline handlers. Modals with the simple "Esc → close" contract use
 * this hook.
 */
export function useModalEscHandler(onClose: () => void, ownsEscape?: () => boolean): void {
  // A dialog that knows it is on top hears Escape before every `document`
  // listener, so the windows under it never see the key it consumed.
  const target = ownsEscape ? window : document;
  const handleKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && (!ownsEscape || ownsEscape())) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  onMount(() => target.addEventListener('keydown', handleKey as EventListener, true));
  onCleanup(() => target.removeEventListener('keydown', handleKey as EventListener, true));
}

/** The dialog drawn on top: every dialog shares one z-index, so the last visible
 *  one in document order wins. */
function topmostDialog(): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')]
    .filter((dialog) => dialog.getClientRects().length > 0)
    .at(-1);
}

/**
 * Whether a dialog may answer a key it hears on `document`: a dialog hidden
 * under another one hears it too.
 *
 * @param element Any element inside the dialog.
 */
export function isInTopmostDialog(element: HTMLElement | undefined): boolean {
  const dialog = element?.closest('[aria-modal="true"]');
  return !!dialog && dialog === topmostDialog();
}

/** A positive `tabIndex` comes first; the rest follows in document order. */
function tabRank(element: HTMLElement): number {
  return element.tabIndex > 0 ? element.tabIndex : Number.MAX_SAFE_INTEGER;
}

/** Whether Tab stops on `element`. A webview does not say so in its `tabIndex`:
 *  the stop is the frame it holds. */
function isTabStop(element: HTMLElement): boolean {
  return element.tabIndex >= 0 || element.localName === 'webview';
}

/** What Tab can reach inside `container`, in browser order. Natively focusable
 *  elements such as `<summary>` count; those of a nested dialog do not. */
function tabbableIn(container: HTMLElement): HTMLElement[] {
  const owner = container.closest('[aria-modal="true"]');
  return [...container.querySelectorAll<HTMLElement>('*')]
    .filter(
      (element) =>
        isTabStop(element) &&
        !element.matches(':disabled') &&
        !element.closest('[inert]') &&
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === 'visible' &&
        element.closest('[aria-modal="true"]') === owner,
    )
    .sort((left, right) => tabRank(left) - tabRank(right));
}

/**
 * Give focus back once a window has closed: to its opener, unless a dialog is
 * still open over it or it can no longer take focus.
 *
 * @param opener What had focus when the window opened.
 * @param fallback Takes focus when the opener cannot and no dialog is open.
 */
export function returnFocus(opener: HTMLElement | null, fallback: HTMLElement | undefined): void {
  const dialog = topmostDialog();
  // Both are focusable only while they hold the focus.
  if (!dialog && opener?.matches('.pane-working, .workspace')) {
    focusRightSide();
    return;
  }
  if (opener && opener !== document.body && (!dialog || dialog.contains(opener))) {
    opener.focus({ preventScroll: true });
    if (document.activeElement === opener) return;
  }
  (dialog ? tabbableIn(dialog)[0] : fallback)?.focus();
}

/** Focus a container rather than a control in it, which a key still held down would
 *  press. It is focusable only meanwhile, so that a click in it changes nothing. */
function focusContainer(container: HTMLElement): void {
  container.tabIndex = -1;
  container.onblur = () => {
    // A window that loses the focus keeps its active element.
    if (document.activeElement !== container) container.removeAttribute('tabindex');
  };
  container.focus();
}

/** Give a lost focus to the right side: the tab of the project on screen, else
 *  the pane, else the whole workspace, since the terminal takes a focus left on
 *  `body`. Tab then goes to the first control inside. */
export function focusRightSide(): void {
  const projectTab = document.querySelector<HTMLElement>('.project-tab.current .project-tab-open');
  const container =
    document.querySelector<HTMLElement>('.pane-working') ??
    document.querySelector<HTMLElement>('.workspace');
  if (projectTab) projectTab.focus();
  else if (container) focusContainer(container);
}

/**
 * Place the focus that a closed document or a project leaving the screen held.
 * A focus that is still on something visible stays there.
 *
 * @param opener Takes it when it can; else the dialog still open, else the right side.
 */
export function placeLostFocus(opener: HTMLElement | null): void {
  // A control hidden along with its view keeps the focus until the next frame.
  const isLost = (): boolean =>
    document.activeElement === document.body || !document.activeElement?.getClientRects().length;
  if (!isLost()) return;
  returnFocus(opener, undefined);
  if (isLost()) focusRightSide();
}

/** How many closing dialogs still have to give the focus back: several can close
 *  in one update. */
let pendingFocusRestores = 0;

/** Whether focus on `body` is about to be moved by a dialog that just closed. */
export function isFocusRestorePending(): boolean {
  return pendingFocusRestores > 0;
}

/** What has the focus, looked up inside shadow roots: `document.activeElement`
 *  stops at the host, which cannot take the focus back. */
function focusedElement(): HTMLElement | null {
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  return focused as HTMLElement | null;
}

/** The field in which the user types, if one has the focus. A terminal is none:
 *  its hidden textarea only relays the keys. */
export function focusedField(): HTMLElement | null {
  const focused = focusedElement();
  const isField = focused?.matches(
    'input, textarea:not(.xterm-helper-textarea), [contenteditable="true"]',
  );
  return isField ? focused : null;
}

/** Whether the terminal may take the focus by itself: from nothing, unless a closing
 *  dialog is about to place it, or from its own pane, but never from a field. */
export function terminalMayTakeFocus(): boolean {
  const focused = focusedElement();
  if (!focused || focused === document.body) return !isFocusRestorePending();
  return !!focused.closest('.terminal-pane') && !focusedField();
}

/** The user asks for the terminal, which may only be ready later: what has the
 *  focus gives it up now, and the terminal takes it from nothing. */
export function leaveFocusToTerminal(): void {
  if (!terminalMayTakeFocus()) focusedElement()?.blur();
}

/** Hand the focus back to a closed dialog's opener, or else to the right side. */
async function restoreFocus(opener: HTMLElement | null): Promise<void> {
  const focusIsLost = (): boolean => document.activeElement === document.body;
  pendingFocusRestores += 1;
  try {
    // After this update: the panel is gone and its opener enabled again.
    await Promise.resolve();
    if (!focusIsLost()) return;
    if (opener?.isConnected) opener.focus();
    // A dialog closing in the same update may still have a better opener.
    await Promise.resolve();
    if (!focusIsLost()) return;
    const dialog = topmostDialog();
    if (dialog) tabbableIn(dialog)[0]?.focus();
    else focusRightSide();
  } finally {
    pendingFocusRestores -= 1;
  }
}

/**
 * Keyboard ownership for a confirmation or a pane's dialog: it takes focus on
 * mount unless another dialog covers it, keeps Tab inside, and hands focus back
 * when it closes. Focus the user moved elsewhere, such as into the terminal, is
 * left where it is.
 *
 * @param panel The dialog element, read once mounted.
 * @param firstFocus What takes focus on mount; it must be enabled by then.
 * @returns Whether this dialog is on top and so owns Escape.
 */
export function useDialogFocus(
  panel: () => HTMLElement,
  firstFocus: () => HTMLElement,
): () => boolean {
  const opener = focusedElement();
  const handleTab = (event: KeyboardEvent): void => {
    const focused = document.activeElement as HTMLElement;
    if (event.key !== 'Tab' || topmostDialog() !== panel()) return;
    if (focused !== document.body && !panel().contains(focused)) return;
    const controls = tabbableIn(panel());
    const index = controls.indexOf(focused);
    if (index === -1 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
      event.preventDefault();
      (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
    }
  };
  onMount(() => {
    document.addEventListener('keydown', handleTab, true);
    if (topmostDialog() === panel() && !panel().contains(document.activeElement)) {
      firstFocus().focus();
    }
  });
  onCleanup(() => {
    document.removeEventListener('keydown', handleTab, true);
    const focused = document.activeElement;
    // In another dialog counts too: the discard prompt closes along with its editor.
    if (focused !== document.body && !focused?.closest('[aria-modal="true"]')) return;
    void restoreFocus(opener);
  });
  return () => topmostDialog() === panel();
}

/**
 * Backdrop click-to-close handlers that ignore clicks synthesised from a drag
 * that *began* inside the modal. Dragging a textarea's resize grip past the
 * modal edge releases the pointer over the backdrop; the browser then fires a
 * `click` on the nearest common ancestor of the press and release targets — the
 * backdrop — which a naive `onClick={onClose}` reads as a dismiss. Recording
 * whether the press landed on the backdrop and only closing when both the press
 * and the click target are the backdrop itself rejects those drag-out clicks.
 *
 * Spread the returned handlers onto the `.modal-backdrop` element.
 */
export function createBackdropClose(onClose: () => void): {
  onMouseDown: (e: MouseEvent) => void;
  onClick: (e: MouseEvent) => void;
} {
  let pressedOnBackdrop = false;
  return {
    onMouseDown: (e) => {
      pressedOnBackdrop = e.target === e.currentTarget;
    },
    onClick: (e) => {
      if (pressedOnBackdrop && e.target === e.currentTarget) onClose();
    },
  };
}
