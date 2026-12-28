import { createEffect, createSignal, onCleanup, onMount } from 'solid-js';

interface MenuAnchor {
  top: number;
  left: number;
}

interface DropdownMenu {
  /** Open or close the menu. */
  isOpen: () => boolean;
  /** Anchor coords (top/left of the portal'd menu) — null while closed. */
  anchor: () => MenuAnchor | null;
  /** Wire the trigger's `ref={…}` callback. */
  setTrigger: (el: HTMLElement | undefined) => void;
  /** Wire the portal'd menu's `ref={…}` callback — the helper re-runs
   *  positionMenu after mount so it can flip above when the menu's
   *  rendered height would otherwise spill below the viewport. */
  setMenu: (el: HTMLElement | undefined) => void;
  /** Toggle the menu — pass the click event so propagation stops. */
  toggle: (e: MouseEvent) => void;
  /** Open the menu programmatically (e.g. from a keyboard handler that
   *  already swallowed the event). */
  open: () => void;
  /** Open the menu anchored at a viewport coordinate (a right-click cursor
   *  point) instead of a trigger element. Reuses the same viewport-flip and
   *  outside-click / Escape dismissal as the trigger-anchored path.
   *  `focusOnClose` names what gets the focus back when the menu closes, and is
   *  asked only then; it is not a trigger, so a click on it still closes the menu.
   *  `fromKeyboard` puts the focus on the first entry, and needs a `focusOnClose`
   *  to return to. */
  openAt: (
    x: number,
    y: number,
    focusOnClose?: () => HTMLElement | undefined,
    fromKeyboard?: boolean,
  ) => void;
  /** Close programmatically (e.g. after picking a menu item). The options are those
   *  of the focus given back. */
  close: (options?: FocusOptions) => void;
}

export interface CreateDropdownMenuOptions {
  /** Which edge of the trigger to anchor the menu to. Default `right` —
   *  the menu's right edge lines up with the trigger's right edge (callers
   *  apply `transform: translateX(-100%)` in CSS). With `left`, the menu's
   *  left edge aligns with the trigger's left edge (no transform needed),
   *  which fits triggers in the left part of the viewport — e.g. the
   *  terminal strip's spawn dropdown. */
  align?: 'left' | 'right';
  /** Whether the view that holds the trigger is on screen. The menu is portalled,
   *  so a view that stays mounted while hidden must say when to close it. */
  onScreen?: () => boolean;
  /** Whether the helper moves the focus through the entries. Default true; false
   *  for a menu that handles its own arrow keys. */
  arrowKeys?: boolean;
}

/** Every menu on the page, by the test of the keys it takes. */
const menus = new Set<(event: KeyboardEvent) => boolean>();

/** Whether an open menu takes this key, before the window it is drawn over. */
export function isKeyOfOpenMenu(event: KeyboardEvent): boolean {
  return [...menus].some((takesKey) => takesKey(event));
}

/** What closes each open menu. */
const closersOfOpenMenus = new Set<() => void>();

/** Close every open menu, as when an entry is chosen. */
export function closeMenus(): void {
  for (const close of [...closersOfOpenMenus]) close();
}

const [openMenuCount, setOpenMenuCount] = createSignal(0);

/** Whether a menu is open anywhere. Reactive. */
export const isAnyMenuOpen = (): boolean => openMenuCount() > 0;

/** What the arrows stop on. A checkbox is the entry of a multiple choice. */
const ENTRY_SELECTOR = 'button:enabled, input[type="checkbox"]:enabled';

/**
 * Solid hook that drives a click-to-open dropdown menu portal'd against
 * a trigger button. Pulled out of `panes/code.tsx` where the same
 * positionMenu / onDocClick / onScrollOrResize dance was duplicated
 * across `RepoCardMenu` and `BranchActions`.
 *
 * Default (right-aligned): `top = trigger.bottom + 4`, `left =
 * trigger.right`. Callers apply `transform: translateX(-100%)` so the
 * menu's right edge lines up with the trigger's right edge. With
 * `align: 'left'`, the anchor is `left = trigger.left` and no transform
 * is needed.
 *
 * If the rendered menu would overflow the viewport bottom, the helper
 * flips the anchor above the trigger automatically. If it would run off the
 * side, the helper moves it back inside.
 *
 * Up, Down, Home and End move the focus through the entries. Opened with the
 * keyboard, the first entry takes the focus; opened with the mouse, the focus
 * stays where it is until the first arrow.
 */
export function createDropdownMenu(options: CreateDropdownMenuOptions = {}): DropdownMenu {
  const align = options.align ?? 'right';
  const [openSig, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  let triggerEl: HTMLElement | undefined;
  let menuEl: HTMLElement | undefined;
  // Set by openAt() for cursor-anchored (right-click) menus; cleared by the
  // trigger-anchored open paths so the two modes can't bleed into each other.
  let cursorPoint: { x: number; y: number } | null = null;
  let cursorFocusOnClose: (() => HTMLElement | undefined) | undefined;
  let focusFirstEntry = false;

  const focusOnClose = (): HTMLElement | undefined =>
    cursorPoint ? cursorFocusOnClose?.() : triggerEl;

  /** Closing removes the menu: a focus inside it, or lost with one of its
   *  entries, goes back to where the menu was opened from. */
  const closeMenu = (options?: FocusOptions): void => {
    const focused = document.activeElement;
    if (focused === document.body || menuEl?.contains(focused)) focusOnClose()?.focus(options);
    setOpen(false);
  };
  createEffect(() => {
    if (options.onScreen?.() === false) setOpen(false);
  });
  createEffect(() => {
    if (!openSig()) return;
    setOpenMenuCount((count) => count + 1);
    closersOfOpenMenus.add(closeMenu);
    onCleanup(() => {
      setOpenMenuCount((count) => count - 1);
      closersOfOpenMenus.delete(closeMenu);
    });
  });

  const positionMenu = (): void => {
    // A cursor menu anchors to a zero-size rect at the click point; otherwise
    // anchor to the trigger element's box.
    const rect = cursorPoint
      ? { top: cursorPoint.y, bottom: cursorPoint.y, left: cursorPoint.x, right: cursorPoint.x }
      : triggerEl?.getBoundingClientRect();
    if (!rect) return;
    const margin = 8;
    // 8 px gap (was 4 px) so the menu doesn't visually merge with the
    // trigger button; matches the "+ New" button's visual rhythm.
    // Cursor menus open flush at the pointer (no gap).
    const gap = cursorPoint ? 0 : 8;
    let top = rect.bottom + gap;
    const menuH = menuEl?.getBoundingClientRect().height ?? 0;
    if (menuH > 0 && top + menuH > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - gap - menuH);
    }
    // `left` is the menu's left edge, or its right edge when right-aligned.
    let left = align === 'left' ? rect.left : rect.right;
    const menuW = menuEl?.getBoundingClientRect().width ?? 0;
    if (align === 'left' && left + menuW > window.innerWidth) {
      left = Math.max(margin, window.innerWidth - margin - menuW);
    } else if (align === 'right' && left - menuW < 0) {
      left = margin + menuW;
    }
    // De-dupe so an unchanged position does not emit. The menu body in
    // action-dropdown-button.tsx reads `anchor()` inside a JSX expression
    // slot (an IIFE that returns the menu div); Solid wraps the slot in
    // a reactive computation, so any emit re-runs the IIFE — recreating
    // the menu div *and every child <button>*. `setMenu` then re-schedules
    // positionMenu via requestAnimationFrame on the new mount, which used
    // to setAnchor with a fresh object even for identical coordinates →
    // infinite re-render → menu items detach between mousedown and mouseup
    // → clicks never fire. This guard breaks the loop.
    const current = anchor();
    if (current && current.top === top && current.left === left) return;
    setAnchor({ top, left });
  };

  const onDocClick = (e: MouseEvent): void => {
    if (!openSig()) return;
    const target = e.target as Node;
    if (!cursorPoint && triggerEl?.contains(target)) return;
    if (menuEl?.contains(target)) return;
    setOpen(false);
  };

  const onScrollOrResize = (): void => {
    if (openSig()) positionMenu();
  };

  const entries = (): HTMLElement[] =>
    [...(menuEl?.querySelectorAll<HTMLElement>(ENTRY_SELECTOR) ?? [])].filter((entry) =>
      entry.checkVisibility({ visibilityProperty: true }),
    );

  const moveFocus = (key: string): void => {
    focusFirstEntry = false;
    const list = entries();
    const current = list.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (key === 'End' || (key === 'ArrowUp' && current <= 0)) next = list.length - 1;
    else if (key === 'ArrowUp') next = current - 1;
    else if (key === 'ArrowDown') next = (current + 1) % list.length;
    list[next]?.focus();
  };

  /** What needs the menu on screen: its real size, and its entries. */
  const settleMenu = (): void => {
    positionMenu();
    if (focusFirstEntry) moveFocus('Home');
  };

  const takesKey = (e: KeyboardEvent): boolean => {
    if (!openSig()) return false;
    if (e.key === 'Escape') return true;
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    // A window opened over the menu owns its other keys.
    const dialog = document.activeElement?.closest('[aria-modal="true"]');
    return !dialog || dialog.contains(focusOnClose() ?? null);
  };

  // Capture phase + stopPropagation, so that neither a modal under the menu nor
  // a terminal that still has the focus gets the key too.
  const onKeyDown = (e: KeyboardEvent): void => {
    const consume = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (!openSig()) {
      // The Enter that chose an entry, still held down, would open the menu again.
      if (e.key === 'Enter' && e.repeat && focusOnClose()?.contains(e.target as Node)) consume();
      return;
    }
    if (!takesKey(e)) return;
    // Without it, keyboard-only users could not cancel the menu.
    if (e.key === 'Escape') {
      consume();
      closeMenu();
      return;
    }
    if (e.key === 'Tab') {
      consume();
      closeMenu();
      focusOnClose()?.focus();
      return;
    }
    // The Enter that opened the menu, still held down, would press its first entry.
    if (e.key === 'Enter' && e.repeat) {
      consume();
      return;
    }
    if (options.arrowKeys === false) return;
    if (e.shiftKey || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    consume();
    moveFocus(e.key);
  };

  onMount(() => {
    menus.add(takesKey);
    document.addEventListener('click', onDocClick, true);
    // A right-click that opens another menu closes this one: only one gets the arrows.
    document.addEventListener('contextmenu', onDocClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onScrollOrResize, true);
    window.addEventListener('scroll', onScrollOrResize, true);
  });
  onCleanup(() => {
    menus.delete(takesKey);
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('contextmenu', onDocClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', onScrollOrResize, true);
    window.removeEventListener('scroll', onScrollOrResize, true);
  });

  return {
    isOpen: openSig,
    anchor,
    setTrigger: (el) => {
      triggerEl = el;
    },
    setMenu: (el) => {
      menuEl = el;
      // Re-position with the actual rendered height so we can flip above
      // the trigger when the menu would otherwise spill below the
      // viewport (e.g. card sitting near the bottom of the page).
      if (!el) return;
      requestAnimationFrame(settleMenu);
    },
    toggle: (e: MouseEvent): void => {
      e.stopPropagation();
      if (openSig()) {
        setOpen(false);
        return;
      }
      cursorPoint = null;
      // A click made with Enter or Space has no click count.
      focusFirstEntry = options.arrowKeys !== false && e.detail === 0;
      positionMenu();
      setOpen(true);
    },
    open: () => {
      if (openSig()) return;
      cursorPoint = null;
      focusFirstEntry = options.arrowKeys !== false;
      positionMenu();
      setOpen(true);
    },
    openAt: (x, y, focusOnCloseOfCursor, fromKeyboard = false): void => {
      const wasOpen = openSig();
      cursorPoint = { x, y };
      cursorFocusOnClose = focusOnCloseOfCursor;
      focusFirstEntry = fromKeyboard;
      positionMenu();
      setOpen(true);
      if (wasOpen) requestAnimationFrame(settleMenu);
    },
    close: closeMenu,
  };
}
