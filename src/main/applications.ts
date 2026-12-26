/**
 * The application registry — the single source of truth for app identity.
 *
 * Every app has one canonical `#handle`. Live apps are the `repositories[]`
 * entries in `condash.json`; defunct apps that closed projects still reference
 * live in `retired_apps`. Both may carry `aliases` — legacy spellings that
 * resolve to the handle so the cleanup rewriter and `validate` can map them.
 *
 * This module backs the `condash applications` CLI: `list`, `add`, `set`,
 * `rename`, `sync-docs` (regenerate the AGENTS.md Apps table), and `validate`
 * (every project README `apps:` value resolves to a known handle or an
 * existing path). The CLI is a thin wrapper; the logic and its tests live here.
 */

import { promises as fs } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { appHandle } from '../shared/app-color';
import { toPosix } from '../shared/path';
import { parseHeader } from '../shared/header';
import { atomicWrite } from './atomic-write';
import {
  findRepoSlotByHandle,
  walkRepos,
  type ConfigShape,
  type RawRepo,
  type RepoLookup,
  type RepoSlot,
} from './config-walk';
import { getEffectiveConceptionConfig, mutateConceptionConfig } from './effective-config';
import { findProjectReadmes } from './walk';
import { pathExists } from './fs-helpers';

/** One row of the registry — a live repo or a retired handle. */
export interface AppRecord {
  handle: string;
  label?: string;
  /** One line on what the app is for, from the registry. Empty when unset.
   *  @deprecated No effect on generated output since v4.139.0 (the Apps
   *  table's Purpose column was removed); still validated + stored for
   *  compatibility. */
  purpose?: string;
  /** Configured path (as written in condash.json) for live apps; undefined for retired. */
  path?: string;
  /** Resolved absolute cwd for live apps; undefined for retired. */
  cwd?: string;
  /** Directory name (basename) for live apps. */
  dirName?: string;
  /** Canonical handle of the parent repo when this app is a submodule. */
  parent?: string;
  aliases: string[];
  retired: boolean;
}

/** A `retired_apps` entry as parsed from the config. */
interface RawRetiredApp {
  handle: string;
  label?: string;
  aliases?: string[];
}

function retiredApps(config: ConfigShape & { retired_apps?: RawRetiredApp[] }): RawRetiredApp[] {
  return Array.isArray(config.retired_apps) ? config.retired_apps : [];
}

/**
 * Build the registry records from a config object — the walk every reader
 * (list/validate/fix/sync-docs) shares. Split from {@link listApplications}
 * so `sync-docs` can build the same records from the committed registry file
 * (condash-apps.json) instead of the effective config, without a second
 * derivation of the handle/alias/parent rules.
 */
export function listApplicationsFromConfig(
  config: ConfigShape & { retired_apps?: RawRetiredApp[] },
): AppRecord[] {
  const records: AppRecord[] = [];
  const live: RepoLookup[] = [];
  walkRepos(config, (entry) => {
    live.push(entry);
  });
  // The walk emits a parent before its submodules, so the name → handle map is
  // complete by the time a submodule's `parent` (the parent's dir name) needs
  // resolving to the parent's canonical handle.
  const handleByName = new Map<string, string>();
  for (const entry of live) {
    if (!entry.parent) handleByName.set(entry.name, entry.handle);
  }
  for (const entry of live) {
    records.push({
      handle: entry.handle,
      label: entry.label,
      purpose: entry.purpose,
      path: pathAsConfigured(config, entry),
      cwd: entry.cwd,
      dirName: entry.name,
      parent: entry.parent
        ? (handleByName.get(entry.parent) ?? appHandle(entry.parent))
        : undefined,
      aliases: entry.aliases ?? [],
      retired: false,
    });
  }
  for (const retired of retiredApps(config)) {
    records.push({
      handle: appHandle(retired.handle),
      label: retired.label,
      aliases: retired.aliases ?? [],
      retired: true,
    });
  }
  return records;
}

/**
 * List every registered application — live repos (submodules included, each
 * carrying its parent's handle) followed by retired handles, in declaration
 * order. A submodule handle is first-class: a project may depend on a single
 * submodule of a repo, so validate/list/sync-docs must all resolve it (#335).
 */
export async function listApplications(
  conceptionPath: string,
  settingsFile?: string,
): Promise<AppRecord[]> {
  return listApplicationsFromConfig(
    (await getEffectiveConceptionConfig(conceptionPath, settingsFile)) as ConfigShape & {
      retired_apps?: RawRetiredApp[];
    },
  );
}

/** The path string as written in condash.json (relative when inside the
 *  workspace), for display — never the resolved absolute cwd. */
function pathAsConfigured(config: ConfigShape, entry: RepoLookup): string {
  const workspace = config.workspace_path;
  if (workspace && entry.cwd.startsWith(`${workspace}/`)) {
    return entry.cwd.slice(workspace.length + 1);
  }
  return entry.cwd;
}

/**
 * Index every alias and handle → its canonical handle. Both live and retired
 * apps contribute. Used to resolve a legacy reference to its current handle.
 */
export function aliasIndex(records: AppRecord[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const record of records) {
    index.set(record.handle, record.handle);
    for (const alias of record.aliases) index.set(appHandle(alias), record.handle);
  }
  return index;
}

/** Resolution of one `apps:` reference against the registry. */
export interface RefResolution {
  ref: string;
  /** `handle` — a registered (live or retired) handle; `path` — an existing
   *  absolute path to an unregistered repo; `alias` — a legacy spelling that
   *  maps to `canonical`; `unknown` — neither resolves. */
  kind: 'handle' | 'path' | 'alias' | 'unknown';
  /** The canonical handle, when known. */
  canonical?: string;
  retired?: boolean;
}

/**
 * Resolve one project-README `apps:` value. `#handle` / bare names go through
 * the registry (exact handle, then alias); a `/abs` or `~` path is accepted
 * when it exists on disk; anything else is `unknown`.
 */
export async function resolveReference(
  ref: string,
  records: AppRecord[],
  index: Map<string, string>,
): Promise<RefResolution> {
  const trimmed = ref.trim();
  if (trimmed.startsWith('~')) {
    // Only the bare `~` and `~/...` forms expand to the user's home;
    // `~otheruser/...` would need a passwd lookup, so treat it as unknown
    // rather than mangling it into `<home>/theruser/...`.
    if (trimmed === '~') {
      return { ref, kind: (await pathExists(homedir())) ? 'path' : 'unknown' };
    }
    if (trimmed.startsWith('~/')) {
      const abs = resolve(homedir(), trimmed.slice(2));
      return { ref, kind: (await pathExists(abs)) ? 'path' : 'unknown' };
    }
    return { ref, kind: 'unknown' };
  }
  if (isAbsolute(trimmed)) {
    return { ref, kind: (await pathExists(trimmed)) ? 'path' : 'unknown' };
  }
  const handle = appHandle(trimmed);
  const byHandle = records.find((r) => r.handle === handle);
  if (byHandle) return { ref, kind: 'handle', canonical: handle, retired: byHandle.retired };
  const canonical = index.get(handle);
  if (canonical) {
    const target = records.find((r) => r.handle === canonical);
    return { ref, kind: 'alias', canonical, retired: target?.retired };
  }
  return { ref, kind: 'unknown' };
}

/** One validation finding against a project README's `apps:` list. */
export interface AppValidationIssue {
  readme: string;
  ref: string;
  /** `unknown-handle` — no handle/alias/path matches; `alias` — resolves via a
   *  legacy spelling and should be rewritten to `#canonical`. */
  problem: 'unknown-handle' | 'alias';
  suggestion?: string;
}

/**
 * Validate every project README `apps:` value across the tree. An empty issue
 * list means every reference resolves to a live/retired handle or an existing
 * absolute path. Alias hits are reported (with a suggested `#handle`) so the
 * cleanup can rewrite them, but they are not hard errors on their own.
 */
export async function validateApplications(
  conceptionPath: string,
  settingsFile?: string,
): Promise<AppValidationIssue[]> {
  const records = await listApplications(conceptionPath, settingsFile);
  const index = aliasIndex(records);
  const readmes = await findProjectReadmes(conceptionPath);
  const issues: AppValidationIssue[] = [];
  for (const readme of readmes) {
    let raw: string;
    try {
      raw = await fs.readFile(readme, 'utf8');
    } catch {
      continue;
    }
    const header = parseHeader(raw);
    for (const app of header.apps) {
      const resolution = await resolveReference(app, records, index);
      if (resolution.kind === 'unknown') {
        issues.push({ readme, ref: app, problem: 'unknown-handle' });
      } else if (resolution.kind === 'alias') {
        issues.push({
          readme,
          ref: app,
          problem: 'alias',
          suggestion: `#${resolution.canonical}`,
        });
      }
    }
  }
  return issues;
}

/** Outcome of a {@link fixAppsReferences} run. */
export interface FixResult {
  readmesRewritten: string[];
  /** References left untouched because they resolve to nothing (no handle,
   *  alias, or existing path) — the caller must resolve these by hand. */
  unresolved: AppValidationIssue[];
}

/**
 * Canonicalise every project README `apps:` value to its `#handle`. A bare
 * handle (`condash`) and a legacy alias (`ClaudeConfig`) both become
 * `#canonical`; absolute paths are left verbatim; references that resolve to
 * nothing are left in place and reported under `unresolved` for a human. Live
 * and retired handles both count as resolved.
 */
export async function fixAppsReferences(
  conceptionPath: string,
  settingsFile?: string,
): Promise<FixResult> {
  const records = await listApplications(conceptionPath, settingsFile);
  const index = aliasIndex(records);
  const readmes = await findProjectReadmes(conceptionPath);
  const rewritten: string[] = [];
  const unresolved: AppValidationIssue[] = [];
  for (const readme of readmes) {
    let raw: string;
    try {
      raw = await fs.readFile(readme, 'utf8');
    } catch {
      continue;
    }
    // resolveReference touches the filesystem (path existence), so resolve
    // every app first, then drive the synchronous line rewriter off the map.
    const header = parseHeader(raw);
    const canonical = new Map<string, string>();
    for (const app of header.apps) {
      const resolution = await resolveReference(app, records, index);
      if (resolution.kind === 'handle' || resolution.kind === 'alias') {
        canonical.set(app.trim(), `#${resolution.canonical}`);
      } else if (resolution.kind === 'unknown') {
        unresolved.push({ readme, ref: app, problem: 'unknown-handle' });
      }
    }
    if (canonical.size === 0) continue;
    const next = rewriteAppsRefs(raw, (ref) => canonical.get(ref.trim()) ?? ref);
    if (next !== raw) {
      await atomicWrite(readme, next);
      rewritten.push(readme);
    }
  }
  return { readmesRewritten: rewritten, unresolved };
}

const APPS_TABLE_START = '<!-- condash:apps:start -->';
const APPS_TABLE_END = '<!-- condash:apps:end -->';

/** Instruction-file candidates per app checkout, in fallback order. The first
 *  that exists wins; AGENTS.md is canonical, the CLAUDE.md forms are legacy. */
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'];

/**
 * Absolute path to an app's instruction file, resolving the
 * `AGENTS.md` → `CLAUDE.md` → `.claude/CLAUDE.md` fallback against its checkout.
 * Returns `''` when the checkout is unknown (retired) or carries none of them.
 */
async function instructionsFile(cwd: string | undefined): Promise<string> {
  if (!cwd) return '';
  for (const candidate of INSTRUCTION_FILES) {
    const abs = resolve(cwd, candidate);
    if (await pathExists(abs)) return abs;
  }
  return '';
}

/**
 * Render the Apps table markdown from the live registry. Columns: the
 * `#handle`, the repo path (as configured), the path to the app's instruction
 * file (`AGENTS.md`, else the legacy `CLAUDE.md` forms — so an agent can open
 * it directly), and the conventional knowledge file
 * `knowledge/internal/<handle>.md`. Submodules render right after their parent
 * with a `↳`-prefixed App cell. Retired apps are omitted — the table
 * documents live apps only.
 *
 * `workspaceRoot` is the frame the AGENTS.md cell renders in: relative to it
 * when the instruction file sits inside the workspace (the common case — the
 * same frame the Repo column already uses, so the cell reads as "this file,
 * inside the repo this row names"), verbatim when it does not (an
 * absolute-path repo outside the workspace has no relative form worth
 * inventing). Committed output therefore never embeds a machine's home or
 * workspace path (#575).
 */
export async function renderAppsTable(
  records: AppRecord[],
  workspaceRoot?: string,
): Promise<string> {
  const live = records.filter((r) => !r.retired);
  const lines = [
    '| App | Repo | AGENTS.md | Knowledge |',
    '|-----|------|-----------|-----------|',
  ];
  for (const record of live) {
    const repo = record.path ?? '';
    const agents = asTablePath(await instructionsFile(record.cwd), workspaceRoot);
    const agentsCell = agents ? `\`${agents}\`` : '';
    const appCell = `${record.parent ? '↳ ' : ''}\`#${record.handle}\``;
    lines.push(
      `| ${appCell} | \`${repo}\` | ${agentsCell} | \`knowledge/internal/${record.handle}.md\` |`,
    );
  }
  return lines.join('\n');
}

/**
 * The instruction-file path as the table renders it: workspace-relative when
 * inside the workspace root, verbatim otherwise (an out-of-workspace repo is
 * configured with an absolute path; that is the path it gets). Forward-slash
 * form — the table is a shared, committed document, not a per-host shell
 * string.
 *
 * Exported because the Windows case cannot be exercised from a POSIX
 * checkout: there, `resolve()` produces backslash paths, so the prefix check
 * must compare both sides in posix form — a native-separator check never
 * matches and the cell silently renders absolute, defeating the
 * reproducibility axis (#575) on that platform. Pure string work; the unit
 * test pins it with Windows-shaped input directly.
 */
export function asTablePath(abs: string, workspaceRoot: string | undefined): string {
  if (!abs) return '';
  const posixAbs = toPosix(abs);
  if (workspaceRoot) {
    const posixRoot = toPosix(workspaceRoot);
    if (posixAbs.startsWith(`${posixRoot}/`)) return posixAbs.slice(posixRoot.length + 1);
  }
  return posixAbs;
}

/** Outcome of a {@link syncAppsDocs} run. */
export interface SyncDocsResult {
  changed: boolean;
  /** Set when AGENTS.md lacks the `condash:apps` sentinels. */
  missingSentinels?: boolean;
  file: string;
}

/** The committed registry file, at the conception root. When it exists,
 *  `sync-docs` reads the generated table's registry from here instead of the
 *  gitignored `.condash/settings.json`, so the committed table is a function
 *  of the repository alone (#575). Named after its producer and content —
 *  `condash.json` is legacy config and must not be shadowed. */
const COMMITTED_REGISTRY_FILE = 'condash-apps.json';

/** The committed registry file's parsed body. */
interface CommittedRegistry {
  repositories?: RawRepo[];
  retired_apps?: RawRetiredApp[];
}

/**
 * Read `<conception>/condash-apps.json`, the optional committed registry.
 * Returns `null` when absent — today's settings-driven behaviour. A present
 * but invalid file throws: the file's whole point is that the table is
 * reproducible, so a half-broken one must surface as an error, never fall
 * back silently to a machine-local table.
 */
async function readCommittedAppsRegistry(
  conceptionPath: string,
): Promise<CommittedRegistry | null> {
  let raw: string;
  try {
    raw = await fs.readFile(resolve(conceptionPath, COMMITTED_REGISTRY_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  // Same schema discipline as the settings registry — the shared zod schemas
  // are lazy-imported so a settings-only sync-docs never constructs them.
  const { parseCommittedAppsRegistry } = await import('./config-schema');
  return parseCommittedAppsRegistry(raw);
}

/** Outcome of an {@link exportAppsRegistry} run. */
export interface ExportAppsRegistryResult {
  file: string;
  /** Live entries written (`repositories[]`, section markers excluded). */
  live: number;
  /** Retired handles written. */
  retired: number;
}

/**
 * Write the committed registry file (`condash-apps.json`, at the conception
 * root) from the current settings registry — the one-command adoption of the
 * committed-source mode. Only the two registry keys are exported: per-machine
 * keys (`workspace_path`, `worktrees_path`, …) never enter a committed file. The
 * serialised body is validated with the same schema `sync-docs` reads the
 * file with before it lands, so an export can never produce a file the next
 * sync-docs refuses.
 */
export async function exportAppsRegistry(
  conceptionPath: string,
): Promise<ExportAppsRegistryResult> {
  const config = (await getEffectiveConceptionConfig(conceptionPath)) as ConfigShape & {
    retired_apps?: RawRetiredApp[];
  };
  const body = {
    repositories: config.repositories ?? [],
    retired_apps: config.retired_apps ?? [],
  };
  const json = `${JSON.stringify(body, null, 2)}\n`;
  const { parseCommittedAppsRegistry } = await import('./config-schema');
  parseCommittedAppsRegistry(json);
  const file = resolve(conceptionPath, COMMITTED_REGISTRY_FILE);
  await atomicWrite(file, json);
  return {
    file,
    // Table rows, not top-level entries: submodules each render one.
    live: listApplicationsFromConfig(body).filter((record) => !record.retired).length,
    retired: body.retired_apps.length,
  };
}

/**
 * When the committed registry file exists, re-export it from the settings
 * registry in the same operation as an add / set / rename (#575 follow-up):
 * the file is the active table source, so a mutation must never leave it
 * drifted from the settings it was just written to. Same validation as
 * `--export` — the serialised body is checked before the atomic write. When
 * the file does NOT exist, nothing is created implicitly (adoption stays an
 * explicit `sync-docs --export`), and the AGENTS.md table is never touched
 * here — that remains `sync-docs`' job.
 */
async function refreshCommittedRegistry(conceptionPath: string): Promise<void> {
  if (!(await pathExists(resolve(conceptionPath, COMMITTED_REGISTRY_FILE)))) return;
  await exportAppsRegistry(conceptionPath);
}

/**
 * Regenerate the Apps table inside `AGENTS.md` between the
 * `condash:apps:start` / `:end` sentinels. AGENTS.md is the single source —
 * CLAUDE.md is compiled from it downstream and is never written here. Returns
 * `missingSentinels` when the markers are absent (the bootstrap must add them
 * once).
 *
 * Registry source: `<conception>/condash-apps.json` when it exists (the
 * committed, machine-independent table — settings' `repositories` /
 * `retired_apps` are ignored for the table), else the effective config as
 * before. `workspace_path` stays the one per-machine input in both modes: it
 * is the coordinate system relative repo paths resolve against, and the
 * workspace-relative rendering cancels it out of the committed output.
 */
export async function syncAppsDocs(conceptionPath: string): Promise<SyncDocsResult> {
  const file = resolve(conceptionPath, 'AGENTS.md');
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    return { changed: false, missingSentinels: true, file };
  }
  const startIdx = raw.indexOf(APPS_TABLE_START);
  const endIdx = raw.indexOf(APPS_TABLE_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return { changed: false, missingSentinels: true, file };
  }
  const settings = (await getEffectiveConceptionConfig(conceptionPath)) as ConfigShape & {
    retired_apps?: RawRetiredApp[];
  };
  const committed = await readCommittedAppsRegistry(conceptionPath);
  let records: AppRecord[];
  let workspaceRoot: string | undefined;
  if (committed) {
    workspaceRoot = settings.workspace_path ?? conceptionPath;
    records = listApplicationsFromConfig({
      workspace_path: workspaceRoot,
      repositories: committed.repositories,
      retired_apps: committed.retired_apps,
    });
  } else {
    records = listApplicationsFromConfig(settings);
    workspaceRoot = settings.workspace_path;
  }
  const table = await renderAppsTable(records, workspaceRoot);
  const before = raw.slice(0, startIdx + APPS_TABLE_START.length);
  const after = raw.slice(endIdx);
  const next = `${before}\n\n${table}\n\n${after}`;
  if (next === raw) return { changed: false, file };
  await atomicWrite(file, next);
  return { changed: true, file };
}

// --- config mutation (add / set / rename) -----------------------------------

interface MutableConfig extends Record<string, unknown> {
  repositories?: unknown[];
  retired_apps?: RawRetiredApp[];
}

/**
 * Read the raw conception config, apply `mutate`, and write it back to the
 * canonical path — through the shared, **write-queued** `mutateConceptionConfig`
 * so a concurrent registry edit (or a concurrent GUI settings save on the same
 * file) can't lose an update to a read-modify-write race. The queued writer
 * already seeds from a legacy `condash.json` / `configuration.json` when the
 * canonical file is empty, so no keys are dropped.
 */
async function mutateConfig(
  conceptionPath: string,
  mutate: (config: MutableConfig) => void,
): Promise<void> {
  await mutateConceptionConfig(conceptionPath, (config) => {
    mutate(config as MutableConfig);
  });
}

/** Register a new live application. Fails if the handle already resolves. */
export async function addApplication(
  conceptionPath: string,
  input: { handle: string; path: string; label?: string; purpose?: string },
): Promise<void> {
  const handle = appHandle(input.handle);
  const records = await listApplications(conceptionPath);
  if (aliasIndex(records).has(handle)) {
    throw new Error(`handle #${handle} already exists`);
  }
  await mutateConfig(conceptionPath, (config) => {
    const repos = (config.repositories ??= []);
    const entry: Record<string, unknown> = { handle, path: input.path };
    if (input.label) entry.label = input.label;
    // Deprecated config surface (no consumer since v4.139.0 — the table's
    // Purpose column was removed); still written while the field validates.
    if (input.purpose) entry.purpose = input.purpose;
    repos.push(entry);
  });
  await refreshCommittedRegistry(conceptionPath);
}

/** Update a live application's label, purpose or path, keyed by handle. */
export async function setApplication(
  conceptionPath: string,
  handle: string,
  patch: { label?: string; path?: string; purpose?: string },
): Promise<void> {
  if (patch.path === '') {
    throw new Error('application path must be non-empty; a registered app needs a locator');
  }
  const target = appHandle(handle);
  await mutateConfig(conceptionPath, (config) => {
    const slot = findRepoSlotByHandle(config as ConfigShape, target);
    if (!slot) throw new Error(`no live app #${target}`);
    const obj = asMutableEntry(slot);
    if (patch.label !== undefined) obj.label = patch.label || undefined;
    if (patch.path !== undefined) obj.path = patch.path;
    // An empty --purpose clears the cell rather than writing a blank string.
    if (patch.purpose !== undefined) obj.purpose = patch.purpose || undefined;
  });
  await refreshCommittedRegistry(conceptionPath);
}

/**
 * The slot's entry as a mutable object, widening the bare-string form
 * (`"condash"`) to `{ name: "condash" }` in place first.
 *
 * A string entry carries no field to patch, so `set` used to reject it with
 * the same "no live app" error a genuinely absent handle gets — the #532
 * contract break again, reached through entry shape rather than nesting depth.
 * The widening preserves identity: the handle still derives from the same
 * directory name, so nothing that resolved before resolves differently.
 *
 * `renameApplication` widens a string too, but to a *different* shape — it
 * pins an explicit `handle` and records the old spelling as an alias, neither
 * of which belongs on a plain field patch. The two are deliberately not one
 * helper.
 */
function asMutableEntry(slot: RepoSlot): Record<string, unknown> {
  const current = slot.container[slot.index];
  if (typeof current === 'string') {
    const widened: Record<string, unknown> = { name: current };
    slot.container[slot.index] = widened;
    return widened;
  }
  return current as Record<string, unknown>;
}

/** Outcome of a {@link renameApplication} run. */
export interface RenameResult {
  oldHandle: string;
  newHandle: string;
  readmesRewritten: string[];
}

/**
 * Rename an app's handle. Cascades: updates the registry entry, records the
 * old handle as an alias, and rewrites every project README `apps:` reference
 * that resolved to the old handle. Returns the list of rewritten READMEs.
 */
export async function renameApplication(
  conceptionPath: string,
  from: string,
  to: string,
): Promise<RenameResult> {
  const oldHandle = appHandle(from);
  const newHandle = appHandle(to);
  if (!oldHandle || !newHandle) throw new Error('both handles must be non-empty');
  if (oldHandle === newHandle) throw new Error('old and new handle are identical');

  // Mirror addApplication's collision check: the new handle must not already
  // resolve to a handle or alias of ANOTHER app (live or retired). Renaming
  // an app back onto one of its own aliases is allowed — the alias entry is
  // dropped below so the app doesn't alias itself.
  const owner = aliasIndex(await listApplications(conceptionPath)).get(newHandle);
  if (owner !== undefined && owner !== oldHandle) {
    throw new Error(`handle #${newHandle} already exists (resolves to #${owner})`);
  }

  await mutateConfig(conceptionPath, (config) => {
    const slot = findRepoSlotByHandle(config as ConfigShape, oldHandle);
    if (!slot) throw new Error(`no live app #${oldHandle}`);
    const entry = slot.container[slot.index];
    if (typeof entry === 'string') {
      slot.container[slot.index] = { handle: newHandle, name: entry, aliases: [entry] };
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      const aliases = new Set<string>(Array.isArray(obj.aliases) ? (obj.aliases as string[]) : []);
      aliases.add(oldHandle);
      aliases.delete(newHandle);
      obj.handle = newHandle;
      obj.aliases = Array.from(aliases);
    } else {
      // Not reachable from any JSON-representable config — the walk that
      // produced this slot would have thrown on such an entry first. Kept as
      // a guard rather than a silent fall-through, because falling through
      // would leave the registry untouched while the README cascade below
      // still rewrote every reference to a handle no entry carries.
      throw new Error(`registry entry for #${oldHandle} has an unusable shape`);
    }
  });

  const readmes = await findProjectReadmes(conceptionPath);
  const rewritten: string[] = [];
  for (const readme of readmes) {
    let raw: string;
    try {
      raw = await fs.readFile(readme, 'utf8');
    } catch {
      continue;
    }
    const next = rewriteAppsRefs(raw, (ref) =>
      appHandle(ref) === oldHandle && !ref.includes('/') ? `#${newHandle}` : ref,
    );
    if (next !== raw) {
      await atomicWrite(readme, next);
      rewritten.push(readme);
    }
  }
  await refreshCommittedRegistry(conceptionPath);
  return { oldHandle, newHandle, readmesRewritten: rewritten };
}

/**
 * Rewrite each `- <value>` line inside the YAML front-matter's `apps:` block
 * through `mapper`, preserving the rest of the README byte-for-byte. Handles
 * both quoted and bare list items.
 *
 * The rewrite is bounded to the leading `---` … `---` front-matter region —
 * mirroring what the header parser reads — so an `apps:` line in the README
 * body (e.g. inside a fenced code example) can never re-enter apps-mode and
 * get rewritten. As an extra defence, a blank line also terminates the
 * `apps:` block.
 */
export function rewriteAppsRefs(raw: string, mapper: (ref: string) => string): string {
  const lines = raw.split('\n');
  // Locate the front-matter bounds. Line 0 must open the block (tolerating a
  // BOM and a trailing \r); without a closed front-matter there is nothing
  // the header parser would read, so there is nothing to rewrite.
  if (lines.length === 0 || lines[0].replace(/^\uFEFF/, '').trim() !== '---') return raw;
  let fmEnd = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      fmEnd = i;
      break;
    }
  }
  if (fmEnd === -1) return raw;

  let inApps = false;
  for (let i = 1; i < fmEnd; i++) {
    const line = lines[i];
    if (/^apps:\s*$/.test(line)) {
      inApps = true;
      continue;
    }
    if (inApps) {
      if (line.trim() === '') {
        inApps = false;
        continue;
      }
      const item = line.match(/^(\s*-\s*)(.*)$/);
      if (item) {
        const rawValue = item[2].trim();
        const unquoted = rawValue.replace(/^["']|["']$/g, '');
        const mapped = mapper(unquoted);
        if (mapped !== unquoted) {
          // A leading `#` is a YAML comment and `@`/`~` are reserved
          // indicators — any of these must be quoted or the value is dropped.
          const needsQuote = /[#@~/]/.test(mapped) || mapped.includes(' ');
          lines[i] = `${item[1]}${needsQuote ? `"${mapped}"` : mapped}`;
        }
        continue;
      }
      // A non-list line ends the apps block.
      if (/^\S/.test(line)) inApps = false;
    }
  }
  return lines.join('\n');
}
