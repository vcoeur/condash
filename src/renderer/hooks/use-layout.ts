import { createMemo, createSignal, onCleanup } from 'solid-js';
import type { LayoutState, WorkingSurface } from '@shared/types';
import { DEFAULT_PROJECTS_SPLIT, MAX_PROJECTS_SPLIT, MIN_PROJECTS_SPLIT } from '@shared/types';
import { getBootstrap } from '../bootstrap';
import { createSaveReport } from './save-report';
import { hasTerminalTab, hideTerminal, leaveFocusToTerminal } from '../modal-helpers';

/** Renderer-side default; mirrors the main-process `DEFAULT_LAYOUT`. Used as
 *  the pre-load signal value and to back-fill fields a persisted layout
 *  predates. */
const DEFAULT_LAYOUT: LayoutState = {
  projects: true,
  working: 'code',
  terminal: true,
  projectsSplit: DEFAULT_PROJECTS_SPLIT,
};

/** Splitter thickness in px — mirrored in the grid template. The area that can
 *  be grabbed is wider: `.top-band-splitter::after`. */
const SPLITTER_PX = 1;

/** The Projects pane is never narrower than this, unless the band cannot hold
 *  both minimums: the right side then keeps its own. */
const MIN_PROJECTS_PX = 400;

/** The right side is never narrower than this. It is also what guarantees the
 *  splitter stays on screen, so a narrowed window can always be dragged back. */
const MIN_RIGHT_PX = 200;

/**
 * Keep a stored fraction inside the schema's bounds.
 *
 * These bounds must stay **looser** than the px clamp in `splitColumns`, which
 * is the constraint that actually decides where the splitter can sit. If the
 * fraction bound were the tighter of the two they would disagree on a very
 * wide band: dragging fully left pins the pane at 400px, but 400/5120 is 0.078,
 * and rounding that up to a 0.1 floor would re-render the pane at 512px — the
 * handle visibly jumping the instant the mouse is released, with the user
 * unable to park it at the minimum they were just shown.
 */
export function clampSplit(fraction: number): number {
  if (!Number.isFinite(fraction)) return DEFAULT_PROJECTS_SPLIT;
  return Math.min(MAX_PROJECTS_SPLIT, Math.max(MIN_PROJECTS_SPLIT, fraction));
}

/**
 * Grid template for the top band's split state.
 *
 * The Projects column is a **percentage** so the split holds its proportions
 * across a window resize, bounded so neither pane collapses. The bound on the
 * right side is applied last: in a band too narrow for both minimums, the
 * Projects pane gives way and the splitter stays visible.
 */
export function splitColumns(fraction: number): string {
  const percent = (clampSplit(fraction) * 100).toFixed(4);
  const cap = `calc(100% - ${MIN_RIGHT_PX + SPLITTER_PX}px)`;
  return `min(max(${MIN_PROJECTS_PX}px, ${percent}%), ${cap}) ${SPLITTER_PX}px 1fr`;
}

/** The width of the Projects pane in a band, the nearest to `desired` that `splitColumns`
 *  can show. In pixels. */
export function clampProjectsWidth(desired: number, bandWidth: number): number {
  const cap = bandWidth - MIN_RIGHT_PX - SPLITTER_PX;
  return Math.max(0, Math.min(cap, Math.max(MIN_PROJECTS_PX, desired)));
}

/**
 * Apply the modal auto-collapse mask to a persisted layout for display: while
 * `autoCollapsed` the terminal reads as closed; otherwise the layout passes
 * through by reference (so the display memo stays referentially stable). The
 * input is never mutated, which is what keeps the collapse out of persistence —
 * `updateLayout` reads the untouched persisted preference, not the masked view.
 *
 * @param base The persisted layout (the saved terminal preference).
 * @param autoCollapsed Whether a modal is currently auto-collapsing the terminal.
 * @returns The layout to display; `base` unchanged when not collapsed.
 */
export function maskTerminal(base: LayoutState, autoCollapsed: boolean): LayoutState {
  return autoCollapsed ? { ...base, terminal: false } : base;
}

export interface UseLayoutDeps {
  flashToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}

export interface UseLayout {
  layout: () => LayoutState;
  /** Apply a layout patch and persist it. The persistence is fire-and-
   *  forget: any settings.json write failure surfaces as a toast but the
   *  UI state is the source of truth for the session. */
  updateLayout: (patch: Partial<LayoutState>) => void;
  toggleTerminal: () => void;
  /** Programmatic/menu selection shows the surface without toggling it. */
  selectWorking: (next: WorkingSurface) => void;
  toggleWorking: (next: WorkingSurface) => void;
  /** Open the pane, and leave the focus alone. */
  ensureTerminalOpen: () => void;
  /** The user asks for the terminal: open the pane and give it the focus. */
  showTerminal: () => void;
  /** Set the ephemeral modal auto-collapse mask: `true` hides the terminal for
   *  display only (the persisted preference is untouched), `false` reveals it.
   *  Cleared by any user terminal toggle. Driven by the height-modal effect in
   *  App so a doc/overlay reclaims the terminal's band while it is open. */
  setTerminalAutoCollapsed: (collapsed: boolean) => void;
  /** Grid columns inside the top band. Three states:
   *   - both Projects and working visible: split with the user-resizable
   *     Projects width on the left.
   *   - one hidden: the other fills.
   *   - none visible: top band is collapsed (handled at the wrapper). */
  topBandStyle: () => Record<string, string>;
  /** Drag the Projects ↔ working-surface splitter. Coalesces mousemove
   *  updates: writes grid columns straight to the DOM at most once per
   *  frame and skips the Solid signal during the drag to keep INP
   *  bounded on heavily-populated pages. Final width is committed to
   *  layout state on mouseup. */
  startSplitterDrag: (event: MouseEvent) => void;
  /** Change the width of the Projects pane, as a drag of that many pixels does. */
  changeSplitBy: (pixels: number) => void;
  /** The width of the Projects pane and its limits in this window, in pixels. */
  projectsWidth: () => { value: number; min: number; max: number };
  /** The `ref` of the top band, whose width sets these limits. */
  registerBand: (band: HTMLElement) => void;
}

export function useLayout(deps: UseLayoutDeps): UseLayout {
  // Composite-layout state — replaces the prior single-`tab` selector.
  // Default mirrors the persisted server-side default until the real
  // value loads (avoids a frame of empty UI).
  // Persisted layout — the source of truth written to settings.json. Its
  // `terminal` field is the user's saved preference; the modal auto-collapse
  // never writes here (it toggles `autoCollapsed` below), so a transient
  // collapse can never leak into persistence.
  const [persisted, setPersisted] = createSignal<LayoutState>({ ...DEFAULT_LAYOUT });

  // Ephemeral modal auto-collapse mask — true while a height-taking modal has
  // collapsed the terminal. Display-only: it never persists, and any user
  // terminal toggle (through `updateLayout`) clears it.
  const [autoCollapsed, setAutoCollapsed] = createSignal(false);

  // The layout every consumer reads: the persisted state with the terminal
  // masked shut while the auto-collapse is active. Persistence reads `persisted`
  // directly, so the mask is transparent to the UI yet invisible to settings.json.
  const layout = createMemo<LayoutState>(() => maskTerminal(persisted(), autoCollapsed()));

  void getBootstrap()
    // Merge over the defaults so a layout persisted before a field existed
    // (e.g. `leftView`) is back-filled rather than landing as `undefined`.
    .then((boot) => setPersisted({ ...DEFAULT_LAYOUT, ...boot.layout }))
    .catch((err) => deps.flashToast(`Could not load layout: ${(err as Error).message}`, 'error'));

  const reportSave = createSaveReport(deps.flashToast, 'Could not persist layout');
  const updateLayout = (patch: Partial<LayoutState>): void => {
    // A user-intended terminal change supersedes an active modal auto-collapse.
    if (patch.terminal !== undefined) setAutoCollapsed(false);
    const next = { ...persisted(), ...patch };
    setPersisted(next);
    reportSave(window.condash.setLayout(next));
  };

  const toggleTerminal = (): void => {
    if (layout().terminal) hideTerminal(() => updateLayout({ terminal: false }));
    else if (hasTerminalTab()) showTerminal();
    // No terminal would ever take the focus.
    else ensureTerminalOpen();
  };
  const selectWorking = (next: WorkingSurface): void => updateLayout({ working: next });
  const toggleWorking = (next: WorkingSurface): void =>
    updateLayout({ working: layout().working === next ? 'none' : next });
  const ensureTerminalOpen = (): void => {
    if (!layout().terminal) updateLayout({ terminal: true });
  };
  const showTerminal = (): void => {
    // First: the focus can only wait in a terminal pane that is open.
    ensureTerminalOpen();
    leaveFocusToTerminal();
  };
  const setTerminalAutoCollapsed = (collapsed: boolean): void => {
    setAutoCollapsed(collapsed);
  };

  const topBandStyle = (): Record<string, string> => ({
    'grid-template-columns':
      layout().projects && layout().working !== 'none'
        ? splitColumns(layout().projectsSplit)
        : '1fr',
  });

  let band: HTMLElement | undefined;
  let bandObserver: ResizeObserver | undefined;
  const [bandWidth, setBandWidth] = createSignal(0);
  const registerBand = (element: HTMLElement): void => {
    band = element;
    bandObserver?.disconnect();
    bandObserver = new ResizeObserver(([entry]) => setBandWidth(entry.contentRect.width));
    bandObserver.observe(element);
  };
  onCleanup(() => bandObserver?.disconnect());

  const projectsWidth = (): { value: number; min: number; max: number } => ({
    value: clampProjectsWidth(clampSplit(layout().projectsSplit) * bandWidth(), bandWidth()),
    min: clampProjectsWidth(0, bandWidth()),
    max: clampProjectsWidth(Infinity, bandWidth()),
  });

  const changeSplitBy = (pixels: number): void => {
    if (!band) return;
    // The observer reports a resize of the window some frames late.
    setBandWidth(band.getBoundingClientRect().width);
    const { value } = projectsWidth();
    const next = clampProjectsWidth(value + pixels, bandWidth());
    // No visible change: keep a stored split that the window is currently capping.
    if (next !== value) updateLayout({ projectsSplit: clampSplit(next / bandWidth()) });
  };

  const startSplitterDrag = (event: MouseEvent): void => {
    const draggedBand = band;
    if (!draggedBand) return;
    // Left mouse only — right/middle should fall through to the OS
    // context menu / paste, not start a resize.
    if (event.button !== 0) return;
    event.preventDefault();
    const rect = draggedBand.getBoundingClientRect();
    // The handle can be grabbed beside its line: keep that distance, or the line
    // jumps under the pointer on the first move.
    const handle = event.currentTarget as HTMLElement;
    const grabOffset = event.clientX - handle.getBoundingClientRect().left;
    let pendingX: number | null = null;
    let rafId: number | null = null;
    let lastSplit = clampSplit(layout().projectsSplit);
    const flush = (): void => {
      rafId = null;
      if (pendingX === null) return;
      const desired = pendingX - grabOffset - rect.left;
      const clamped = clampProjectsWidth(desired, rect.width);
      // Persist what was actually *rendered*, and only while the band is wide
      // enough for the gesture to say anything: below both minimums the pane
      // stays at one width for every pointer position, so the drag is no preference.
      if (clampProjectsWidth(Infinity, rect.width) > MIN_PROJECTS_PX)
        lastSplit = clampSplit(clamped / rect.width);
      // Straight to the DOM in px during the drag — the pointer is the source
      // of truth here, and skipping the signal keeps INP bounded.
      draggedBand.style.gridTemplateColumns = `${Math.round(clamped)}px ${SPLITTER_PX}px 1fr`;
    };
    const onMove = (e: MouseEvent): void => {
      pendingX = e.clientX;
      if (rafId === null) rafId = requestAnimationFrame(flush);
    };
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      // Run the queued frame rather than dropping it. `onMove` only records the
      // pointer and schedules `flush`, and `lastSplit` moves *only* inside
      // `flush` — so a small nudge completed inside a single ~16ms frame has
      // never flushed, and cancelling outright would commit the pre-drag split
      // and snap the handle back. On longer drags this is the difference
      // between committing where the pointer was released and where it was one
      // frame earlier.
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        flush();
      }
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      // Commit as a fraction of the band so the split survives a resize. Write
      // the resolved template back explicitly too: the drag left a px value on
      // the element, and relying on Solid to diff it away would leave the pane
      // pinned if the new fraction happened to render the same string.
      draggedBand.style.gridTemplateColumns = splitColumns(lastSplit);
      updateLayout({ projectsSplit: lastSplit });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  return {
    layout,
    updateLayout,
    toggleTerminal,
    selectWorking,
    toggleWorking,
    ensureTerminalOpen,
    showTerminal,
    setTerminalAutoCollapsed,
    topBandStyle,
    startSplitterDrag,
    changeSplitBy,
    projectsWidth,
    registerBand,
  };
}
