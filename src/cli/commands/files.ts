/**
 * Top-level shipped-file install for `condash skills install`.
 *
 * Two kinds of conception-root files are handled here:
 *
 *   - **Shipped files** (`SHIPPED_FILES`) — either whole files (`wholeFile`,
 *     which the one current entry uses) or the body of one heading-delimited
 *     region, whose surrounding text is user-owned and never touched. Both use
 *     the hash-based safe-update model of the agent-skill source files. For a
 *     region (`installWholeShippedFile` documents the whole-file variant):
 *
 *       - region matches manifest → unchanged → safe to push the new shipped region.
 *       - region differs from manifest → user edited → refuse without --force.
 *       - region present but file not in manifest → orphan → treat as edited.
 *       - heading absent or ambiguous → no region to write through; refuse without
 *         --force. With --force, write the entire shipped file.
 *       - file absent entirely → fresh install path → write the shipped file.
 *       - shipped bundle no longer ships the file → source-missing. Skipped
 *         in install with a warning; `--prune` clears the manifest entry.
 *
 *   - **The `AGENTS.md` marker region** (`installAgentsMd`) — condash owns
 *     everything from line 1 through the `<!-- end condash agents -->` marker
 *     (inclusive) and regenerates it on every install; everything after the
 *     marker is the conception's own content, preserved verbatim. Not
 *     manifest-tracked — the marker is the boundary, so there is no hash to
 *     reconcile. The head itself names the last release that wrote it, since
 *     git may share this file and not the manifest.
 *
 * Manifest entries written by older condash versions used the `templates`
 * namespace; the v2 → v3 manifest migration renames it to `files`. Region
 * keys recorded as `"condash:general"` (the HTML-comment-marker namespace
 * used before v2.29.0) are translated to `"General"` on the next install.
 */

import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { CliError, ExitCodes } from '../output';
import { highestVersion, isReleaseVersion } from '../../shared/shipped-version';
import {
  cheapDiff,
  sha256,
  writeFileMkdir,
  type Manifest,
  type ManifestRegionEntry,
} from './install-shared';
import { DEFAULT_MARK, extractRegion, replaceRegion, type HeadingOpts } from './regions';

export interface ShippedFile {
  /** Path relative to dest root, e.g. "AGENTS.md". */
  path: string;
  /**
   * Path of the source under `conception-template/`, if it differs from
   * `path`. Set when the on-disk destination name would otherwise be filtered
   * out of the packaged asar — electron-builder's default file filter drops
   * top-level `.gitignore` / `.gitattributes` before they ever reach the
   * archive. Defaults to `path` when omitted.
   */
  sourcePath?: string;
  /** Heading text for the shipped region, e.g. "General" — matches `## General`. */
  region: string;
  /**
   * Heading prefix without trailing whitespace. Default '##' (markdown H2).
   * For gitignore-style files use '#'.
   */
  mark?: string;
  /**
   * Fixed sibling section names that end this region's body. When set, the
   * "next heading" regex matches *only* these names — required for gitignore-
   * style files where every comment line shares the mark with section
   * headings.
   */
  siblings?: string[];
  /**
   * Ship the whole file rather than one heading-delimited region. For files
   * that have no headings to merge through — a shell hook, a JSON fragment.
   * `region` is then a label for the report only, and the tracked hash covers
   * the entire file, so the refuse-on-edit contract still holds: a customised
   * copy is refused, never merged into.
   */
  wholeFile?: boolean;
  /** chmod to apply after writing, e.g. 0o755 for an executable hook. */
  mode?: number;
}

/**
 * Files condash ships besides the agent-skill sources and the `AGENTS.md`
 * marker region. Adding one takes an entry here plus its source in
 * `conception-template/`. No current entry uses the region-merge lane. A
 * manifest `files` entry absent from this list (e.g. a `.gitignore` shipped by
 * condash ≤ 4.0.1) is reported source-missing and cleared by `--prune`.
 *
 * A file whose on-disk destination name would be filtered out of the packaged
 * asar (electron-builder drops bare dotfiles like `.gitignore`) ships under an
 * alias via `sourcePath`.
 */
export const SHIPPED_FILES: ShippedFile[] = [
  {
    // The knowledge-retrieve reminder hook. Scaffolded by `condash init` and,
    // before this entry existed, never refreshed again — the one thing condash
    // put in a conception with no update path, so a four-month-old copy kept
    // its original trigger table while the shipped one learned that a bare
    // `*auth*` glob also matches `author`. Whole-file: a shell script has no
    // heading to merge a region through, and refuse-on-edit protects a
    // customised trigger table.
    path: '.claude/hooks/knowledge-retrieve-reminder.sh',
    region: 'knowledge-retrieve reminder hook',
    wholeFile: true,
    mode: 0o755,
  },
];

function optsFor(t: ShippedFile): HeadingOpts {
  return { mark: t.mark ?? DEFAULT_MARK, siblings: t.siblings };
}

/** Absolute path of the shipped source for a file (honours `sourcePath`). */
function sourceFor(file: ShippedFile): string {
  return join(locateShippedFilesRoot(), file.sourcePath ?? file.path);
}

function locateShippedFilesRoot(): string {
  // Same resolution as skills: override hatch primarily for tests, then walk
  // up from the bundled CLI to find conception-template/.
  const override = process.env.CONDASH_TEMPLATE_ROOT;
  if (override) return override;
  return join(__dirname, '..', 'conception-template');
}

/**
 * Older condash versions stored the HTML-comment-marker namespace
 * (`condash:general`) as the region key. Headings replaced markers; this
 * maps the legacy value to the new heading text so an existing install
 * reconciles without a forced overwrite.
 */
function migrateLegacyRegion(region: string): string {
  if (region === 'condash:general') return 'General';
  return region;
}

export type FileInstallState =
  | 'copied'
  | 'updated'
  | 'unchanged'
  | 'forced'
  | 'refused'
  /**
   * The file is already there and condash has never tracked it — the state
   * every conception is in the first time a file joins `SHIPPED_FILES`. Left
   * untouched and reported, but **not** an install failure: a routine upgrade
   * must not start exiting non-zero on a file the user has had all along.
   * `--diff` shows what the shipped copy would change; `--force` adopts it.
   */
  | 'untracked'
  | 'source-missing';

export interface FileInstallOutcome {
  path: string;
  region: string;
  state: FileInstallState;
  reason?: string;
  diff?: string;
}

export interface FileInstallParams {
  dest: string;
  shippedVersion: string;
  force: boolean;
  showDiff: boolean;
  dryRun: boolean;
  manifest: Manifest;
}

/**
 * Install one shipped file. Mutates `params.manifest.files` in place; the
 * caller is responsible for writing the manifest after all entries process.
 *
 * Source-missing: when the shipped file is gone from the bundle, returns
 * the `source-missing` outcome and leaves the manifest entry intact. The
 * caller's `--prune` pass clears stale entries.
 */
export async function installShippedFile(
  file: ShippedFile,
  params: FileInstallParams,
): Promise<FileInstallOutcome> {
  const { dest, shippedVersion, force, showDiff, dryRun, manifest } = params;
  if (!manifest.files) manifest.files = {};
  const files = manifest.files;
  const opts = optsFor(file);
  const sourceFullPath = sourceFor(file);

  let sourceContent: string;
  try {
    sourceContent = await fs.readFile(sourceFullPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { path: file.path, region: file.region, state: 'source-missing' };
    }
    throw err;
  }

  if (file.wholeFile) {
    return installWholeShippedFile(file, params, sourceContent);
  }

  const sourceRegion = extractRegion(sourceContent, file.region, opts);
  if (sourceRegion === null) {
    throw new CliError(
      ExitCodes.RUNTIME,
      `Shipped file ${file.path} is missing markers for region ${file.region}`,
    );
  }
  const sourceRegionHash = sha256(sourceRegion);
  const targetPath = join(dest, file.path);

  let onDisk: string | null = null;
  try {
    onDisk = await fs.readFile(targetPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  // File missing entirely → fresh install: write the whole shipped file
  // (heading + placeholder Specifics section).
  if (onDisk === null) {
    if (!dryRun) await writeFileMkdir(targetPath, Buffer.from(sourceContent, 'utf8'));
    files[file.path] = {
      region: file.region,
      sha256: sourceRegionHash,
      shippedVersion,
    };
    return { path: file.path, region: file.region, state: 'copied' };
  }

  const onDiskRegion = extractRegion(onDisk, file.region, opts);

  // Markers absent: there's no region to update through. Without --force,
  // refuse so the user knows the file isn't being touched. With --force,
  // overwrite the whole file (same content as fresh install).
  if (onDiskRegion === null) {
    const diff = showDiff ? cheapDiff(onDisk, sourceContent) : undefined;
    if (force) {
      if (!dryRun) await writeFileMkdir(targetPath, Buffer.from(sourceContent, 'utf8'));
      files[file.path] = {
        region: file.region,
        sha256: sourceRegionHash,
        shippedVersion,
      };
      return { path: file.path, region: file.region, state: 'forced', diff };
    }
    return {
      path: file.path,
      region: file.region,
      state: 'refused',
      reason: `heading "${opts.mark} ${file.region}" not found (or ambiguous)`,
      diff,
    };
  }

  const onDiskRegionHash = sha256(onDiskRegion);

  // Region matches shipped → already converged. Refresh manifest entry so
  // shippedVersion reflects today's run.
  if (onDiskRegionHash === sourceRegionHash) {
    files[file.path] = {
      region: file.region,
      sha256: sourceRegionHash,
      shippedVersion,
    };
    return { path: file.path, region: file.region, state: 'unchanged' };
  }

  const tracked = files[file.path];
  const trackedRegion = tracked ? migrateLegacyRegion(tracked.region) : null;
  if (tracked && trackedRegion === file.region && tracked.sha256 === onDiskRegionHash) {
    // Region matches manifest (user hasn't edited since last install) → safe
    // to push the new shipped region.
    if (!dryRun) {
      const updated = replaceRegion(onDisk, file.region, sourceRegion, opts);
      await writeFileMkdir(targetPath, Buffer.from(updated, 'utf8'));
    }
    files[file.path] = {
      region: file.region,
      sha256: sourceRegionHash,
      shippedVersion,
    };
    return { path: file.path, region: file.region, state: 'updated' };
  }

  // Edited (or untracked-but-present). Refuse without --force.
  const diff = showDiff ? cheapDiff(onDiskRegion, sourceRegion) : undefined;
  if (force) {
    if (!dryRun) {
      const updated = replaceRegion(onDisk, file.region, sourceRegion, opts);
      await writeFileMkdir(targetPath, Buffer.from(updated, 'utf8'));
    }
    files[file.path] = {
      region: file.region,
      sha256: sourceRegionHash,
      shippedVersion,
    };
    return { path: file.path, region: file.region, state: 'forced', diff };
  }
  // The region lane keeps refusing an untracked-but-present file: there the
  // file is user-owned and condash merges one section into it, so "present and
  // unmatched" is a real conflict rather than a first encounter. Only the
  // whole-file lane adopts the `untracked` state.
  return {
    path: file.path,
    region: file.region,
    state: 'refused',
    reason: tracked ? 'edited since last install' : 'present but not tracked by manifest',
    diff,
  };
}

/**
 * Install a file condash ships in full, under the same refuse-on-edit contract
 * as a region: converged → refresh the manifest; matching the recorded hash →
 * push the new content; anything else → refuse (or overwrite with `--force`).
 *
 * @param file The shipped-file descriptor, with `wholeFile` set.
 * @param params Install parameters shared with the region path.
 * @param sourceContent The shipped content, already read by the caller.
 * @returns The per-file outcome for the install report.
 */
async function installWholeShippedFile(
  file: ShippedFile,
  params: FileInstallParams,
  sourceContent: string,
): Promise<FileInstallOutcome> {
  const { dest, shippedVersion, force, showDiff, dryRun, manifest } = params;
  if (!manifest.files) manifest.files = {};
  const files = manifest.files;
  const targetPath = join(dest, file.path);
  const sourceHash = sha256(sourceContent);

  const record = (): void => {
    files[file.path] = { region: file.region, sha256: sourceHash, shippedVersion };
  };
  const write = async (): Promise<void> => {
    if (dryRun) return;
    await writeFileMkdir(targetPath, Buffer.from(sourceContent, 'utf8'));
    if (file.mode !== undefined) await fs.chmod(targetPath, file.mode);
  };

  let onDisk: string | null = null;
  try {
    onDisk = await fs.readFile(targetPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  if (onDisk === null) {
    await write();
    record();
    return { path: file.path, region: file.region, state: 'copied' };
  }

  const onDiskHash = sha256(onDisk);
  if (onDiskHash === sourceHash) {
    // Already converged. Re-assert the mode: a copy that lost its +x bit is
    // silently inert, which is the failure this entry exists to prevent.
    if (!dryRun && file.mode !== undefined) await fs.chmod(targetPath, file.mode);
    record();
    return { path: file.path, region: file.region, state: 'unchanged' };
  }

  const tracked = files[file.path];
  if (tracked && tracked.sha256 === onDiskHash) {
    await write();
    record();
    return { path: file.path, region: file.region, state: 'updated' };
  }

  const diff = showDiff ? cheapDiff(onDisk, sourceContent) : undefined;
  if (force) {
    await write();
    record();
    return { path: file.path, region: file.region, state: 'forced', diff };
  }
  if (!tracked) {
    return {
      path: file.path,
      region: file.region,
      state: 'untracked',
      reason: 'already present and never tracked by condash — --diff to compare, --force to adopt',
      diff,
    };
  }
  return {
    path: file.path,
    region: file.region,
    state: 'refused',
    reason: 'edited since last install',
    diff,
  };
}

// ---------------------------------------------------------------------------
// AGENTS.md marker region
// ---------------------------------------------------------------------------

/** Conception-root AGENTS.md, written by `installAgentsMd`. */
export const AGENTS_MD_PATH = 'AGENTS.md';
/** Source template under `conception-template/`. */
const AGENTS_MD_SOURCE = 'AGENTS.md';
/**
 * The boundary line. condash owns `[line 1 .. marker]` (inclusive) and
 * regenerates it on install; everything after the marker is user-owned and
 * preserved verbatim. An HTML comment so it's invisible in rendered markdown.
 */
export const AGENTS_MD_MARKER = '<!-- end condash agents -->';
/** The line of the head that names the last release that wrote it. */
const AGENTS_MD_VERSION_RE = /^<!-- condash version: (\S+) -->$/;
const AGENTS_MD_MARKER_LINE_RE = new RegExp(`^${AGENTS_MD_MARKER}$`, 'm');

export interface AgentsMdOutcome {
  path: string;
  /**
   * `created` — wrote a fresh file (head + shipped Specifics stub).
   * `updated` — regenerated the head, preserved the existing tail.
   * `migrated` — a marker-less file: prepended the head and pushed the whole
   *   existing file below the marker (non-destructive).
   * `unchanged` — the head has the shipped text, and names a release if this is one.
   */
  state: 'created' | 'updated' | 'migrated' | 'unchanged';
}

/** What an install would do with `AGENTS.md`. */
export interface AgentsMdPlan {
  state: AgentsMdOutcome['state'];
  /** The whole file to write. */
  content: string;
  /** The version that the head to replace names. Null when it names none, or stays. */
  replacedVersion: string | null;
}

const VARIABLE_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

function substituteVariables(content: string, variables: Record<string, string>): string {
  return content.replace(VARIABLE_RE, (_, name: string) => variables[name] ?? '');
}

/**
 * Remove the description line and the blank line after it when there is no description.
 *
 * @param content The shipped head, before substitution.
 * @param description The description of the conception, maybe empty.
 */
function dropEmptyDescription(content: string, description: string): string {
  return description.trim() === '' ? content.replace('{{ description }}\n\n', '') : content;
}

/** Split a document at the first line equal to `AGENTS_MD_MARKER`. Returns the
 *  head (lines `[0 .. marker]`, joined, no trailing newline) and the tail
 *  (everything after the marker, joined, no leading newline added). `markerIdx`
 *  is -1 when the marker is absent. */
function splitAtMarker(content: string): { head: string; tail: string; markerIdx: number } {
  const lines = content.split('\n');
  const markerIdx = lines.findIndex((l) => l === AGENTS_MD_MARKER);
  if (markerIdx === -1) return { head: '', tail: content, markerIdx };
  const head = lines.slice(0, markerIdx + 1).join('\n');
  const tail = lines.slice(markerIdx + 1).join('\n');
  return { head, tail, markerIdx };
}

/**
 * Decide what the conception-root `AGENTS.md` becomes, without writing it.
 *
 * The shipped `conception-template/AGENTS.md` carries the condash-owned head
 * (H1 preamble + `## General` body), the `<!-- end condash agents -->` marker,
 * and a placeholder `## Specifics` stub below it. On install:
 *
 *   - **Fresh** (no file): write the substituted head + the shipped stub.
 *   - **Marker present**: regenerate the head, keep everything after the
 *     on-disk marker verbatim. A head that already has the shipped text stays,
 *     with the version it names, so an upgrade makes no change in git. When it
 *     names none, a release adds its own, or an older condash would replace it.
 *   - **Marker absent** (legacy / hand-made): prepend the head and push the
 *     entire existing file below the marker — non-destructive.
 *
 * `{{ conception_name }}` / `{{ description }}` in the head are substituted
 * per-conception. Only a release names its version: a text without one is
 * replaced by any condash, so a development build never holds back a release.
 *
 * @param dest The conception root.
 * @param shippedVersion The running version.
 * @param templateRoot The bundled `conception-template/`.
 */
export async function planAgentsMd(
  dest: string,
  shippedVersion: string,
  templateRoot: string = locateShippedFilesRoot(),
): Promise<AgentsMdPlan> {
  const shipped = await fs.readFile(join(templateRoot, AGENTS_MD_SOURCE), 'utf8');
  const shippedSplit = splitAtMarker(shipped);
  if (shippedSplit.markerIdx === -1) {
    throw new CliError(
      ExitCodes.RUNTIME,
      `Shipped ${AGENTS_MD_SOURCE} is missing the "${AGENTS_MD_MARKER}" marker`,
    );
  }
  const variables = {
    conception_name: basename(dest),
    description: await readConceptionDescription(dest),
  };
  const text = substituteVariables(
    dropEmptyDescription(shippedSplit.head, variables.description),
    variables,
  );
  const head = addVersionLine(text, shippedVersion);

  const onDisk = await readFileOrNull(join(dest, AGENTS_MD_PATH));
  if (onDisk === null) {
    const shippedStub = shippedSplit.tail.replace(/\s+$/, '');
    return {
      state: 'created',
      content: `${head}\n${shippedStub}\n`,
      replacedVersion: null,
    };
  }
  const onDiskSplit = splitAtMarker(onDisk);
  if (onDiskSplit.markerIdx === -1) {
    // Marker-less legacy file: push the whole thing below the marker.
    return {
      state: 'migrated',
      content: `${head}\n\n${onDisk.replace(/^\s+/, '').replace(/\s+$/, '')}\n`,
      replacedVersion: null,
    };
  }
  const { text: onDiskText, version } = splitVersion(onDiskSplit.head);
  if (onDiskText === text && (version !== null || !isReleaseVersion(shippedVersion))) {
    return { state: 'unchanged', content: onDisk, replacedVersion: null };
  }
  return {
    state: 'updated',
    content: `${head}\n${onDiskSplit.tail.replace(/\s+$/, '')}\n`,
    replacedVersion: version,
  };
}

/**
 * Name the running condash above the marker line, when it is a release.
 *
 * @param content A head, or a whole `AGENTS.md`, without a version line.
 * @param version The running version.
 */
export function addVersionLine(content: string, version: string): string {
  if (!isReleaseVersion(version)) return content;
  return content.replace(
    AGENTS_MD_MARKER_LINE_RE,
    `<!-- condash version: ${version} -->\n${AGENTS_MD_MARKER}`,
  );
}

/** Take the version lines out of a head. A bad merge can leave several: the highest counts. */
function splitVersion(head: string): { text: string; version: string | null } {
  const versions: string[] = [];
  const lines = head.split('\n').filter((line) => {
    const match = AGENTS_MD_VERSION_RE.exec(line);
    if (match) versions.push(match[1]);
    return !match;
  });
  return { text: lines.join('\n'), version: highestVersion(versions) };
}

/** Write what `planAgentsMd` decided. */
export async function installAgentsMd(
  dest: string,
  { state, content }: AgentsMdPlan,
  dryRun: boolean,
): Promise<AgentsMdOutcome> {
  if (!dryRun && state !== 'unchanged') {
    await writeFileMkdir(join(dest, AGENTS_MD_PATH), Buffer.from(content, 'utf8'));
  }
  return { path: AGENTS_MD_PATH, state };
}

/** Read a file, returning null on ENOENT (rethrows other errors). */
async function readFileOrNull(path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Optional one-line conception description for the `{{ description }}` preamble
 * variable. Read tolerantly from the versioned `condash.json` (`.description`),
 * falling back to the legacy `configuration.json`. Empty string when unset or
 * unparseable — the head then has no description line.
 */
async function readConceptionDescription(dest: string): Promise<string> {
  for (const name of ['condash.json', 'configuration.json']) {
    const raw = await readFileOrNull(join(dest, name));
    if (raw === null) continue;
    try {
      const parsed = JSON.parse(raw) as { description?: unknown };
      if (typeof parsed.description === 'string') return parsed.description;
    } catch {
      // Malformed config — ignore, try the next candidate.
    }
  }
  return '';
}

export type FileStatusState =
  | 'unchanged'
  | 'edited'
  | 'missing'
  | 'missing-heading'
  | 'orphan'
  | 'outdated'
  /** Installed by a newer condash, with content that this one does not ship. */
  | 'newer'
  | 'source-missing';

export interface FileStatusRow {
  path: string;
  region: string;
  state: FileStatusState;
  shippedVersion: string | null;
}

/**
 * Status for a single shipped file. Returns null when the file isn't
 * installed and has no manifest entry (nothing to report).
 */
export async function statusShippedFile(
  file: ShippedFile,
  dest: string,
  manifest: Manifest,
): Promise<FileStatusRow | null> {
  const opts = optsFor(file);
  const files = manifest.files ?? {};
  const entry = files[file.path];
  const targetPath = join(dest, file.path);
  let onDisk: string | null = null;
  try {
    onDisk = await fs.readFile(targetPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (onDisk === null) {
    if (entry) {
      return {
        path: file.path,
        region: file.region,
        state: 'missing',
        shippedVersion: entry.shippedVersion,
      };
    }
    return null;
  }
  // A whole-file entry has no region to extract: the hash covers the file, so
  // the comparisons below run on its full content.
  const onDiskRegion = file.wholeFile ? onDisk : extractRegion(onDisk, file.region, opts);
  if (onDiskRegion === null) {
    // No condash-owned region on disk. Only surface this when the manifest
    // already tracks the file (so the user previously opted in) — otherwise
    // the file is entirely user-owned and condash should stay silent.
    if (!entry) return null;
    return {
      path: file.path,
      region: file.region,
      state: 'missing-heading',
      shippedVersion: entry.shippedVersion,
    };
  }
  const onDiskHash = sha256(onDiskRegion);
  if (!entry) {
    return {
      path: file.path,
      region: file.region,
      state: 'orphan',
      shippedVersion: null,
    };
  }
  if (onDiskHash !== entry.sha256) {
    return {
      path: file.path,
      region: file.region,
      state: 'edited',
      shippedVersion: entry.shippedVersion,
    };
  }
  // On disk matches manifest. Compare to currently-shipped to detect updates.
  const sourcePath = sourceFor(file);
  let sourceRegion: string | null = null;
  try {
    const sourceContent = await fs.readFile(sourcePath, 'utf8');
    sourceRegion = file.wholeFile ? sourceContent : extractRegion(sourceContent, file.region, opts);
  } catch {
    /* shipped source disappeared — falls through to source-missing below */
  }
  if (sourceRegion === null) {
    return {
      path: file.path,
      region: file.region,
      state: 'source-missing',
      shippedVersion: entry.shippedVersion,
    };
  }
  if (sha256(sourceRegion) !== entry.sha256) {
    return {
      path: file.path,
      region: file.region,
      state: 'outdated',
      shippedVersion: entry.shippedVersion,
    };
  }
  return {
    path: file.path,
    region: file.region,
    state: 'unchanged',
    shippedVersion: entry.shippedVersion,
  };
}

/**
 * Rows for manifest entries whose shipped source no longer exists in the
 * bundle. Surfaces the residue of `condash` versions that dropped a
 * top-level file.
 */
export function sourceMissingFileRows(manifest: Manifest): FileStatusRow[] {
  const shippedSet = knownShippedFilePaths();
  const rows: FileStatusRow[] = [];
  for (const [path, entry] of Object.entries(manifest.files ?? {})) {
    if (shippedSet.has(path)) continue;
    rows.push({
      path,
      region: migrateLegacyRegion(entry.region),
      state: 'source-missing',
      shippedVersion: entry.shippedVersion,
    });
  }
  return rows;
}

/**
 * Every file path condash knows how to (re)install. Used by status / prune
 * helpers so a tracked entry isn't mistaken for a stale source.
 */
function knownShippedFilePaths(): Set<string> {
  return new Set(SHIPPED_FILES.map((f) => f.path));
}

export interface FileListRow {
  path: string;
  region: string;
  installed: boolean;
  shippedVersion: string | null;
}

export function listShippedFiles(manifest: Manifest | null): FileListRow[] {
  return SHIPPED_FILES.map((f) => {
    const entry = manifest?.files?.[f.path];
    return {
      path: f.path,
      region: f.region,
      installed: !!entry,
      shippedVersion: entry?.shippedVersion ?? null,
    };
  });
}

/**
 * Drop manifest entries whose shipped source is gone from the bundle. Used
 * by `condash skills install --prune`. Returns the dropped entries so the
 * caller can report them. `isPrunable` is false for an entry to keep.
 */
export function pruneSourceMissingFileEntries(
  manifest: Manifest,
  isPrunable: (path: string) => boolean,
): {
  path: string;
  region: string;
  shippedVersion: string;
}[] {
  if (!manifest.files) return [];
  const shippedSet = knownShippedFilePaths();
  const dropped: { path: string; region: string; shippedVersion: string }[] = [];
  for (const [path, entry] of Object.entries(manifest.files)) {
    if (shippedSet.has(path) || !isPrunable(path)) continue;
    dropped.push({
      path,
      region: migrateLegacyRegion(entry.region),
      shippedVersion: entry.shippedVersion,
    });
    delete manifest.files[path];
  }
  return dropped;
}

// Re-export the manifest entry type so callers don't have to import from
// two places when they're already dealing with files.ts.
export type { ManifestRegionEntry };
