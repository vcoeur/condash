import { createEffect, createMemo, on, onCleanup, onMount } from 'solid-js';
import { closeMenus, isAnyMenuOpen, isKeyOfOpenMenu } from './dropdown-menu';

/**
 * Answer Escape for the window on top, before every `document` listener.
 *
 * @param onEscape Closes the window, or first what is open inside it.
 * @param element Any element inside the window.
 */
export function useModalEscHandler(
  onEscape: () => void,
  element: () => HTMLElement | undefined,
): void {
  const handleKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !ownsKey(e, element())) return;
    e.preventDefault();
    // Once this window is closed, the next listener would find its own on top.
    e.stopImmediatePropagation();
    onEscape();
  };
  onMount(() => window.addEventListener('keydown', handleKey, true));
  onCleanup(() => window.removeEventListener('keydown', handleKey, true));
}

/** The dialog drawn on top: every dialog shares one z-index, so the last visible
 *  one in document order wins. */
function topmostDialog(): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')]
    .filter((dialog) => dialog.getClientRects().length > 0)
    .at(-1);
}

function isInTopmostDialog(element: HTMLElement | undefined): boolean {
  const dialog = element?.closest('[aria-modal="true"]');
  return !!dialog && dialog === topmostDialog();
}

/** What keeps every key typed in it, Escape included: a terminal, its Find bar and the
 *  fields around it, which stay usable beside a window, and a shortcut field that records. */
const KEEPS_ITS_KEYS =
  '.terminal-pane :is(.xterm, .terminal-search-bar, input), .settings-shortcut--capturing';

/**
 * Whether a window may answer a key it hears on `document` or `window`, where it also
 * hears the keys of the windows and menus over it and of the terminal beside it.
 *
 * @param element Any element inside the window.
 */
export function ownsKey(event: KeyboardEvent, element: HTMLElement | undefined): boolean {
  return (
    isInTopmostDialog(element) &&
    !isKeyOfOpenMenu(event) &&
    !(event.target as Element).closest(KEEPS_ITS_KEYS)
  );
}

/** Whether Enter presses the button, the link or the terminal tab it is typed on, so that
 *  no window may give it another meaning. */
export function isEnterOnControl(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && !!(event.target as Element).closest('button, a, .terminal-tab');
}

/** What takes the focus first in each open window or question. */
const firstFocusOf = new WeakMap<Element, () => HTMLElement | undefined>();

/** What had the focus when each window or question opened, and the window it was in. */
const openedFrom = new WeakMap<Element, { opener: HTMLElement; window: Element | null }>();

/** What opened a window or, once that is gone with its own window, what opened that one. */
function lastingOpener(panel: Element): HTMLElement | undefined {
  const from = openedFrom.get(panel);
  if (!from || from.opener.isConnected || !from.window || from.window.isConnected)
    return from?.opener;
  return lastingOpener(from.window);
}

/** The part that owns the keyboard: the window on top, or the question it asks. */
function activeWindow(): HTMLElement | null {
  const dialog = topmostDialog();
  return dialog?.querySelector<HTMLElement>('[role="alertdialog"]') ?? dialog ?? null;
}

/** The window or question around an element, which may be inside a shadow root. */
function windowOf(element: Element): Element | null {
  const found = element.closest('[aria-modal="true"], [role="alertdialog"]');
  const root = element.getRootNode();
  return found ?? (root instanceof ShadowRoot ? windowOf(root.host) : null);
}

function focusWindow(panel: HTMLElement): void {
  const firstFocus = firstFocusOf.get(panel);
  // Drawn but not mounted yet: it takes the focus itself in a moment.
  if (!firstFocus) return;
  firstFocus()?.focus({ preventScroll: true });
  if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
}

/** Whether a control is on screen and enabled. */
function isUsable(control: Element): boolean {
  return control.getClientRects().length > 0 && !control.matches(':disabled');
}

/** Whether nothing on screen has the focus. */
function isFocusLost(): boolean {
  const focused = document.activeElement;
  // A control hidden or disabled keeps the focus until the next frame.
  return !focused || focused === document.body || !isUsable(focused);
}

/** Give the focus to the window on top when a window under it still has it. */
export function focusTopWindow(): void {
  const panel = activeWindow();
  const focused = focusedElement();
  const isUnder = focused && windowOf(focused);
  if (panel && isUnder && !panel.contains(document.activeElement)) focusWindow(panel);
}

/** A control that lost the focus to nothing, as it was at that moment. */
interface LostFocus {
  control: HTMLElement;
  isInTerminal: boolean;
  isByPointer: boolean;
}

/** Whether the browser may be moving the focus into the web page or the PDF that a window
 *  shows. It is on nothing meanwhile, and the control that lost it could still have it. */
function mayBeEnteringPage(last: LostFocus, panel: HTMLElement): boolean {
  return !last.isByPointer && isUsable(last.control) && !!panel.querySelector('webview');
}

/**
 * While a window or a question is open, a focus that falls on nothing goes to it. Called
 * once, for the whole app.
 *
 * The browser fires `blur` without a `relatedTarget` when a control that has the focus is
 * disabled, hidden, moved or removed, so the page itself is not watched. Only `disabled`
 * is: a button disabled for less than a frame would keep the focus or not, by chance.
 * No `blur` comes when the control that is about to get the focus is removed first: the
 * end of each press checks for it, and so does Tab (`useDialogFocus`).
 */
export function keepFocusInWindows(): void {
  let isPointerDown = false;
  let lost: LostFocus | null = null;

  const placeFocus = (): void => {
    const last = lost;
    lost = null;
    // An open menu hears its keys from anywhere, and a closing window places the focus.
    if (!document.hasFocus() || isAnyMenuOpen() || isFocusRestorePending()) return;
    const panel = activeWindow();
    if (!panel || !isFocusLost()) return;
    if (last && mayBeEnteringPage(last, panel)) return;
    const hasSelectedTab = !!document.querySelector('.terminal-column.active .terminal-tab');
    if (last?.isInTerminal && hasSelectedTab) focusTerminal();
    // A control that was only moved can take it again; a disabled or removed one cannot.
    else if (last && windowOf(last.control) === panel) last.control.focus({ preventScroll: true });
    if (isFocusLost()) focusWindow(panel);
  };
  const loseFocus = (control: HTMLElement): void => {
    // Read now: a removed control is still in its place, for the last time.
    lost = {
      control,
      isInTerminal: !!control.closest('.terminal-pane'),
      isByPointer: isPointerDown,
    };
    if (!isPointerDown) queueMicrotask(placeFocus);
  };
  const handleBlur = (event: FocusEvent): void => {
    if (!event.relatedTarget) loseFocus(event.target as HTMLElement);
  };
  const disabledControls = new MutationObserver(() => {
    const focused = document.activeElement;
    if (focused?.matches(':disabled')) loseFocus(focused as HTMLElement);
  });
  const handlePointerDown = (): void => {
    isPointerDown = true;
  };
  // The click may open a menu, or ask for the terminal: it goes first.
  const handlePointerEnd = (): void => {
    isPointerDown = false;
    setTimeout(placeFocus);
  };
  // The focus that leaves the page of a window is on nothing until the next control has it.
  const handleAppFocus = (): void => void setTimeout(placeFocus);

  // `blur` and not `focusout`, which a field removed by its own `blur` never sends.
  document.addEventListener('blur', handleBlur, true);
  disabledControls.observe(document.body, { attributeFilter: ['disabled'], subtree: true });
  document.addEventListener('pointerdown', handlePointerDown, true);
  document.addEventListener('pointerup', handlePointerEnd, true);
  document.addEventListener('pointercancel', handlePointerEnd, true);
  window.addEventListener('focus', handleAppFocus);
  const handleMenuChange = (isOpen: boolean): void => {
    // The press that opens a menu took the focus for good, even if the menu closes before
    // the end of that press is handled.
    if (isOpen) lost = null;
    else queueMicrotask(placeFocus);
  };
  createEffect(on(isAnyMenuOpen, handleMenuChange, { defer: true }));
  onCleanup(() => {
    document.removeEventListener('blur', handleBlur, true);
    disabledControls.disconnect();
    document.removeEventListener('pointerdown', handlePointerDown, true);
    document.removeEventListener('pointerup', handlePointerEnd, true);
    document.removeEventListener('pointercancel', handlePointerEnd, true);
    window.removeEventListener('focus', handleAppFocus);
  });
}

function firstTabStop(panel: HTMLElement): HTMLElement | undefined {
  return [...panel.querySelectorAll<HTMLElement>('*')].find(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled') &&
      element.checkVisibility({ visibilityProperty: true }),
  );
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

/** The terminal of the selected tab, once it can take the focus. */
function readyTerminal(): HTMLElement | undefined {
  const tab = document.querySelector<HTMLElement>('.terminal-column.active .terminal-tab.active');
  const terminal = document
    .getElementById(`terminal-${tab?.dataset.sid}`)
    ?.querySelector<HTMLElement>('.xterm-helper-textarea');
  return terminal && isUsable(terminal) ? terminal : undefined;
}

/** Focus the terminal of the selected tab, and no other: the focus selects its tab. */
function focusReadyTerminal(): boolean {
  const terminal = readyTerminal();
  terminal?.focus({ preventScroll: true });
  return !!terminal;
}

/** Beside a window, give the focus to the terminal. One that is not ready takes it later
 *  from its host: on `body`, the window would take it. Does nothing while it is hidden. */
function focusTerminal(): void {
  const host = document.querySelector<HTMLElement>('.terminal-column.active .terminal-host');
  if (host?.getClientRects().length && !focusReadyTerminal()) focusContainer(host);
}

/** The terminal that was asked for will not come: a focus that waits for it on its host
 *  goes to the selected terminal, else to the window on top or to the right side. */
export function stopWaitingForTerminal(): void {
  const focused = document.activeElement as HTMLElement | null;
  if (!focused?.matches('.terminal-host')) return;
  focused.blur();
  if (!focusReadyTerminal()) placeLostFocus();
}

/** The title drawn over the pane, which names the pane while it has the focus. */
export const PANE_TITLE_ID = 'pane-title';

/** Give a lost focus to the right side: the tab of the project on screen, else
 *  the pane, else the whole workspace, since the terminal takes a focus left on
 *  `body`. Tab then goes to the first control inside. */
export function focusRightSide(): void {
  const projectTab = document.querySelector<HTMLElement>('.project-tab.current .project-tab-open');
  const pane = document.querySelector<HTMLElement>('.pane-working');
  const container = pane ?? document.querySelector<HTMLElement>('.workspace');
  pane?.setAttribute('aria-labelledby', PANE_TITLE_ID);
  if (projectTab) projectTab.focus();
  else if (container) focusContainer(container);
}

/** Place the focus of a control that is gone or hidden: in the window on top, else
 *  in the right side. A focus that is still on something visible stays there. */
export function placeLostFocus(): void {
  if (!isFocusLost()) return;
  const panel = activeWindow();
  if (panel) focusWindow(panel);
  else focusRightSide();
}

/** How many closing dialogs still have to give the focus back: several can close
 *  in one update. */
let pendingFocusRestores = 0;

let restoresMayStart: Promise<void> = Promise.resolve();

/** Closing windows give the focus back once `settled` resolves: until then what
 *  opened them may still be replaced. */
export function delayFocusRestores(settled: Promise<void>): void {
  restoresMayStart = settled;
}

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

/** Answer Escape while the user types in a field of a window: only leave the field.
 *  @param element Any element of the window.
 *  @param target Takes the focus.
 *  @returns Whether there was such a field. */
export function leaveField(element: HTMLElement | undefined, target: HTMLElement): boolean {
  const field = focusedField();
  const isTypedIn = field && !field.matches('[type="radio"], [type="checkbox"]');
  if (!isTypedIn || !element || windowOf(field) !== windowOf(element)) return false;
  target.focus({ preventScroll: true });
  return true;
}

/** For the press of a button that acts on the text of its window: the field in which the
 *  user types there keeps the focus, and its caret. */
export function keepFocusInField(press: MouseEvent): void {
  const field = focusedField();
  if (field && windowOf(field) === windowOf(press.currentTarget as Element)) press.preventDefault();
}

/** Whether a terminal has the focus, or its host does while it waits for one. */
function isFocusInTerminal(): boolean {
  return !!focusedElement()?.closest('.terminal-host');
}

/** Whether the terminal may take the focus by itself: from nothing, unless a closing
 *  dialog is about to place it or an open menu hears the keys, or from a terminal, but
 *  never from a control, those of its own strip included. */
export function terminalMayTakeFocus(): boolean {
  const focused = focusedElement();
  if (!focused || focused === document.body) return !isFocusRestorePending() && !isAnyMenuOpen();
  return isFocusInTerminal();
}

/** Whether the terminal pane has the focus, elsewhere than in one of its fields. */
function isFocusInTerminalPane(): boolean {
  return !!focusedElement()?.closest('.terminal-pane') && !focusedField();
}

/** Whether a button of the terminal strip has the focus. */
export function isFocusOnTerminalStrip(): boolean {
  return isFocusInTerminalPane() && !isFocusInTerminal();
}

/** Whether any tab is open in the terminal pane. */
export function hasTerminalTab(): boolean {
  return !!document.querySelector('.terminal-tab');
}

/** The user asks for the terminal, which may only be ready later: what has the
 *  focus gives it up now, and the terminal takes it from nothing or from its host. */
export function leaveFocusToTerminal(): void {
  if (activeWindow()) {
    if (!isFocusInTerminal()) focusTerminal();
    // A terminal that is hidden takes nothing: the window does, not a button of the strip.
    if (!isFocusInTerminal() && isFocusInTerminalPane()) focusedElement()?.blur();
  } else if (!terminalMayTakeFocus()) focusedElement()?.blur();
}

/** What had the focus before something took it away. */
export interface FocusBefore {
  /** Whether a terminal had it, or nothing, which leaves it to the terminal. */
  wasInTerminal: boolean;
  /** What to give the focus back to, asked when it was taken for nothing. For a terminal,
   *  that of the tab selected by then. Undefined beside a window, which takes a lost focus,
   *  unless a terminal already had it beside that window. */
  element(): HTMLElement | undefined;
}

/** Remember what has the focus, before a press of the mouse on a tab takes it away. */
export function rememberFocus(): FocusBefore {
  const focused = focusedElement();
  const hadTerminal = isFocusInTerminal();
  const windowBefore = activeWindow();
  const wasInTerminal = !focused || focused === document.body || hadTerminal;
  // The name field of a tab closes with the press, and leaves the keys to the terminal.
  const isNameField = !!focused?.matches('.terminal-tab-rename');
  return {
    wasInTerminal,
    element: () => {
      const panel = activeWindow();
      if (panel && !(hadTerminal && panel === windowBefore)) return undefined;
      return wasInTerminal || (isNameField && !focused.isConnected) ? readyTerminal() : focused;
    },
  };
}

/** The buttons of the terminal strip that show the terminal, and that open another one. */
type StripButton = '.nav-toggle' | '.terminal-tab-dropdown';

/** Give a lost focus to the window on top, else to a button of the terminal strip. */
export function placeFocusOnStrip(button: StripButton): void {
  if (!isFocusLost()) return;
  if (!activeWindow()) document.querySelector<HTMLElement>(`.terminal-pane ${button}`)?.focus();
  placeLostFocus();
}

/** Hide the terminal with `hide`. A focus that this hides goes to the window on top, else
 *  to the button that shows the terminal again. */
export function hideTerminal(hide: () => void): void {
  // Those of the strip would stay behind; each gives the focus back first.
  closeMenus();
  const wasInPane = !!focusedElement()?.closest('.terminal-pane');
  hide();
  if (wasInPane) placeFocusOnStrip('.nav-toggle');
}

/** Focus what opened a window, unless another window now covers it. A terminal
 *  shown beside the windows is never covered. */
function focusOpener(opener: HTMLElement): void {
  const panel = activeWindow();
  if (windowOf(opener) !== panel && !opener.closest('.terminal-pane')) return;
  // Both are focusable only while they hold the focus.
  if (opener.matches('.pane-working, .workspace')) focusRightSide();
  else opener.focus({ preventScroll: true });
}

/** Hand the focus of a closed window back to its opener, else to the window under
 *  it, else to `fallback` or the right side. */
async function restoreFocus(
  panel: HTMLElement,
  fallback?: () => HTMLElement | undefined,
): Promise<void> {
  const focusIsLost = (): boolean => document.activeElement === document.body;
  pendingFocusRestores += 1;
  try {
    // After this update: the panel is gone and its opener enabled again.
    await restoresMayStart;
    if (!focusIsLost()) return;
    const opener = lastingOpener(panel);
    if (opener?.isConnected) focusOpener(opener);
    // A window closing in the same update may still have a better opener.
    await Promise.resolve();
    if (!focusIsLost()) return;
    if (!topmostDialog()) fallback?.()?.focus();
    if (focusIsLost()) placeLostFocus();
  } finally {
    pendingFocusRestores -= 1;
  }
}

export interface DialogFocusOptions {
  /** Takes the focus on open and must be enabled by then. Without one, the panel
   *  itself does. */
  firstFocus: () => HTMLElement | undefined;
  /** What the window shows. Another value brings the focus back to `firstFocus`. */
  shows?: () => unknown;
  /** Takes the focus on close when the opener cannot. Defaults to the right side. */
  fallback?: () => HTMLElement | undefined;
}

/**
 * Keyboard ownership for a window, or for a question asked inside one: it takes the
 * focus on mount unless another window covers it, keeps Tab inside, and hands the
 * focus back when it closes. Focus the user moved elsewhere, such as into the
 * terminal, is left where it is.
 *
 * The browser itself moves the focus, through shadow roots, radio groups and
 * webviews alike. Only going round is ours: the panel must end with an element that
 * takes the focus and calls the returned handler. `inert` cannot replace it, since
 * the terminal stays usable beside a window.
 *
 * @param panel The element of the window, read once mounted.
 * @returns The focus handler of the last element of the panel.
 */
export function useDialogFocus(panel: () => HTMLElement, options: DialogFocusOptions): () => void {
  // Read now: what opens the window may leave the page as the window comes.
  const opener = focusedElement();
  const openerWindow = opener && windowOf(opener);
  let isGoingBack = false;
  const handleTab = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab' || !isInTopmostDialog(panel())) return;
    const focused = document.activeElement;
    const first = firstTabStop(panel());
    if (isFocusLost() && activeWindow() === panel()) {
      // From nothing, the browser would go on behind the window.
      event.preventDefault();
      first?.focus();
    } else if (event.shiftKey && (focused === first || focused === panel())) {
      // From the end, the browser goes on to the last stop of the panel.
      isGoingBack = true;
      (panel().lastElementChild as HTMLElement).focus({ preventScroll: true });
      isGoingBack = false;
    }
  };
  onMount(() => {
    firstFocusOf.set(panel(), options.firstFocus);
    if (opener) openedFrom.set(panel(), { opener, window: openerWindow });
    document.addEventListener('keydown', handleTab, true);
    if (activeWindow() === panel() && !panel().contains(document.activeElement)) {
      focusWindow(panel());
    }
  });
  createEffect(
    on(
      createMemo(() => options.shows?.()),
      () => activeWindow() === panel() && focusWindow(panel()),
      { defer: true },
    ),
  );
  onCleanup(() => {
    document.removeEventListener('keydown', handleTab, true);
    const focused = document.activeElement;
    // In another dialog counts too: the discard prompt closes along with its editor.
    if (focused !== document.body && !focused?.closest('[aria-modal="true"]')) return;
    void restoreFocus(panel(), options.fallback);
  });
  return () => {
    if (!isGoingBack) firstTabStop(panel())?.focus();
  };
}

/**
 * Backdrop click-to-close handlers that ignore clicks synthesised from a drag
 * that *began* inside the modal. Dragging a textarea's resize grip past the
 * modal edge releases the pointer over the backdrop; the browser then fires a
 * `click` on the nearest common ancestor of the press and release targets — the
 * backdrop — which a naive `onClick={onClose}` reads as a dismiss. Recording
 * whether the press landed on the backdrop and only closing when both the press
 * and the click target are the backdrop itself rejects those drag-out clicks.
 * The second click of a double click is rejected too: the first may have closed
 * what covered the backdrop there.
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
      pressedOnBackdrop = e.target === e.currentTarget && e.detail < 2;
    },
    onClick: (e) => {
      if (pressedOnBackdrop && e.target === e.currentTarget) onClose();
    },
  };
}
