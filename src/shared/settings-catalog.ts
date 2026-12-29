import { DEFAULT_THEME, THEME_VALUES, themeLabel } from './themes';
import type {
  AutoSyncSettings,
  CardMinWidthPrefs,
  TerminalXtermColors,
  TerminalXtermPrefs,
  UiFont,
  UiFontCategory,
  UiFontSize,
  UiFontWeight,
} from './types';
import {
  DEFAULT_CARD_MIN_WIDTH,
  DEFAULT_TERMINAL_SHORTCUTS,
  DEFAULT_UI_FONT_CATEGORY,
  DEFAULT_XTERM_PREFS,
} from './types';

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

interface Choice<Value extends string = string> {
  readonly value: Value;
  readonly label: string;
}

export interface CatalogSetting {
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
    | 'repositories'
    | 'retired';
  /** The heading it is under in its section. */
  readonly group?: string;
  /** For a setting that shares its line with others, such as the size of a font. */
  readonly line?: { readonly key: string; readonly name: string };
  readonly name: string;
  readonly description?: string;
  /** What finds it in a search, beyond its other texts. */
  readonly searchWords?: string;
  /** For a choice, in the order of its menu. */
  readonly choices?: readonly Choice[];
  readonly unit?: string;
  readonly min?: number;
  readonly max?: number;
  /** What its arrows add, 1 by default. The number may have decimals only if this has some. */
  readonly step?: number;
  /** For a memory size. */
  readonly canBeZero?: boolean;
  /** The key of the switch that turns on what it sets. */
  readonly needs?: string;
  /** It never waits for Save. */
  readonly isAppliedAtOnce?: boolean;
  /** Only a command changes it. */
  readonly isReadOnly?: boolean;
}

/** The choices of a menu, from a label for every value. */
const choicesOf = <Value extends string>(labels: Record<Value, string>): Choice<Value>[] =>
  (Object.entries(labels) as [Value, string][]).map(([value, label]) => ({ value, label }));

export const UI_FONT_OPTIONS = choicesOf<UiFont>({
  default: 'Theme default',
  sans: 'Sans-serif (Figtree)',
  serif: 'Serif (Cormorant)',
  mono: 'Monospace',
  system: 'System UI',
  georgia: 'Georgia',
  times: 'Times New Roman',
  helvetica: 'Helvetica',
  verdana: 'Verdana',
  trebuchet: 'Trebuchet MS',
  palatino: 'Palatino',
  courier: 'Courier New',
});

export const UI_FONT_WEIGHT_OPTIONS = choicesOf<UiFontWeight>({
  default: 'Default weight',
  light: 'Light',
  regular: 'Regular',
  medium: 'Medium',
  semibold: 'Semibold',
  bold: 'Bold',
});

export const UI_FONT_SIZE_OPTIONS = choicesOf<UiFontSize>({
  default: 'Default size',
  xs: 'Smallest (85%)',
  sm: 'Smaller (92%)',
  lg: 'Larger (112%)',
  xl: 'Largest (128%)',
});

export const CURSOR_STYLES = choicesOf<NonNullable<TerminalXtermPrefs['cursor_style']>>({
  block: 'Block',
  underline: 'Underline',
  bar: 'Bar',
});

export const SYNC_INTEGRATIONS = choicesOf<NonNullable<AutoSyncSettings['integration']>>({
  off: 'Off — no fetch or integration',
  'ff-only': 'Fast-forward only (default)',
  'safe-merge': 'Safe merge (opt-in)',
});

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
    const key = `uiFonts.${category}`;
    const common = {
      type: 'choice',
      section: 'appearance',
      group: 'Interface fonts',
      line: { key, name },
      description,
      searchWords: 'font typeface',
    } as const;
    return [
      {
        ...common,
        key: `${key}.family`,
        default: DEFAULT_UI_FONT_CATEGORY.family,
        choices: UI_FONT_OPTIONS,
        name: `${name} font family`,
      },
      {
        ...common,
        key: `${key}.weight`,
        default: DEFAULT_UI_FONT_CATEGORY.weight,
        choices: UI_FONT_WEIGHT_OPTIONS,
        name: `${name} weight`,
      },
      {
        ...common,
        key: `${key}.size`,
        default: DEFAULT_UI_FONT_CATEGORY.size,
        choices: UI_FONT_SIZE_OPTIONS,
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
    group: 'Card sizes',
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
    group: 'Colours',
    line: { key: 'terminal.xterm.colors', name: 'Terminal colours' },
    name,
    description:
      'Leave a field blank to inherit the active theme. Values are CSS colours (hex, named, color-mix(...)).',
    searchWords: 'colour color ansi selection palette hex theme',
  }),
);

const MEMORY_WORDS =
  'memory containment cap limit oom crash scope systemd cgroup runaway agent leak';

/**
 * Every setting, in the order in which the Settings window is to show them. A new setting
 * needs an entry here and one in the schema: `config-parity.test.ts` names the one that is
 * missing. No zod in here, nor in what it imports: the window loads it.
 */
export const SETTINGS_CATALOG: readonly CatalogSetting[] = [
  {
    key: 'theme',
    type: 'choice',
    default: DEFAULT_THEME,
    choices: THEME_VALUES.map((value) => ({ value, label: themeLabel(value) })),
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
    group: 'Behaviour',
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
    group: 'Behaviour',
    name: 'Shell',
    searchWords: 'behaviour',
  },
  {
    key: 'terminal.screenshot_dir',
    type: 'path',
    default: null,
    section: 'terminal',
    group: 'Behaviour',
    name: 'Screenshot directory',
    searchWords: 'behaviour',
  },
  {
    key: 'terminal.shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Toggle terminal pane',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.screenshot_paste_shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.screenshot_paste_shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Paste latest screenshot path',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.move_tab_left_shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.move_tab_left_shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Previous tab',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.move_tab_right_shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.move_tab_right_shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Next tab',
    searchWords: 'shortcut keybinding',
  },
  {
    key: 'terminal.xterm.font_family',
    type: 'text',
    default: DEFAULT_XTERM_PREFS.font_family,
    section: 'terminal',
    group: 'Font',
    name: 'Font family',
  },
  {
    key: 'terminal.xterm.font_size',
    type: 'number',
    default: DEFAULT_XTERM_PREFS.font_size,
    section: 'terminal',
    group: 'Font',
    name: 'Font size (px)',
    unit: 'px',
    min: 6,
    max: 48,
  },
  {
    key: 'terminal.xterm.line_height',
    type: 'number',
    default: DEFAULT_XTERM_PREFS.line_height,
    section: 'terminal',
    group: 'Font',
    name: 'Line height',
    searchWords: 'font',
    min: 0.8,
    max: 2,
    step: 0.05,
  },
  {
    key: 'terminal.xterm.letter_spacing',
    type: 'number',
    default: DEFAULT_XTERM_PREFS.letter_spacing,
    section: 'terminal',
    group: 'Font',
    name: 'Letter spacing (px)',
    searchWords: 'font',
    unit: 'px',
    step: 0.5,
  },
  {
    key: 'terminal.xterm.font_weight',
    type: 'text',
    default: DEFAULT_XTERM_PREFS.font_weight,
    section: 'terminal',
    group: 'Font',
    name: 'Font weight',
  },
  {
    key: 'terminal.xterm.font_weight_bold',
    type: 'text',
    default: DEFAULT_XTERM_PREFS.font_weight_bold,
    section: 'terminal',
    group: 'Font',
    name: 'Bold weight',
    searchWords: 'font',
  },
  {
    key: 'terminal.xterm.cursor_style',
    type: 'choice',
    default: DEFAULT_XTERM_PREFS.cursor_style,
    choices: CURSOR_STYLES,
    section: 'terminal',
    group: 'Cursor and history',
    name: 'Cursor style',
  },
  {
    key: 'terminal.xterm.cursor_blink',
    type: 'switch',
    default: DEFAULT_XTERM_PREFS.cursor_blink,
    section: 'terminal',
    group: 'Cursor and history',
    name: 'Cursor blink',
  },
  {
    key: 'terminal.xterm.scrollback',
    type: 'number',
    default: DEFAULT_XTERM_PREFS.scrollback,
    section: 'terminal',
    group: 'Cursor and history',
    name: 'Scrollback (lines)',
    searchWords: 'buffer',
    unit: 'lines',
    min: 0,
    max: 100000,
  },
  {
    key: 'terminal.xterm.ligatures',
    type: 'switch',
    default: DEFAULT_XTERM_PREFS.ligatures,
    section: 'terminal',
    group: 'Cursor and history',
    name: 'Programming-font ligatures',
  },
  ...COLOUR_SETTINGS,
  {
    key: 'terminal.projectActions',
    type: 'list',
    default: [],
    section: 'terminal',
    group: 'Project menu actions',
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
    group: 'Project menu actions',
    name: 'New project actions',
    description:
      "Each entry appears in the Projects pane's + New menu. Templates accept {today}, {conception}, {conceptionPath}. Agent (when set) spawns a fresh tab — e.g. bind 'Start new project' to claude-deepseek-v4-pro to get a fresh agent shell on every click.",
  },
  {
    key: 'terminal.memory.enabled',
    type: 'switch',
    default: true,
    section: 'terminal',
    group: 'Memory limits',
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
    group: 'Memory limits',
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
    group: 'Memory limits',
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
    group: 'Memory limits',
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
    group: 'Memory limits',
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
    group: 'Memory limits',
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
    group: 'Memory limits',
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
    group: 'Performance recording',
    name: 'Record main-process performance counters',
    description:
      'Records main-process counters — event-loop delay, the OSC scan, the output of each tab — to .condash/perf/ as JSONL, one record every 2.5 s. Off by default; while off the instrumentation is inert and an ordinary run pays nothing. Records older than 14 days are pruned automatically, as are the oldest files whenever the directory exceeds 200 MB — copy anything you need to keep. The same toggle sits in the Diagnostics pane, shown from the right bar, next to the figures it feeds.',
    searchWords: 'perf performance recording profiling event loop lag latency measure',
    isAppliedAtOnce: true,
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
  ).flatMap(([slot, name]): CatalogSetting[] => {
    const key = `open_with.${slot}`;
    const common = {
      type: 'text',
      default: null,
      section: 'open-with',
      line: { key, name },
      description:
        'The IDE / terminal commands behind the per-folder "Open in…" menu — per-machine, since they point at binaries on this computer. {path} is substituted with the absolute path.',
      searchWords: 'open editor vscode idea',
    } as const;
    return [
      { ...common, key: `${key}.label`, name: `${name} label` },
      { ...common, key: `${key}.command`, name: `${name} command` },
    ];
  }),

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
    choices: SYNC_INTEGRATIONS,
    section: 'auto-sync',
    name: 'Upstream integration',
    description:
      'Safe merge preserves both histories, prose and curated rows. Requires a clean checkout; handwritten conflicts still need manual reconciliation. Never rebases or force-pushes.',
    searchWords: 'sync git fast-forward',
  },

  {
    key: 'recentConceptionPaths',
    type: 'list',
    default: [],
    section: 'recents',
    name: 'Recent conceptions',
    description:
      'Newest first. Drives the File → Open Recent submenu. Removing a path here also removes it from the menu — your active conception is unaffected.',
    searchWords: 'history',
    isAppliedAtOnce: true,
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

  {
    key: 'retired_apps',
    type: 'list',
    default: [],
    section: 'retired',
    name: 'Retired apps',
    description:
      'Old names that past projects may still use. Changed with the condash applications command.',
    searchWords: 'handle alias',
    isReadOnly: true,
  },
];

/** What the window draws on one line: a setting, or those that share it. A line is found,
 *  counted, put back to its default and undone as a whole. */
export interface SettingsLine {
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly section: CatalogSetting['section'];
  readonly group?: string;
  readonly settings: readonly CatalogSetting[];
}

/** The lines of the window, in its order. */
export const SETTINGS_LINES: readonly SettingsLine[] = SETTINGS_CATALOG.reduce<SettingsLine[]>(
  (lines, setting) => {
    const last = lines.at(-1);
    if (setting.line && last?.key === setting.line.key) {
      return [...lines.slice(0, -1), { ...last, settings: [...last.settings, setting] }];
    }
    const { key, name } = setting.line ?? setting;
    const { description, section, group } = setting;
    return [...lines, { key, name, description, section, group, settings: [setting] }];
  },
  [],
);
