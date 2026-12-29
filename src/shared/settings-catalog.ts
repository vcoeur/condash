import type { CardMinWidthPrefs, TerminalXtermColors, UiFontCategory } from './types';
import { DEFAULT_CARD_MIN_WIDTH, DEFAULT_UI_FONT_CATEGORY } from './types';

/**
 * What condash uses while a setting is not in its file: a value, `null` for nothing, or how
 * it is found when it depends on the machine or on another setting.
 */
type SettingDefault =
  | boolean
  | number
  | string
  | readonly string[]
  | null
  | { readonly computed: string };

interface CatalogSetting {
  /** Its path in the file that owns it. `SCOPE_OF` tells which file, by the first part. */
  readonly key: string;
  readonly type:
    | 'switch'
    | 'number'
    | 'text'
    | 'path'
    | 'shortcut'
    | 'memory-size'
    | 'colour'
    | 'choice'
    | 'list';
  readonly default: SettingDefault;
  readonly section:
    | 'recents'
    | 'appearance'
    | 'terminal'
    | 'agents'
    | 'open-with'
    | 'auto-sync'
    | 'workspace'
    | 'repositories';
  readonly name: string;
  readonly description?: string;
  /** What finds it in a search, beyond its other texts. */
  readonly searchWords?: string;
  readonly unit?: string;
  readonly min?: number;
  readonly max?: number;
  /** What its arrows add, 1 by default. The number may have decimals only if this has some. */
  readonly step?: number;
  /** For a memory size. */
  readonly canBeZero?: boolean;
  /** The key of the switch that turns on what it sets. */
  readonly needs?: string;
}

const FONT_CATEGORIES: Record<UiFontCategory, { name: string; description: string }> = {
  cardTitle: { name: 'Card & list titles', description: 'Project and knowledge card titles.' },
  heading: {
    name: 'Pane & modal headings',
    description: 'Pane headers, section titles, and modal titles.',
  },
  body: {
    name: 'Body & UI text',
    description: 'Sidebar, controls, and general interface text.',
  },
  code: { name: 'Code & IDs', description: 'Code-pane names, deliverables, and code blocks.' },
  terminal: {
    name: 'Terminal',
    description:
      'Terminal tab names (the terminal canvas keeps its own font in Terminal settings).',
  },
};

const FONT_SETTINGS = Object.entries(FONT_CATEGORIES).flatMap(
  ([category, { name, description }]): CatalogSetting[] => {
    const common = {
      type: 'choice',
      section: 'appearance',
      description,
      searchWords: 'font typeface',
    } as const;
    const key = `uiFonts.${category}`;
    return [
      {
        ...common,
        key: `${key}.family`,
        default: DEFAULT_UI_FONT_CATEGORY.family,
        name: `${name} font family`,
      },
      {
        ...common,
        key: `${key}.weight`,
        default: DEFAULT_UI_FONT_CATEGORY.weight,
        name: `${name} weight`,
      },
      {
        ...common,
        key: `${key}.size`,
        default: DEFAULT_UI_FONT_CATEGORY.size,
        name: `${name} size`,
      },
    ];
  },
);

const CARD_NAMES: Record<keyof CardMinWidthPrefs, string> = {
  code: 'Code cards (Code pane)',
  knowledge: 'Knowledge cards (Knowledge pane)',
  resources: 'Resource cards (Resources pane)',
  skills: 'Skill cards (Skills pane)',
  deliverables: 'Deliverable cards (Deliverables pane)',
};

const CARD_SETTINGS = (Object.keys(CARD_NAMES) as (keyof CardMinWidthPrefs)[]).map(
  (pane): CatalogSetting => ({
    key: `cardMinWidth.${pane}`,
    type: 'number',
    default: DEFAULT_CARD_MIN_WIDTH[pane],
    section: 'appearance',
    name: CARD_NAMES[pane],
    description: 'Min width in CSS pixels.',
    searchWords: 'density grid column',
    unit: 'px',
    min: 120,
    max: 2400,
    step: 10,
  }),
);

const COLOUR_NAMES: Record<keyof TerminalXtermColors, string> = {
  foreground: 'Foreground',
  background: 'Background',
  cursor: 'Cursor',
  cursor_accent: 'Cursor accent',
  selection_background: 'Selection bg',
  black: 'ANSI black',
  red: 'ANSI red',
  green: 'ANSI green',
  yellow: 'ANSI yellow',
  blue: 'ANSI blue',
  magenta: 'ANSI magenta',
  cyan: 'ANSI cyan',
  white: 'ANSI white',
  bright_black: 'Bright black',
  bright_red: 'Bright red',
  bright_green: 'Bright green',
  bright_yellow: 'Bright yellow',
  bright_blue: 'Bright blue',
  bright_magenta: 'Bright magenta',
  bright_cyan: 'Bright cyan',
  bright_white: 'Bright white',
};

const COLOUR_SETTINGS = Object.entries(COLOUR_NAMES).map(
  ([colour, name]): CatalogSetting => ({
    key: `terminal.xterm.colors.${colour}`,
    type: 'colour',
    default: { computed: 'The colour of the active theme' },
    section: 'terminal',
    name,
    description:
      'Leave a field blank to inherit the active theme. Values are CSS colours (hex, named, color-mix(...)).',
    searchWords: 'colour color ansi selection palette hex theme',
  }),
);

const MEMORY_WORDS =
  'memory containment cap limit oom crash scope systemd cgroup runaway agent leak';

/**
 * Every setting, in the order of the Settings window. A new setting needs an entry here and
 * one in the schema: `config-parity.test.ts` names the one that is missing. No zod in here,
 * nor in what it imports: the window loads it.
 */
export const SETTINGS_CATALOG: readonly CatalogSetting[] = [
  {
    key: 'recentConceptionPaths',
    type: 'list',
    default: [],
    section: 'recents',
    name: 'Recent conceptions',
    description:
      'Newest first. Drives the File → Open Recent submenu. Removing a path here also removes it from the menu — your active conception is unaffected.',
    searchWords: 'history',
  },

  {
    key: 'theme',
    type: 'choice',
    default: 'system',
    section: 'appearance',
    name: 'Theme',
    description:
      'Selecting a theme applies it straight away. Save to keep it — closing without saving puts the current theme back.',
    searchWords: 'dark light colour color mode',
  },
  ...FONT_SETTINGS,
  ...CARD_SETTINGS,

  {
    key: 'terminal.autoRefreshOnTabSwitch',
    type: 'switch',
    default: true,
    section: 'terminal',
    name: 'Auto-refresh on tab switch',
    description:
      'On by default. Repaints the newly-active tab on every switch so a hidden tab never shows a stale snapshot — full-screen TUIs, plain shells, and agent sessions alike. Uncheck to restrict auto-refresh to full-screen TUIs only.',
    searchWords: 'behaviour',
  },
  {
    key: 'terminal.shell',
    type: 'path',
    default: {
      computed: 'The SHELL variable, else /bin/bash; on Windows the ComSpec variable, else cmd.exe',
    },
    section: 'terminal',
    name: 'Shell',
    searchWords: 'behaviour',
  },
  {
    key: 'terminal.screenshot_dir',
    type: 'path',
    default: null,
    section: 'terminal',
    name: 'Screenshot directory',
    searchWords: 'behaviour',
  },
  {
    key: 'terminal.shortcut',
    type: 'shortcut',
    default: 'Ctrl+`',
    section: 'terminal',
    name: 'Toggle terminal pane',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.screenshot_paste_shortcut',
    type: 'shortcut',
    default: 'Ctrl+Shift+V',
    section: 'terminal',
    name: 'Paste latest screenshot path',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.move_tab_left_shortcut',
    type: 'shortcut',
    default: 'Ctrl+Left',
    section: 'terminal',
    name: 'Previous tab',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.move_tab_right_shortcut',
    type: 'shortcut',
    default: 'Ctrl+Right',
    section: 'terminal',
    name: 'Next tab',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.projectActions',
    type: 'list',
    default: [],
    section: 'terminal',
    name: 'Project actions',
    description:
      "Each entry appears in the right-click menu of a project card and in the menu of the open project. Templates accept {slug}, {title}, {branch}, {apps}, … (see Help). Agent (when set) spawns a fresh tab running that agent instead of typing into the focused tab. Link tab records the tab↔project link the card's Link button writes — the built-in Work-on row always does.",
    searchWords: 'submit work-on',
  },
  {
    key: 'terminal.newProjectActions',
    type: 'list',
    default: [],
    section: 'terminal',
    name: 'New project actions',
    description:
      "Each entry appears in the Projects pane's + New menu. Templates accept {today}, {conception}, {conceptionPath}. Agent (when set) spawns a fresh tab — e.g. bind 'Start new project' to claude-deepseek-v4-pro to get a fresh agent shell on every click.",
  },
  {
    key: 'terminal.xterm.font_family',
    type: 'text',
    default: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    section: 'terminal',
    name: 'Font family',
  },
  {
    key: 'terminal.xterm.font_size',
    type: 'number',
    default: 12,
    section: 'terminal',
    name: 'Font size (px)',
    unit: 'px',
    min: 6,
    max: 48,
  },
  {
    key: 'terminal.xterm.line_height',
    type: 'number',
    default: 1,
    section: 'terminal',
    name: 'Line height',
    searchWords: 'font',
    min: 0.8,
    max: 2,
    step: 0.05,
  },
  {
    key: 'terminal.xterm.letter_spacing',
    type: 'number',
    default: 0,
    section: 'terminal',
    name: 'Letter spacing (px)',
    searchWords: 'font',
    unit: 'px',
    step: 0.5,
  },
  {
    key: 'terminal.xterm.font_weight',
    type: 'text',
    default: 'normal',
    section: 'terminal',
    name: 'Font weight',
  },
  {
    key: 'terminal.xterm.font_weight_bold',
    type: 'text',
    default: 'bold',
    section: 'terminal',
    name: 'Bold weight',
    searchWords: 'font',
  },
  {
    key: 'terminal.xterm.cursor_style',
    type: 'choice',
    default: 'block',
    section: 'terminal',
    name: 'Cursor style',
  },
  {
    key: 'terminal.xterm.cursor_blink',
    type: 'switch',
    default: true,
    section: 'terminal',
    name: 'Cursor blink',
  },
  {
    key: 'terminal.xterm.scrollback',
    type: 'number',
    default: 5000,
    section: 'terminal',
    name: 'Scrollback (lines)',
    searchWords: 'buffer',
    unit: 'lines',
    min: 0,
    max: 100000,
  },
  {
    key: 'terminal.xterm.ligatures',
    type: 'switch',
    default: false,
    section: 'terminal',
    name: 'Programming-font ligatures',
  },
  ...COLOUR_SETTINGS,
  {
    key: 'terminal.memory.enabled',
    type: 'switch',
    default: true,
    section: 'terminal',
    name: 'Contain each tab in its own memory scope',
    description:
      'Linux + systemd only (ignored elsewhere). Each terminal tab runs inside its own memory-limited systemd scope, so a runaway agent is OOM-killed alone instead of pressuring the whole machine.',
    searchWords: MEMORY_WORDS,
  },
  {
    key: 'terminal.memory.high',
    type: 'memory-size',
    default: '6G',
    section: 'terminal',
    name: 'Per-tab soft limit (MemoryHigh)',
    description:
      'Past this the kernel throttles and reclaims the tab, buying time before the hard cap.',
    searchWords: MEMORY_WORDS,
    needs: 'terminal.memory.enabled',
  },
  {
    key: 'terminal.memory.max',
    type: 'memory-size',
    default: '8G',
    section: 'terminal',
    name: 'Per-tab hard cap (MemoryMax)',
    description: 'A tab exceeding this trips its own cgroup OOM and dies alone.',
    searchWords: MEMORY_WORDS,
    needs: 'terminal.memory.enabled',
  },
  {
    key: 'terminal.memory.swapMax',
    type: 'memory-size',
    default: '2G',
    section: 'terminal',
    name: 'Per-tab swap cap (MemorySwapMax)',
    description: 'Stops a capped tab from exhausting system swap instead.',
    searchWords: MEMORY_WORDS,
    canBeZero: true,
    needs: 'terminal.memory.enabled',
  },
  {
    key: 'terminal.memory.appScope.enabled',
    type: 'switch',
    default: true,
    section: 'terminal',
    name: 'Backstop: cap condash’s own scope (prevents whole-session OOM)',
    description:
      "The app-scope backstop caps condash's own scope too, so a child that ever escapes the per-tab cap still can't trigger a whole-session OOM.",
    searchWords: MEMORY_WORDS,
  },
  {
    key: 'terminal.memory.appScope.max',
    type: 'memory-size',
    default: { computed: 'The memory of the machine minus 3 GB, or half of it when that is more' },
    section: 'terminal',
    name: 'App-scope hard cap (MemoryMax)',
    description:
      'Applied to condash’s app scope at startup. Default: physical RAM minus a reserve.',
    searchWords: `${MEMORY_WORDS} backstop`,
    needs: 'terminal.memory.appScope.enabled',
  },
  {
    key: 'terminal.memory.appScope.swapMax',
    type: 'memory-size',
    default: '2G',
    section: 'terminal',
    name: 'App-scope swap cap (MemorySwapMax)',
    description: 'The lever that stops a runaway from thrashing all of system swap.',
    searchWords: `${MEMORY_WORDS} backstop`,
    canBeZero: true,
    needs: 'terminal.memory.appScope.enabled',
  },
  {
    key: 'terminal.perf.enabled',
    type: 'switch',
    default: false,
    section: 'terminal',
    name: 'Record main-process performance counters',
    description:
      'Records main-process counters — event-loop delay, the OSC scan, the output of each tab — to .condash/perf/ as JSONL, one record every 2.5 s. Off by default; while off the instrumentation is inert and an ordinary run pays nothing. Records older than 14 days are pruned automatically, as are the oldest files whenever the directory exceeds 200 MB — copy anything you need to keep. The same toggle sits in the Diagnostics pane, shown from the right bar, next to the figures it feeds.',
    searchWords: 'perf performance recording profiling event loop lag latency measure',
  },

  {
    key: 'agents',
    type: 'list',
    default: [],
    section: 'agents',
    name: 'Launchers',
    description:
      "Terminal launchers listed in the tab-strip spawn dropdown — personal tools, the same in every conception. Each is a label shown in the menu plus a command run in a fresh tab; id is a stable identity referenced by project actions. Point command at a wrapper on your PATH (e.g. claude-kimi) or inline it (e.g. claude). The command inherits the terminal's environment — condash injects no provider env or tokens. Mark agents Favourite to show them directly in the new-tab menu; the rest move under a More ▸ fly-out (with none marked, every agent is listed inline). Enable Seed prompt via flags when the command speaks agedum's --prompt so project actions pass the prompt in argv instead of typing it into the live TUI.",
    searchWords: 'codex',
  },

  ...(
    [
      ['main_ide', 'Main IDE'],
      ['secondary_ide', 'Secondary IDE'],
      ['terminal', 'Terminal'],
    ] as const
  ).flatMap(([slot, name]): CatalogSetting[] => [
    {
      key: `open_with.${slot}.label`,
      type: 'text',
      default: null,
      section: 'open-with',
      name: `${name} label`,
      searchWords: 'open editor',
    },
    {
      key: `open_with.${slot}.command`,
      type: 'text',
      default: null,
      section: 'open-with',
      name: `${name} command`,
      description:
        'The IDE / terminal commands behind the per-folder "Open in…" menu — per-machine, since they point at binaries on this computer. {path} is substituted with the absolute path.',
      searchWords: 'editor vscode idea',
    },
  ]),

  {
    key: 'autoSync.enabled',
    type: 'switch',
    default: false,
    section: 'auto-sync',
    name: 'Automatically commit & push on a timer',
    description:
      'While a conception is open, condash can commit and push settled changes on a timer — running condash sync run for you, so a checkout shared by parallel agent sessions has one writer. Off by default. Files edited within the quiet period are left for the next sweep, so work in progress is never committed half-written. To keep a file out of auto-commit, gitignore it.',
    searchWords: 'git sweeper',
  },
  {
    key: 'autoSync.intervalMinutes',
    type: 'number',
    default: 10,
    section: 'auto-sync',
    name: 'Commit interval (minutes)',
    description: 'How often to sweep and commit. From 1 to 120. Default 10.',
    searchWords: 'sync git',
    unit: 'minutes',
    min: 1,
    max: 120,
    needs: 'autoSync.enabled',
  },
  {
    key: 'autoSync.quietPeriodSeconds',
    type: 'number',
    default: 90,
    section: 'auto-sync',
    name: 'Quiet period (seconds)',
    description:
      'A file edited more recently than this is left for the next sweep — the guard against committing mid-edit. Default 90. Set 0 to commit even just-touched files.',
    searchWords: 'sync git',
    unit: 'seconds',
    min: 0,
    max: 3600,
  },
  {
    key: 'autoSync.push',
    type: 'switch',
    default: true,
    section: 'auto-sync',
    name: 'Push after committing',
    searchWords: 'sync git',
  },
  {
    key: 'autoSync.integration',
    type: 'choice',
    default: 'ff-only',
    section: 'auto-sync',
    name: 'Upstream integration',
    description:
      'Safe merge preserves both histories, prose and curated rows. Requires a clean checkout; handwritten conflicts still need manual reconciliation. Never rebases or force-pushes.',
    searchWords: 'sync git fast-forward',
  },

  {
    key: 'workspace_path',
    type: 'path',
    default: null,
    section: 'workspace',
    name: 'Workspace path',
    searchWords: 'folder directory repositories',
  },
  {
    key: 'worktrees_path',
    type: 'path',
    default: { computed: 'src/worktrees in the home folder' },
    section: 'workspace',
    name: 'Worktrees path',
    searchWords: 'folder directory branch',
  },
  {
    key: 'long_lived_branches',
    type: 'list',
    default: ['main', 'master'],
    section: 'workspace',
    name: 'Protected branch patterns',
    description:
      'These branches are protected from condash worktrees remove and are never auto-deleted. Glob wildcards are supported: * matches any run of characters and ? matches one character (e.g. release/*, hotfix-?). When the list is empty, the runtime falls back to the default main + master, so leaving it empty does not disable protection. A non-empty list replaces that default rather than extending it — keep main and master here if you still want them protected.',
    searchWords: 'long lived',
  },

  {
    key: 'repositories',
    type: 'list',
    default: [],
    section: 'repositories',
    name: 'Repositories',
    description:
      'Each entry is either just a name (resolved against workspace_path) or an object with optional label, run, force_stop, install, env, and submodules. A { "section": "…" } entry inserts a header above the repos that follow it, in this list and in the Code pane.',
    searchWords: 'app handle',
  },
];
