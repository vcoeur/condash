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
  /** What "More" adds to the description. */
  readonly details?: string;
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
  off: 'Do nothing',
  'ff-only': 'Fast-forward only',
  'safe-merge': 'Safe merge',
});

const FONT_CATEGORIES: Record<UiFontCategory, { name: string; description: string }> = {
  cardTitle: { name: 'Card and list titles', description: 'Project and knowledge card titles.' },
  heading: {
    name: 'Headings',
    description: 'Pane headers, section titles and window titles.',
  },
  body: { name: 'Interface text', description: 'Sidebar, controls and general text.' },
  code: { name: 'Code and ids', description: 'Code pane names, deliverables and code blocks.' },
  terminal: {
    name: 'Terminal tab names',
    description: 'The terminal itself has its own font, in Terminal → Font.',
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
      searchWords: 'font typeface size weight',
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
  code: 'Code card width',
  knowledge: 'Knowledge card width',
  resources: 'Resources card width',
  skills: 'Skills card width',
  deliverables: 'Deliverables card width',
};

const CARD_SETTINGS = (Object.keys(CARD_NAMES) as (keyof CardMinWidthPrefs)[]).map(
  (pane): CatalogSetting => ({
    key: `cardMinWidth.${pane}`,
    type: 'number',
    default: DEFAULT_CARD_MIN_WIDTH[pane],
    section: 'appearance',
    group: 'Card sizes',
    name: CARD_NAMES[pane],
    description: 'Narrowest a card gets before the grid drops a column.',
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
    description: '21 colours: text, background, cursor, selection and the 16 ANSI colours.',
    details:
      'An empty field takes the colour of the theme. A value is a CSS colour: hex, a name or color-mix(…).',
    searchWords: 'colour color ansi selection palette hex theme',
  }),
);

const MEMORY_WORDS =
  'memory ram containment cap limit oom crash scope systemd cgroup runaway leak MemoryHigh MemoryMax MemorySwapMax';

/**
 * Every setting, in the order in which the Settings window shows them. A new setting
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
    description: 'Shown at once; kept when you save.',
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
    name: 'Refresh on tab switch',
    description: 'Repaints a tab when you switch to it, so it never shows an old image.',
    details: 'When off, only full-screen programs are refreshed automatically.',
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
    description: 'Program started in a new tab.',
    searchWords: 'bash zsh fish',
  },
  {
    key: 'terminal.screenshot_dir',
    type: 'path',
    default: null,
    section: 'terminal',
    group: 'Behaviour',
    name: 'Screenshot folder',
    description: 'Where “Paste latest screenshot path” looks.',
    searchWords: 'directory',
  },
  {
    key: 'terminal.shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Show or hide the terminal',
    searchWords: 'shortcut keyboard key binding',
  },
  {
    key: 'terminal.screenshot_paste_shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.screenshot_paste_shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Paste latest screenshot path',
    searchWords: 'shortcut keyboard key binding',
  },
  {
    key: 'terminal.move_tab_left_shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.move_tab_left_shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Previous tab',
    searchWords: 'shortcut keyboard key binding',
  },
  {
    key: 'terminal.move_tab_right_shortcut',
    type: 'shortcut',
    default: DEFAULT_TERMINAL_SHORTCUTS.move_tab_right_shortcut,
    section: 'terminal',
    group: 'Shortcuts',
    name: 'Next tab',
    searchWords: 'shortcut keyboard key binding',
  },
  {
    key: 'terminal.xterm.font_family',
    type: 'text',
    default: DEFAULT_XTERM_PREFS.font_family,
    section: 'terminal',
    group: 'Font',
    name: 'Font family',
    description: 'Font of the terminal text.',
  },
  {
    key: 'terminal.xterm.font_size',
    type: 'number',
    default: DEFAULT_XTERM_PREFS.font_size,
    section: 'terminal',
    group: 'Font',
    name: 'Font size',
    description: 'Size of the terminal text.',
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
    name: 'Letter spacing',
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
    name: 'Weight',
    description: 'normal, bold, or a number such as 500.',
    searchWords: 'font',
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
    name: 'Blinking cursor',
  },
  {
    key: 'terminal.xterm.scrollback',
    type: 'number',
    default: DEFAULT_XTERM_PREFS.scrollback,
    section: 'terminal',
    group: 'Cursor and history',
    name: 'History kept on screen',
    description: 'Lines you can scroll back to.',
    searchWords: 'scrollback buffer',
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
    name: 'Ligatures',
    description: 'Joins characters such as => in fonts that support it.',
    searchWords: 'font programming',
  },
  ...COLOUR_SETTINGS,
  {
    key: 'terminal.projectActions',
    type: 'list',
    default: [],
    section: 'terminal',
    group: 'Project menu actions',
    name: 'Project actions',
    description: 'Shown in the menu of a project.',
    details:
      'A template accepts {slug}, {title}, {branch}, {apps} and the other names listed in Help. With an agent, the action opens a new tab that runs it instead of typing in the current tab. “Link tab” links the tab to the project, as its Link button does; Work on always does.',
    searchWords: 'right-click submit work-on template prompt',
  },
  {
    key: 'terminal.newProjectActions',
    type: 'list',
    default: [],
    section: 'terminal',
    group: 'Project menu actions',
    name: 'New project actions',
    description: 'Shown in the “+ New” menu of the Projects pane.',
    details:
      'A template accepts {today}, {conception} and {conceptionPath}. With an agent, the action opens a new tab that runs it.',
    searchWords: 'template prompt',
  },
  {
    key: 'terminal.memory.enabled',
    type: 'switch',
    default: true,
    section: 'terminal',
    group: 'Memory limits',
    name: 'Limit each tab',
    description:
      'A program that uses too much memory is stopped alone, without taking the machine down.',
    details: 'Linux with systemd only; ignored elsewhere.',
    searchWords: MEMORY_WORDS,
  },
  {
    key: 'terminal.memory.high',
    type: 'memory-size',
    default: '6G',
    section: 'terminal',
    group: 'Memory limits',
    name: 'Tab: slow down above',
    description: 'The system slows the tab down before the hard limit.',
    searchWords: MEMORY_WORDS,
    needs: 'terminal.memory.enabled',
  },
  {
    key: 'terminal.memory.max',
    type: 'memory-size',
    default: '8G',
    section: 'terminal',
    group: 'Memory limits',
    name: 'Tab: stop above',
    searchWords: MEMORY_WORDS,
    needs: 'terminal.memory.enabled',
  },
  {
    key: 'terminal.memory.swapMax',
    type: 'memory-size',
    default: '2G',
    section: 'terminal',
    group: 'Memory limits',
    name: 'Tab: most swap',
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
    name: 'Limit condash itself',
    description: 'A second guard, for programs that escape the tab limit.',
    searchWords: MEMORY_WORDS,
  },
  {
    key: 'terminal.memory.appScope.max',
    type: 'memory-size',
    default: { computed: 'The memory of the machine minus 3 GB, or half of it when that is more' },
    section: 'terminal',
    group: 'Memory limits',
    name: 'condash: stop above',
    description: 'Read when condash starts.',
    searchWords: `${MEMORY_WORDS} backstop`,
    needs: 'terminal.memory.appScope.enabled',
  },
  {
    key: 'terminal.memory.appScope.swapMax',
    type: 'memory-size',
    default: '2G',
    section: 'terminal',
    group: 'Memory limits',
    name: 'condash: most swap',
    description: 'Read when condash starts.',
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
    name: 'Record performance figures',
    description: 'Applied at once, without Save. Also in the Diagnostics pane.',
    details:
      'Writes the delays of the main process and the output of each tab to .condash/perf/, one record every 2.5 s. Records are removed after 14 days, the oldest first when the folder exceeds 200 MB: copy any that you need to keep.',
    searchWords: 'perf counters diagnostics profiling event loop lag latency measure',
    isAppliedAtOnce: true,
  },

  {
    key: 'agents',
    type: 'list',
    default: [],
    section: 'agents',
    name: 'Launchers',
    description: 'Favourites show directly in the new-tab menu; the others are under More.',
    details:
      'Without a favourite, all show directly. A command runs in a new tab, with the environment of the terminal: a program of your PATH, or a whole command line. Project actions name a launcher by its id. “Seed prompt via flags” is for a command that takes the --prompt of agedum: the prompt of an action is then passed to it instead of being typed.',
    searchWords: 'agent codex claude',
  },

  ...(
    [
      ['main_ide', 'Main editor', 'ide vscode idea'],
      ['secondary_ide', 'Second editor', 'ide vscode'],
      ['terminal', 'External terminal', 'open'],
    ] as const
  ).flatMap(([slot, name, searchWords]): CatalogSetting[] => {
    const key = `open_with.${slot}`;
    const common = {
      type: 'text',
      default: null,
      section: 'open-with',
      line: { key, name },
      description: '{path} is replaced by the folder.',
      searchWords,
    } as const;
    return [
      { ...common, key: `${key}.command`, name: `${name} command` },
      { ...common, key: `${key}.label`, name: `${name} name in the menu` },
    ];
  }),

  {
    key: 'autoSync.enabled',
    type: 'switch',
    default: false,
    section: 'auto-sync',
    name: 'Commit on a timer',
    description: 'Only the open conception, and only files nobody is editing.',
    details:
      'Sessions that work in the same folder at the same time then have one writer. To keep a file out of the commits, add it to .gitignore.',
    searchWords: 'sync git sweeper automatic',
  },
  {
    key: 'autoSync.intervalMinutes',
    type: 'number',
    default: 10,
    section: 'auto-sync',
    name: 'Every',
    searchWords: 'sync git commit interval',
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
    name: 'Leave recent edits alone for',
    description: 'A file edited more recently waits for the next commit.',
    details: '0 commits a file that was just written too.',
    searchWords: 'sync git quiet period',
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
    name: 'When the remote has new commits',
    details:
      'Safe merge keeps both histories and needs a clean checkout. It never rebases or force-pushes. A conflict in a text stays yours to solve.',
    searchWords: 'sync git merge upstream integration',
  },

  {
    key: 'recentConceptionPaths',
    type: 'list',
    default: [],
    section: 'recents',
    name: 'Recent conceptions',
    description: 'Applied at once, without Save. Removing one only takes it off the menu.',
    searchWords: 'open history',
    isAppliedAtOnce: true,
  },

  {
    key: 'workspace_path',
    type: 'path',
    default: null,
    section: 'workspace',
    name: 'Repositories folder',
    description: 'Where the main checkouts are.',
    searchWords: 'workspace path directory',
  },
  {
    key: 'worktrees_path',
    type: 'path',
    default: { computed: 'src/worktrees in the home folder' },
    section: 'workspace',
    name: 'Worktrees folder',
    description: 'Where condash creates one folder per branch.',
    searchWords: 'path directory',
  },
  {
    key: 'long_lived_branches',
    type: 'list',
    default: ['main', 'master'],
    section: 'workspace',
    name: 'Protected branches',
    description: 'One per line, * matches anything. Never removed by condash.',
    details:
      'Your list replaces the default one: keep main and master in it if you want them protected. ? matches one character.',
    searchWords: 'long lived pattern delete',
  },

  {
    key: 'repositories',
    type: 'list',
    default: [],
    section: 'repositories',
    name: 'Repositories',
    description: 'Drag to reorder.',
    details:
      'A name is enough: it is the folder of the repository in the repositories folder. A heading groups the repositories below it, here and in the Code pane.',
    searchWords: 'app run handle heading section',
  },

  {
    key: 'retired_apps',
    type: 'list',
    default: [],
    section: 'retired',
    name: 'Retired apps',
    description: 'Changed with “condash applications”, shown here so you can find them.',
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
  readonly details?: string;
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
    const { description, details, section, group } = setting;
    return [...lines, { key, name, description, details, section, group, settings: [setting] }];
  },
  [],
);
