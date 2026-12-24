// Renderer view-state: which panes are visible and how the composite window
// is arranged. This is conceptually the renderer's UI state, peeled out of the
// general IPC-contract grab-bag into its own module. It stays under `shared/`
// (rather than `renderer/`) because the layout is persisted through the
// settings IPC contract — `getLayout` / `setLayout` in `shared/api.ts`, the
// `layout` field on `Settings`, and the native menu's checkbox sync in
// `main/menu.ts` all reference these shapes — so the main process and the
// renderer must agree on one definition.

/**
 * Every surface the right pane can show, in right-bar order; Dashboard lives in
 * the bottom band. The settings schema and the migrator both read this list: a
 * surface one of them misses would make every later layout save fail.
 */
export const WORKING_SURFACES = [
  'code',
  'knowledge',
  'resources',
  'skills',
  'automations',
  'logs',
  'diagnostics',
] as const;

export type WorkingSurface = (typeof WORKING_SURFACES)[number];

/** Persisted independent Projects, working-slot and Terminal visibility. */
export interface LayoutState {
  /** Whether the Projects band is visible. */
  projects: boolean;
  /** Selected right-slot surface, or `none` while hidden. */
  working: WorkingSurface | 'none';
  terminal: boolean;
  /** Where the Projects ↔ working-surface splitter sits, as a **fraction of the
   * band width** (0–1), when both panes are visible. A fraction rather than CSS
   * pixels so the split holds its proportions when the window is resized — a
   * stored pixel width silently pushed the splitter (and the whole working
   * surface) off the right edge of a narrowed window, where it could not be
   * dragged back. The renderer clamps it so neither pane can be squeezed below
   * a usable minimum. */
  projectsSplit: number;
}

/**
 * Bounds for `projectsSplit`. Deliberately far wider than any position the UI
 * can produce: the *real* constraint is the renderer's px clamp (400px for the
 * Projects pane, 200px for the right side), and these exist only so a
 * hand-edited settings.json can't store something absurd. Keeping them loose is load-bearing — a tighter
 * fraction bound would disagree with the px clamp on a wide monitor and snap
 * the splitter away from where the user released it. 0.02 stays out of the way
 * up to a ~10000px band.
 */
export const MIN_PROJECTS_SPLIT = 0.02;
export const MAX_PROJECTS_SPLIT = 0.98;
export const DEFAULT_PROJECTS_SPLIT = 0.32;
