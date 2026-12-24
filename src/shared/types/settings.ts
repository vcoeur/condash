// Persisted settings: the top-level `Settings` shape plus the per-pane prefs
// it nests (tree expansion, card min-widths, skill scope) and the "open with"
// editor slots.

import type { Theme, UiFont, UiFontSize, UiFontWeight } from './common';
import type { LayoutState } from './layout';
import type { TerminalPrefs } from './terminal';
import type { TaskConfigEntry } from './task-runs';
import type { VoicePrefs } from './voice';

/** Scope toggle in the Skills pane. `conception` reads the active
 *  conception's `AGENTS.md` + `.agents/skills/` tree; `user` reads the
 *  per-machine agedum sources at `~/.config/agents/AGENTS.md` +
 *  `~/.config/agents/skills/`. The pane is read-only in both scopes; condash
 *  surfaces the agedum source-of-truth and never edits it. */
export type SkillScope = 'conception' | 'user';

export const SKILL_SCOPES: readonly SkillScope[] = ['conception', 'user'] as const;

export interface Settings {
  /** Currently-open conception path. Replaces the legacy `conceptionPath`
   * field; a one-shot migration in `readSettings` rewrites old files. */
  lastConceptionPath: string | null;
  /** Most-recently-opened conception paths, newest first. Capped on every
   * write — oldest evicted on overflow. Drives the File → Open Recent
   * submenu and the Global tab's recents list. */
  recentConceptionPaths: string[];
  theme: Theme;
  /** Per-category UI font choices (card titles, headings, body, code,
   * terminal). Unset — or any category left `default` — keeps the theme's
   * face for that surface, so doing nothing changes nothing. Per-machine,
   * like `theme` — a readability/taste choice. */
  uiFonts?: UiFontPrefs;
  /** Per-machine terminal prefs. Moved here from condash.json so each
   * laptop carries its own font/screenshot/keybinding choices. */
  terminal?: TerminalPrefs;
  /** Per-machine voice-dictation prefs (provider keys + model/voice
   * overrides). Global-only: the key fields are secrets and must never land
   * in a versioned conception settings file. Read by the main-process voice
   * adapter; the renderer never sees resolved key values. */
  voice?: VoicePrefs;
  /** Composite-layout visibility + sizes. Persisted globally (per-machine)
   * so a fresh launch reopens with the last layout. */
  layout?: LayoutState;
  /** First-launch welcome screen state. The screen shows automatically when
   * the conception tree has no items and no knowledge entries; setting
   * `dismissed` hides it permanently for users who manage trees entirely
   * outside the dashboard. `initShown` is the one-shot post-template-init
   * marker: init sets it to `false` so the welcome shows once on the next
   * load even though the seeded tree has knowledge entries, and the renderer
   * persists `true` the first time the welcome actually renders. */
  welcome?: { dismissed?: boolean; initShown?: boolean };
  /** Per-pane card grid min-width (CSS pixels). The grid uses
   * `minmax(min(<min>, 100%), 1fr)` so a row of *n* cards reflows to *n+1*
   * once the pane is wide enough to fit *n+1* cards each at this width.
   * Smaller values pack more cards per row at the same window size; larger
   * values keep cards roomy. Per-machine because what feels right depends
   * on the monitor, not the team. */
  cardMinWidth?: CardMinWidthPrefs;
  /** Per-pane set of expanded directory `relPath`s in the Knowledge,
   * Resources, and Skills panes. Empty (or missing) means every directory
   * is collapsed — that is the on-purpose first-load state per the issue
   * #89 spec. The empty-string entry stands in for the pane's root
   * directory; everything else matches a `relPath` returned by the tree
   * reader. The Skills pane uses one `skills` set per scope (the user/
   * conception toggle is a small dimension, so two sets are stored under
   * a single key — see `TreeExpansionPrefs`). Per-machine because the
   * answer is "what was I last looking at on this laptop", not a team
   * convention. */
  treeExpansion?: TreeExpansionPrefs;
  /** Branch names that the Code pane's top-of-pane filter pins as visible
   * on every app card. The primary worktree row is always rendered; this
   * set is additive on top of it. Per-machine because the answer is "what
   * I'm actively working on right now on this laptop", not a team rule. */
  selectedBranches?: string[];
  /** Whether the branch-pin selector is in "All (sticky)" mode: every
   *  branch is shown and any branch created later is implicitly pinned.
   *  False = custom (`selectedBranches` is honoured exactly; empty means
   *  "only main"). Defaults to true on first read when `selectedBranches`
   *  is empty/undefined, false otherwise — preserves existing behaviour
   *  for users with an explicit selection. Issue #169. */
  branchFilterStickyAll?: boolean;
  /** Active scope toggle in the Skills pane (conception vs user). The
   *  user-scope reads agedum sources at `~/.config/agents/`; the conception
   *  scope reads `<conception>/.agents/`. Persisted per-machine; defaults
   *  to `conception`. */
  skillsActiveScope?: SkillScope;
  /** Per-task schedule / log-routing config keyed by task slug (capability
   *  1). Conception-scoped (`SCOPE_OF.taskConfig === 'conception'`): the writer
   *  (`setTaskConfig`) and reader (`getTaskConfig`) target
   *  `<conception>/.condash/settings.json`, never this per-machine global file.
   *  Declared here only so a global settings.json written by a pre-scope-fix
   *  build — which misrouted the key into the global file — still type-checks
   *  on read until the scope-partition migrator lifts it to the conception. */
  taskConfig?: Record<string, TaskConfigEntry>;
  /** Slugs of the starred projects (Projects-pane star flag). Conception-scoped
   *  (`SCOPE_OF.starredProjects === 'conception'`): the writer
   *  (`setProjectStar`) and reader (`getStarredProjects`) target
   *  `<conception>/.condash/settings.json`, never this per-machine global file.
   *  Declared here for the same reason as `taskConfig` above — so a global
   *  settings.json carrying a misrouted key still type-checks on read until the
   *  scope-partition migrator lifts it to the conception. */
  starredProjects?: string[];
}

/**
 * One-shot boot bundle returned by the `bootstrap` IPC. Collapses the active
 * conception path plus every mount-time settings getter (theme, layout,
 * welcome, card min-widths, tree expansion, branch filter, skills scope, open-
 * with slots, terminal prefs, voice enabled) into a single round-trip + a
 * single settings read in main, so the renderer's stores start without the
 * serial `getConceptionPath` gate and without ~15 separate settings reads
 * (review finding S6). Each field
 * carries the exact value — same shape — its individual getter would return, so
 * a renderer store can seed from it interchangeably. The individual getters stay
 * for reloads / other call sites.
 */
export interface BootstrapData {
  /** Active conception path (`getConceptionPath`). */
  conceptionPath: string | null;
  /** Effective theme (`getTheme`). */
  theme: Theme;
  /** Fully-resolved per-category UI fonts (`resolveUiFonts`). */
  uiFonts: ResolvedUiFonts;
  /** Composite layout, DEFAULT_LAYOUT-backfilled by main (`getLayout`). */
  layout: LayoutState;
  /** First-launch welcome dismissed flag (`getWelcomeDismissed`). */
  welcomeDismissed: boolean;
  /** Whether the welcome was shown once after a template init
   *  (`getWelcomeInitShown`). `false` marks a pending show-after-init. */
  welcomeInitShown: boolean;
  /** Fully-resolved per-pane card min-widths (`getCardMinWidth`). */
  cardMinWidth: Required<CardMinWidthPrefs>;
  /** Fully-resolved per-pane tree-expansion sets (`getTreeExpansion`). */
  treeExpansion: Required<TreeExpansionPrefs>;
  /** Pinned branches, deduped (`getSelectedBranches`). */
  selectedBranches: string[];
  /** Branch-pin "All (sticky)" mode (`getBranchFilterStickyAll`). */
  branchFilterStickyAll: boolean;
  /** Skills-pane active scope (`getSkillsActiveScope`). */
  skillsActiveScope: SkillScope;
  /** Configured Open-With slots (`listOpenWith`). */
  openWith: OpenWithSlots;
  /** Effective terminal prefs (`termGetPrefs`). */
  terminalPrefs: TerminalPrefs;
  /** Whether voice dictation + readback is enabled (`voice.enabled` — the
   *  default is off). The renderer hides the pane controls unless true;
   *  the Settings modal live-fires changes to this after a save. */
  voiceEnabled: boolean;
  /** Push-to-talk chord (`voice.pptShortcut`). Unset → the
   *  `Ctrl+Shift+Space` default; the empty string disables push-to-talk.
   *  Live-fired by the Settings modal after a global save. */
  voicePptShortcut?: string;
}

/** Sets of expanded directory `relPath`s for the three tree panes. The
 * empty-string entry is the root of that pane. */
export interface TreeExpansionPrefs {
  knowledge?: string[];
  resources?: string[];
  /** Conception-scope skills tree (`<conception>/.agents/skills/`). The
   *  pre-reframe per-harness keys (`skillsGeneric`, `skillsClaude`,
   *  `skillsKimi`, `skillsOpencode`) collapsed into this single key when
   *  the Skills pane switched to agedum sources. The legacy `skills` key
   *  is read for back-compat but never written. */
  skills?: string[];
  /** User-scope skills tree (`~/.config/agents/skills/`). */
  skillsUser?: string[];
}

/** Per-pane card min-width in CSS pixels. The Projects pane has none: it is
 * always one column. Used in the grid template
 * `minmax(min(<min>, 100%), 1fr)`. Each field is optional — a missing
 * field falls back to the built-in default (`DEFAULT_CARD_MIN_WIDTH`). */
export interface CardMinWidthPrefs {
  code?: number;
  knowledge?: number;
  resources?: number;
  skills?: number;
  logs?: number;
  tasks?: number;
  deliverables?: number;
}

/** Built-in defaults for the seven card grids. Match the literal pixel
 * values previously baked into the pane stylesheets — changing one of
 * these silently changes the layout on every machine that hasn't set the
 * matching key in settings.json, so do it deliberately. */
export const DEFAULT_CARD_MIN_WIDTH = {
  code: 650,
  knowledge: 520,
  resources: 280,
  skills: 280,
  logs: 400,
  tasks: 340,
  deliverables: 340,
} as const satisfies Required<CardMinWidthPrefs>;

/** Canonical list of card-grid keys, derived from the one place the panes are
 * enumerated (`DEFAULT_CARD_MIN_WIDTH`). The config schema and the settings IPC
 * import this rather than hand-maintaining their own copies — a stale copy is
 * exactly how `logs` / `tasks` / `deliverables` shipped unsavable. Adding a pane
 * to `DEFAULT_CARD_MIN_WIDTH` extends every consumer automatically. */
export const CARD_MIN_WIDTH_KEYS = Object.keys(
  DEFAULT_CARD_MIN_WIDTH,
) as (keyof CardMinWidthPrefs)[];

/** The UI surfaces grouped into one font choice each. A category controls
 *  every element in its group at once (e.g. `cardTitle` drives project,
 *  knowledge, and task card titles together). */
export const UI_FONT_CATEGORIES = ['cardTitle', 'heading', 'body', 'code', 'terminal'] as const;
export type UiFontCategory = (typeof UI_FONT_CATEGORIES)[number];

/** One category's typography: a font family plus weight and relative-size
 *  variants. Each field is optional — a missing (or `default`) field keeps the
 *  face/weight/size the element's own stylesheet assigns. */
export interface UiFontCategoryPrefs {
  family?: UiFont;
  weight?: UiFontWeight;
  size?: UiFontSize;
}

/** Per-category typography choices. Each category is optional — a missing (or
 *  all-`default`) category keeps the theme's rendering for that surface
 *  (`DEFAULT_UI_FONTS`). */
export interface UiFontPrefs {
  /** Project, knowledge, and task card/list titles, open project's title. */
  cardTitle?: UiFontCategoryPrefs;
  /** Pane headers, section titles, modal titles. */
  heading?: UiFontCategoryPrefs;
  /** Sidebar, controls, and general body/UI text. */
  body?: UiFontCategoryPrefs;
  /** Task ids, code-pane names, deliverables, and code blocks. */
  code?: UiFontCategoryPrefs;
  /** Terminal chrome and log viewers (the xterm canvas keeps its own
   *  Settings → Terminal font). */
  terminal?: UiFontCategoryPrefs;
}

/** Built-in default for one category: keep the element's own face/weight/size.
 *  Each `default` sets no CSS variable, so an all-default record renders
 *  exactly as before the picker existed. */
export const DEFAULT_UI_FONT_CATEGORY = {
  family: 'default',
  weight: 'default',
  size: 'default',
} as const satisfies Required<UiFontCategoryPrefs>;

/** A fully-resolved font record — every category present, every field filled.
 *  The bootstrap bundle and the live-apply hook work with this shape. */
export type ResolvedUiFonts = Record<UiFontCategory, Required<UiFontCategoryPrefs>>;

export type OpenWithSlotKey = 'main_ide' | 'secondary_ide' | 'terminal';

export interface OpenWithSlot {
  label: string;
  command: string;
}

export type OpenWithSlots = Partial<Record<OpenWithSlotKey, OpenWithSlot>>;
