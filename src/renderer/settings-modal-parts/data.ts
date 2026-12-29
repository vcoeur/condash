import type {
  ActionTemplate,
  Agent,
  AutoSyncSettings,
  CardMinWidthPrefs,
  TerminalPrefs,
  Theme,
  UiFontPrefs,
} from '@shared/types';
import { appHandle } from '@shared/app-color';
import { isSectionMarker, type RawRepo, type RawSubmoduleRepo } from '@shared/config-types';
import type { SettingsLine } from '@shared/settings-catalog';

/** Which file owns a setting: `global`, the `settings.json` of this machine; `conception`, the
 *  `.condash/settings.json` of the open conception. Never both. */
export type SettingsScope = 'global' | 'conception';

export type Section = SettingsLine['section'];

interface SectionMeta {
  id: Section;
  label: string;
  description: string;
  scope: SettingsScope;
}

/** The sections of the window, in its order: those of the machine, then of the conception. */
export const SECTIONS: readonly SectionMeta[] = [
  {
    id: 'appearance',
    label: 'Appearance',
    description: 'Theme, fonts and card sizes.',
    scope: 'global',
  },
  {
    id: 'terminal',
    label: 'Terminal',
    description: 'Shell, shortcuts, look, menu actions and memory limits.',
    scope: 'global',
  },
  {
    id: 'agents',
    label: 'Launchers',
    description: 'Programs offered when you open a terminal tab.',
    scope: 'global',
  },
  {
    id: 'open-with',
    label: 'Open with',
    description: 'Programs that open a repository from the Code pane.',
    scope: 'global',
  },
  {
    id: 'auto-sync',
    label: 'Auto-commit',
    description: 'Commits and pushes the open conception on a timer.',
    scope: 'global',
  },
  {
    id: 'recents',
    label: 'Recent conceptions',
    description: 'Shown in File → Open Recent.',
    scope: 'global',
  },
  {
    id: 'workspace',
    label: 'Folders and branches',
    description: 'Where the code of this conception is.',
    scope: 'conception',
  },
  {
    id: 'repositories',
    label: 'Repositories',
    description: 'Apps shown in the Code pane, in this order.',
    scope: 'conception',
  },
  {
    id: 'retired',
    label: 'Retired apps',
    description: 'Old names that past projects may still use.',
    scope: 'conception',
  },
];

/** The file of each scope, as an error names it. */
export const SCOPE_FILE: Record<SettingsScope, string> = {
  global: 'settings.json',
  conception: '.condash/settings.json',
};

export const SCOPE_LABEL: Record<SettingsScope, string> = {
  global: 'This machine',
  conception: 'This conception',
};

/** Tells the scopes apart without their colour. */
export const SCOPE_MARK: Record<SettingsScope, string> = { global: '●', conception: '◆' };

export const SCOPE_ORDER: readonly SettingsScope[] = ['global', 'conception'];

/**
 * Subset of the two disjoint config schemas that the Settings modal reads +
 * writes. Mirrors the keys of `globalSettingsSchema` / `conceptionConfigSchema`
 * from `src/main/config-schema.ts` — one RawConfig shape carries whichever
 * file's keys a save touches (the two schemas are disjoint, so there is no
 * overlap to reconcile). Schema keys the modal never edits (UI-state such as
 * `layout` / `treeExpansion` / `selectedBranches`, and
 * `retired_apps`) are intentionally omitted; the parity test in
 * `config-parity.test.ts` allowlists each with a reason so a NEW schema key
 * can't silently go missing from Settings.
 */
export interface RawConfig {
  $schema_doc?: string;
  workspace_path?: string;
  worktrees_path?: string;
  long_lived_branches?: string[];
  repositories?: RawRepo[];
  agents?: Agent[];
  open_with?: Record<string, { label?: string; command?: string }>;
  pdf_viewer?: string[];
  theme?: Theme;
  uiFonts?: UiFontPrefs;
  cardMinWidth?: CardMinWidthPrefs;
  terminal?: TerminalPrefs;
  /** GUI-driven periodic committer. Personal/global key. */
  autoSync?: AutoSyncSettings;
  /** Path-tracking fields — global file only, never written by a section. */
  lastConceptionPath?: string | null;
  recentConceptionPaths?: string[];
}

/**
 * Every top-level key of {@link RawConfig}, as runtime data. `RawConfig` is a TS
 * interface (erased at runtime), so the config-parity test can't read its keys
 * directly — this array is the runtime mirror it enumerates. The two guards keep
 * it in lock-step with the interface at **compile time** in both directions: the
 * `satisfies` clause rejects a key that isn't on `RawConfig`, and the
 * `satisfies` assertion below errors if a `RawConfig` field is missing from the
 * list. So a new field forces an entry here, and `config-parity.test.ts` then
 * forces that field to mirror the zod schemas.
 */
export const RAW_CONFIG_KEYS = [
  '$schema_doc',
  'workspace_path',
  'worktrees_path',
  'long_lived_branches',
  'repositories',
  'agents',
  'open_with',
  'pdf_viewer',
  'theme',
  'uiFonts',
  'cardMinWidth',
  'terminal',
  'autoSync',
  'lastConceptionPath',
  'recentConceptionPaths',
] as const satisfies readonly (keyof RawConfig)[];

// Compile-time completeness: errors if any RawConfig key is absent from
// RAW_CONFIG_KEYS above (the `satisfies` clause guards the reverse direction).
// A bare assertion statement, so it leaves no unused declaration for
// `noUnusedLocals` to flag.
true satisfies [Exclude<keyof RawConfig, (typeof RAW_CONFIG_KEYS)[number]>] extends [never]
  ? true
  : false;

/**
 * Repository entries that carry only `{ name }` (no label / run / force_stop /
 * submodules) collapse back to the bare-string shape on save. The full
 * editor renders both shapes the same way, but condash.json keeps its
 * compact form for entries that don't need extra fields.
 *
 * Also drops empty-string / undefined optional fields from the object form,
 * so a just-added row whose name is still blank stays as `{ "name": "" }` on
 * disk (visible row in the JSON, schema-valid `repoEntry`) rather than being
 * pruned away to `null` by the generic `pruneEmpty` pass.
 */
export function compactRepos(repos: RawRepo[]): RawRepo[] {
  return repos.map((entry) => {
    if (typeof entry === 'string') return entry;
    if (isSectionMarker(entry)) return { section: entry.section };
    // Repo-object variant from here on.
    const copy = { ...entry } as {
      name: string;
      path?: string;
      label?: string;
      run?: string;
      force_stop?: string;
      install?: string;
      pinned_branch?: string;
      env?: string[];
      submodules?: RawSubmoduleRepo[];
    };
    if (copy.submodules) {
      copy.submodules = compactRepos(copy.submodules) as RawSubmoduleRepo[];
      if (copy.submodules.length === 0) delete copy.submodules;
    }
    for (const k of Object.keys(copy) as (keyof typeof copy)[]) {
      if (k === 'name') continue;
      if (copy[k] === undefined || copy[k] === '') delete copy[k];
    }
    // Drop path when it is redundant (identical to name).
    if (copy.path === copy.name) delete copy.path;
    const extras = (Object.keys(copy) as (keyof typeof copy)[]).filter((k) => k !== 'name');
    // Only compact to a bare string when there is an actual name to compact
    // to — a blank placeholder row keeps the object shape so the user sees
    // it both in the editor and in the JSON file.
    if (extras.length === 0 && copy.name) return copy.name;
    return { ...copy, name: copy.name ?? '' };
  });
}

/** Stable JSON-based deep equality. Object keys are sorted recursively so
 *  the same logical shape always serialises identically. Backs both the
 *  per-section unsaved-changes pip and {@link mergeRawConfig}'s
 *  did-this-side-change test. */
export function stableEqual(a: unknown, b: unknown): boolean {
  return canonicalise(a) === canonicalise(b);
}

function canonicalise(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(canonicalise).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalise(v)}`).join(',')}}`;
}

/** A JSON object literal — the only shape {@link mergeRawConfig} recurses into.
 *  Arrays are deliberately excluded: see the merge's array note. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Three-way merge of a settings tree whose file changed on disk underneath a
 * staged edit.
 *
 * `base` is the file as it stood when the draft was seeded, `ours` is the
 * staged draft, `theirs` is the file as it stands now. A subtree only one side
 * moved takes that side's value; a subtree both sides moved recurses, so an
 * external write to `terminal.perf` survives a staged edit to
 * `terminal.memory` even though both sit under the same top-level key.
 *
 * Two deliberate asymmetries:
 *
 * - **Arrays and scalars are leaves**, except the lists of `ROW_IDENTITIES`, merged row by
 *   row when the outside change is clear. The rows of another list have no identity, and a
 *   half-merged array is a worse outcome than picking a side.
 * - **On a genuine leaf conflict, `ours` wins.** The staged value is the one
 *   the user is looking at and about to Save; silently substituting the disk
 *   value would make Save do something other than what the modal shows.
 *
 * Keys the user deleted stay deleted: absent in `ours` but present in `base` is
 * a change like any other, so `ours` (undefined) wins over a `theirs` that
 * still carries it.
 *
 * **A missing block or list counts as an empty one**, on every side. So a block that another
 * program deleted keeps only what is edited here, and one that is emptied here keeps what
 * the other program added.
 */
export function mergeRawConfig(base: RawConfig, ours: RawConfig, theirs: RawConfig): RawConfig {
  return mergeValue(base, ours, theirs) as RawConfig;
}

/** What identifies a row. Two rows that share a sign may be the same one; a row without
 *  any cannot be told from another. */
type SignsOf<Row> = (row: Row) => string[];

function signsOfRepo(repo: RawRepo): string[] {
  if (typeof repo === 'string') return signsOfRepo({ name: repo });
  if (isSectionMarker(repo)) return [`section ${repo.section}`];
  const { name, handle } = repo;
  const path = repo.path || name;
  const app = handle || name || path;
  const signs = [name && `name ${name}`, path && `path ${path}`, app && `handle ${appHandle(app)}`];
  return signs.filter((sign): sign is string => Boolean(sign));
}

const ROW_IDENTITIES: Record<string, SignsOf<never>> = {
  repositories: signsOfRepo,
  agents: (agent: Agent) => (agent.id ? [agent.id] : []),
};

/** The rows under each heading, which comes first; those above any heading are group 0. */
function groupsOf<Row extends RawRepo | Agent>(rows: Row[]): Row[][] {
  const groups: Row[][] = [[]];
  for (const row of rows) {
    if (isSectionMarker(row as RawRepo)) groups.push([]);
    groups[groups.length - 1].push(row);
  }
  return groups;
}

/**
 * Add to `ours` the rows that `theirs` added or changed. Only when that is all `theirs` did,
 * under the same headings, and each row can be told from the others: a wrong guess would
 * double a row or bring a deleted one back, so any doubt keeps `ours` whole.
 */
function mergeRows<Row extends RawRepo | Agent>(
  base: Row[],
  ours: Row[],
  theirs: Row[],
  signsOf: SignsOf<Row>,
): Row[] {
  const idOf = (row: Row): string => signsOf(row).join('\n');
  const headingsOf = (rows: Row[]): string[] =>
    rows.filter((row) => isSectionMarker(row as RawRepo)).map(idOf);
  const areDistinct = (rows: Row[]): boolean => {
    const signs = rows.flatMap(signsOf);
    return rows.every((row) => signsOf(row).length > 0) && new Set(signs).size === signs.length;
  };

  const baseIds = base.map(idOf);
  const isKnown = (row: Row): boolean => baseIds.includes(idOf(row));
  const known = theirs.filter(isKnown);
  const added = theirs.filter((row) => !isKnown(row));
  const isClear =
    stableEqual(known.map(idOf), baseIds) &&
    stableEqual(headingsOf(ours), headingsOf(theirs)) &&
    areDistinct(theirs) &&
    areDistinct([...ours, ...added]);
  if (!isClear) return ours;

  const latest = (row: Row): Row => {
    const index = baseIds.indexOf(idOf(row));
    return index >= 0 && stableEqual(row, base[index]) ? known[index] : row;
  };
  const theirGroups = groupsOf(theirs);
  return groupsOf(ours).flatMap((group, index) => {
    const merged = group.map(latest);
    let place = 0;
    for (const row of theirGroups[index]) {
      if (isKnown(row)) {
        place = merged.findIndex((other) => idOf(other) === idOf(row)) + 1 || place;
      } else {
        merged.splice(place, 0, row);
        place += 1;
      }
    }
    return merged;
  });
}

function mergeValue(
  base: unknown,
  ours: unknown,
  theirs: unknown,
  signsOf?: SignsOf<never>,
): unknown {
  if (stableEqual(ours, base)) return theirs;
  if (stableEqual(theirs, base)) return ours;
  const sides = [base, ours, theirs];
  const lists = sides.map((side) => side ?? []);
  if (signsOf && lists.every(Array.isArray)) {
    const [baseRows, ourRows, theirRows] = lists as never[][];
    const rows = mergeRows(baseRows, ourRows, theirRows, signsOf);
    return rows.length > 0 ? rows : ours;
  }
  const blocks = sides.map((side) => side ?? {});
  if (blocks.every(isPlainObject)) {
    const [baseBlock, ourBlock, theirBlock] = blocks;
    const merged: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(ourBlock), ...Object.keys(theirBlock)])) {
      const value = mergeValue(baseBlock[key], ourBlock[key], theirBlock[key], ROW_IDENTITIES[key]);
      if (value !== undefined) merged[key] = value;
    }
    // The name of a program of "Open with" is refused without its command.
    return 'label' in merged && !('command' in merged) ? ours : merged;
  }
  return ours;
}

/** Strip undefined / empty-string / null leaves so the JSON file stays clean. */
export function pruneEmpty(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(pruneEmpty).filter((v) => v !== undefined);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const pruned = pruneEmpty(v);
      if (pruned === undefined || pruned === '' || pruned === null) continue;
      if (typeof pruned === 'object' && !Array.isArray(pruned)) {
        if (Object.keys(pruned as Record<string, unknown>).length === 0) continue;
      }
      out[k] = pruned;
    }
    return out;
  }
  return value;
}

/**
 * Build the JSON payload that the Settings modal hands to `writeNote` (or
 * `writeGlobalSettings`). Strips empty leaves with `pruneEmpty` for everything
 * except the `repositories` array and the `terminal.{projectActions,
 * newProjectActions}` arrays — those have dedicated compactors that preserve
 * blank-row placeholders (`{ name: '' }` / `{ label: '', template: '' }`).
 * Routing them through `pruneEmpty` would
 * strip the required string fields, leaving `{}` rows that the schema
 * rejects with `expected string, received undefined`.
 */
export function buildSavePayload(config: RawConfig): RawConfig {
  const { repositories, agents, terminal, long_lived_branches, ...rest } = config;
  const pruned = pruneEmpty(rest) as RawConfig;
  if (terminal !== undefined) {
    const compacted = compactTerminal(terminal as RawTerminal);
    if (compacted !== undefined) pruned.terminal = compacted;
  }
  if (repositories !== undefined) {
    pruned.repositories = compactRepos(repositories);
  }
  if (agents !== undefined) {
    pruned.agents = compactAgents(agents);
  }
  if (long_lived_branches !== undefined) {
    const filtered = long_lived_branches.filter((p) => p.trim().length > 0);
    if (filtered.length > 0) pruned.long_lived_branches = filtered;
  }
  return pruned;
}

/**
 * Normalise agent rows for disk: keep `id` / `label` / `command` verbatim
 * (all schema-valid as empty strings) so a freshly-added blank row survives
 * the save round-trip and stays visible for the user to fill in. Routing them
 * through `pruneEmpty` would strip the empty-string fields and leave `{}` rows
 * the schema can't round-trip cleanly.
 *
 * The boolean flags (`favorite`, `promptFlags`) are carried through only when
 * explicitly `true`, mirroring how the checkboxes write them (`true | undefined`).
 * Omitting this is what dropped a user's Favourite / Seed-prompt toggles on every
 * Save — they round-trip now.
 */
export function compactAgents(agents: Agent[]): Agent[] {
  return agents.map((a) => {
    const compacted: Agent = {
      id: a.id ?? '',
      label: a.label ?? '',
      command: a.command ?? '',
    };
    if (a.favorite === true) compacted.favorite = true;
    if (a.promptFlags === true) compacted.promptFlags = true;
    return compacted;
  });
}

type RawTerminal = {
  projectActions?: ActionTemplate[];
  newProjectActions?: ActionTemplate[];
  [k: string]: unknown;
};

/**
 * Pull the dynamic-row arrays out of `terminal` before pruning so blank-row
 * placeholders survive (`pruneEmpty` would strip their empty-string required
 * fields, leaving `{}` rows the schema rejects). Each surviving array is
 * normalised through its compactor: `{ submit: undefined }` and `{ title: '' }`
 * get dropped, while `{ label: '', command/template: '' }` rows are kept so
 * the user can fill them in after a reload.
 */
function compactTerminal(terminal: RawTerminal): RawTerminal | undefined {
  const { projectActions, newProjectActions, ...rest } = terminal;
  const cleaned = (pruneEmpty(rest) as RawTerminal) ?? {};
  if (projectActions !== undefined && projectActions.length > 0) {
    cleaned.projectActions = compactActionTemplates(projectActions);
  }
  if (newProjectActions !== undefined && newProjectActions.length > 0) {
    cleaned.newProjectActions = compactActionTemplates(newProjectActions);
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/**
 * Normalise `actionTemplateSchema`-shaped rows for disk: keep `label` +
 * `template` verbatim, attach `submit: true` / `link: true` only when
 * explicitly set, and attach `agent` only when set to a non-empty string.
 */
function compactActionTemplates(arr: ActionTemplate[]): ActionTemplate[] {
  return arr.map((a) => {
    const out: ActionTemplate = {
      label: a.label ?? '',
      template: a.template ?? '',
    };
    if (a.submit === true) out.submit = true;
    if (typeof a.agent === 'string' && a.agent.length > 0) out.agent = a.agent;
    if (a.link === true) out.link = true;
    return out;
  });
}

/**
 * Filter project-card / new-project action rows down to the ones that can
 * actually be rendered as menu items: both `label` and `template` non-empty.
 * Blank-row placeholders ("+ Add action" with nothing typed yet) and
 * half-typed rows live on disk so the Settings modal can present them, but
 * the runtime dropdowns skip them.
 */
export function usableActionTemplates(arr: ActionTemplate[]): ActionTemplate[] {
  return arr.filter((a) => a.label.trim().length > 0 && a.template.trim().length > 0);
}

export type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Tells what is wrong with the text of a field, for the user. */
export type FindProblem = (field: TextField) => string | undefined;

/** Binds a text field of Settings. In a list, `id` is made of the key of the row. A text
 *  in which `findProblem` finds one stays in the field, unsaved, until it is corrected. */
export interface BindTextFn {
  (
    id: string,
    persisted: () => string | undefined,
    save: (value: string) => Promise<void>,
    findProblem?: FindProblem,
  ): {
    value: string;
    onInput: (e: InputEvent & { currentTarget: TextField }) => void;
    onChange: () => void;
    onBlur: () => void;
  };
  /** What is wrong with the text typed in a field. */
  problemOf: (id: string) => string | undefined;
  /** Whether a field holds a text that is not staged, or may still get its next key. */
  isTyped: (id: string) => boolean;
}

const SMALLEST_BARE_SIZE = 1024 ** 2;

/** As systemd reads them: parts from the largest unit to the smallest (`4G 512M`), a
 *  percentage, or no limit. */
const MEMORY_SIZE = new RegExp(
  `^(infinity|\\d+(\\.\\d+)?%|${[...'EPTGMK'].map((unit) => `(\\d+(\\.\\d+)?\\s*${unit}\\s*)?`).join('')})$`,
);

/** What is wrong with a memory limit, which systemd refuses with every new tab. A small
 *  number without a unit is a size whose unit is not typed yet: `8` is eight bytes.
 *
 * @param canBeZero As it can for swap only. */
export function memorySizeProblem(text: string, canBeZero = false): string | undefined {
  const size = text.trim();
  const isBare = /^\d+$/.test(size);
  const isSize = isBare
    ? Number(size) === 0 || Number(size) >= SMALLEST_BARE_SIZE
    : MEMORY_SIZE.test(size);
  if (!isSize) return 'Type a size with its unit in capitals, such as 8G or 512M.';
  if (size.endsWith('%') && parseFloat(size) > 100) return 'Type a percentage up to 100%.';
  const isZero = size.includes('0') && !/[1-9]/.test(size);
  return isZero && !canBeZero ? 'Type a size above zero.' : undefined;
}

export function moveItem<T>(arr: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= arr.length) return arr;
  const next = arr.slice();
  const [removed] = next.splice(index, 1);
  next.splice(target, 0, removed);
  return next;
}
