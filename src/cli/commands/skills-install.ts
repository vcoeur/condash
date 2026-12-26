/**
 * `condash skills install` (repo scope).
 *
 * condash does three things with agent config in a conception:
 *
 *   1. **Ship the skill sources** under `<dest>/.agents/skills/<name>/` —
 *      `SKILL.md` (+ optional task `.md` files and an optional
 *      `SKILL.<harness>.md` overlay), copied verbatim with refuse-on-edit.
 *      A file that a skill no longer ships is deleted unless the user changed it,
 *      or a file still shipped was refused, since it may link to the old one.
 *      The unedited files of a skill no longer shipped are deleted, then its
 *      folder; all of them stay while the user has a changed file among them, or
 *      while the skill that replaces it is refused.
 *      condash no longer compiles them to per-harness dirs; the harness
 *      launcher renders them per agent at run time.
 *   2. **Maintain the `AGENTS.md` marker region** — regenerate the head (line 1
 *      through `<!-- end condash agents -->`), preserve the user-owned tail.
 *   3. **Ship the files in `SHIPPED_FILES`** — one whole file, the
 *      `.claude/hooks/knowledge-retrieve-reminder.sh` hook.
 *
 * Skill sources and shipped files flow through one manifest
 * (`.agents/.condash-skills.json`) with refuse-on-edit; `AGENTS.md` is
 * deterministic (marker boundary) and not manifest-tracked.
 *
 * When a newer condash installed the skills, each target that git shares is left
 * as it is, with its record: other people have that newer condash. The manifest
 * says which one, except for `AGENTS.md`, whose head names its own.
 */

import { CliError, ExitCodes, emit, type OutputContext } from '../output';
import { assertNoExtraFlags, takeBoolFlag, type ParsedArgs } from '../parser';
import {
  cheapDiff,
  isSharedThroughGit,
  readManifest,
  sha256,
  writeFileMkdir,
  writeManifest,
  MANIFEST_VERSION,
  type Manifest,
  type ManifestFileEntry,
  type ManifestSkillEntry,
} from './install-shared';
import {
  AGENTS_MD_PATH,
  SHIPPED_FILES,
  installAgentsMd,
  installShippedFile,
  planAgentsMd,
  pruneSourceMissingFileEntries,
  sourceMissingFileRows,
  type AgentsMdOutcome,
  type FileInstallOutcome,
  type ShippedFile,
} from './files';
import {
  NOUN_FLAGS,
  SOURCE_RELPATH,
  readShippedSkills,
  resolveDest,
  type ShippedSkill,
} from './skills-shipped';
import { pruneSourceMissingSkillEntries } from './skills-manifest';
import { locatePath } from '../../main/path-bounds';
import { describeNewerSkills, findNewerSkills, isNewerVersion } from '../../shared/shipped-version';
import type { NewerSkills } from '../../shared/types';
import { promises as fs, type Stats } from 'node:fs';
import { basename, join, posix } from 'node:path';

/** Skills that condash shipped under another name, and the one to use now. */
const REPLACED_BY = new Map([['visual', 'notes']]);

export interface InstallReport {
  dryRun: boolean;
  destination: string;
  conceptionRoot: string;
  /**
   * Set when a newer condash installed the skills, unless forced. Paths are
   * relative to the conception root. `left`: its files that this install would
   * have changed. `edited`: its files that this condash does not ship and the
   * user changed, which `--force` keeps too.
   */
  newer: (NewerSkills & { left: string[]; edited: string[] }) | null;
  copied: { skill: string; relPath: string }[];
  updated: { skill: string; relPath: string }[];
  unchanged: { skill: string; relPath: string }[];
  refused: { skill: string; relPath: string; reason: string }[];
  forced: { skill: string; relPath: string }[];
  /** Files that a skill no longer ships, deleted because they were unchanged. */
  removed: { skill: string; relPath: string }[];
  /** Skills that are no longer shipped and still had a folder. */
  retired: RetiredSkill[];
  /** `heldBack`: unchanged, and deleted once no file of its skill is refused. */
  sourceMissing: { skill: string; relPath: string; shippedVersion: string; heldBack?: true }[];
  files: {
    copied: { path: string; region: string }[];
    updated: { path: string; region: string }[];
    unchanged: { path: string; region: string }[];
    refused: { path: string; region: string; reason: string }[];
    forced: { path: string; region: string }[];
    /** Present before condash ever tracked the file — reported, not a failure. */
    untracked: { path: string; region: string; reason: string }[];
    sourceMissing: { path: string; region: string; shippedVersion: string }[];
  };
  /** Null when not selected, or left as it is (then listed in `newer.left`). */
  agentsMd: AgentsMdOutcome | null;
  pruned?: {
    skills: { skill: string; relPath: string; shippedVersion: string }[];
    files: { path: string; region: string; shippedVersion: string }[];
  };
  diffs?: { kind: 'skill' | 'file'; label: string; diff: string }[];
}

/** What an install did with the folder of a skill that is no longer shipped. */
interface RetiredSkill {
  skill: string;
  replacedBy: string | null;
  path: string;
  /**
   * - `removed`: the folder is gone.
   * - `edited`: the user changed a file of the skill, so all its files stay.
   * - `added-files`: only files that condash did not install stay.
   * - `replacement-refused`: all stays until the skill in `replacedBy` is installed.
   * - `untracked`: the manifest does not know the folder, so all stays.
   * - `not-a-folder`: a link or a file has the name of the skill, and stays.
   */
  state:
    | 'removed'
    | 'edited'
    | 'added-files'
    | 'replacement-refused'
    | 'untracked'
    | 'not-a-folder';
  /** What stays in the folder, as far as condash looked into it. */
  left: { relPath: string; reason: string }[];
}

export async function installRepo(args: ParsedArgs, ctx: OutputContext): Promise<void> {
  const shipped = await readShippedSkills();
  const requested = args.positional.length > 0 ? args.positional : null;

  // Partition positionals: skill names vs file paths vs AGENTS.md vs unknown.
  const skillNameSet = new Set(shipped.map((s) => s.name));
  const filePathSet = new Set(SHIPPED_FILES.map((f) => f.path));
  let selectedSkills: ShippedSkill[];
  let selectedFiles: ShippedFile[];
  let installAgents: boolean;
  if (requested) {
    const unknown: string[] = [];
    const skillNames = new Set<string>();
    const filePaths = new Set<string>();
    installAgents = false;
    for (const pos of requested) {
      if (skillNameSet.has(pos)) skillNames.add(pos);
      else if (filePathSet.has(pos)) filePaths.add(pos);
      else if (pos === AGENTS_MD_PATH) installAgents = true;
      else unknown.push(pos);
    }
    if (unknown.length > 0) {
      throw new CliError(ExitCodes.NOT_FOUND, `Unknown skill or file: ${unknown.join(', ')}`, {
        availableSkills: shipped.map((s) => s.name),
        availableFiles: [...SHIPPED_FILES.map((f) => f.path), AGENTS_MD_PATH],
      });
    }
    selectedSkills = shipped.filter((s) => skillNames.has(s.name));
    selectedFiles = SHIPPED_FILES.filter((f) => filePaths.has(f.path));
  } else {
    selectedSkills = shipped;
    selectedFiles = SHIPPED_FILES;
    installAgents = true;
  }

  const dest = await resolveDest(args);
  const sourceRoot = join(dest, SOURCE_RELPATH);
  await fs.mkdir(sourceRoot, { recursive: true });

  const force = takeBoolFlag(args, 'force');
  const showDiff = takeBoolFlag(args, 'diff');
  const dryRun = takeBoolFlag(args, 'dry-run');
  const prune = takeBoolFlag(args, 'prune');
  // `dest` was already consumed by resolveDest above.
  delete args.flags.dest;
  assertNoExtraFlags(args, NOUN_FLAGS);
  const shippedVersion = process.env.CONDASH_CLI_VERSION ?? 'dev';

  const manifest: Manifest = (await readManifest(dest)) ?? {
    version: MANIFEST_VERSION,
    skills: {},
  };

  const agentsMdPlan = installAgents ? await planAgentsMd(dest, shippedVersion) : null;
  /** What the manifest says: it judges every target but `AGENTS.md`. */
  const newerSkills = force ? null : findNewerSkills(manifest, shippedVersion);
  const newer = force
    ? null
    : findNewerSkills(manifest, shippedVersion, agentsMdPlan?.replacedVersion);
  const left: string[] = [];
  const edited: string[] = [];
  const keptPaths = new Map<string, boolean>();
  /** True for a target of a newer condash that must stay as it is. */
  const isKept = async (path: string): Promise<boolean> => {
    if (!newerSkills) return false;
    const known = keptPaths.get(path);
    if (known !== undefined) return known;
    const isShared = await isSharedThroughGit(dest, path);
    keptPaths.set(path, isShared);
    return isShared;
  };

  const report: InstallReport = {
    dryRun,
    destination: sourceRoot,
    conceptionRoot: dest,
    newer: newer && { ...newer, left, edited },
    copied: [],
    updated: [],
    unchanged: [],
    refused: [],
    forced: [],
    removed: [],
    retired: [],
    sourceMissing: [],
    files: {
      copied: [],
      updated: [],
      unchanged: [],
      refused: [],
      forced: [],
      untracked: [],
      sourceMissing: [],
    },
    agentsMd: null,
    diffs: showDiff ? [] : undefined,
  };

  const heldBack = new Set<string>();
  const isRefused = (skill: string | undefined): boolean =>
    report.refused.some((file) => file.skill === skill);

  // Pass 1: install skill sources with refuse-on-edit, placing the source
  // layout verbatim (SKILL.md + tasks + SKILL.<harness>.md). No compile.
  for (const skill of selectedSkills) {
    const skillManifest = manifest.skills[skill.name] ?? { source: {} };
    let hasKeptFile = false;

    for (const relPath of skill.files) {
      const sourcePath = join(skill.sourceDir, relPath);
      let sourceContent: Buffer;
      try {
        sourceContent = await fs.readFile(sourcePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          const tracked = skillManifest.source[relPath];
          if (tracked) {
            report.sourceMissing.push({
              skill: skill.name,
              relPath,
              shippedVersion: tracked.shippedVersion,
            });
          }
          continue;
        }
        throw err;
      }
      const sourceHash = sha256(sourceContent);
      const targetPath = join(sourceRoot, skill.name, relPath);

      let onDisk: Buffer | null = null;
      try {
        onDisk = await fs.readFile(targetPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }

      const tracked = skillManifest.source[relPath];
      const onDiskHash = onDisk && sha256(onDisk);
      if (await isKept(skillFilePath(skill.name, relPath))) {
        if (onDiskHash === sourceHash) {
          report.unchanged.push({ skill: skill.name, relPath });
          continue;
        }
        // One that the user changed is refused below, as with any version.
        if (onDiskHash === null || onDiskHash === tracked?.sha256) {
          hasKeptFile = true;
          // Without a record, the newer condash does not ship it: nothing of it is left.
          if (tracked) left.push(skillFilePath(skill.name, relPath));
          continue;
        }
      }

      if (onDisk === null) {
        if (!dryRun) await writeFileMkdir(targetPath, sourceContent);
        skillManifest.source[relPath] = { sha256: sourceHash, shippedVersion };
        report.copied.push({ skill: skill.name, relPath });
        continue;
      }

      if (onDiskHash === sourceHash) {
        report.unchanged.push({ skill: skill.name, relPath });
        skillManifest.source[relPath] = { sha256: sourceHash, shippedVersion };
        continue;
      }

      if (tracked && tracked.sha256 === onDiskHash) {
        if (!dryRun) await writeFileMkdir(targetPath, sourceContent);
        skillManifest.source[relPath] = { sha256: sourceHash, shippedVersion };
        report.updated.push({ skill: skill.name, relPath });
        continue;
      }

      if (showDiff) {
        report.diffs!.push({
          kind: 'skill',
          label: `${skill.name}/${relPath}`,
          diff: cheapDiff(onDisk.toString('utf8'), sourceContent.toString('utf8')),
        });
      }
      if (force) {
        if (!dryRun) await writeFileMkdir(targetPath, sourceContent);
        skillManifest.source[relPath] = { sha256: sourceHash, shippedVersion };
        report.forced.push({ skill: skill.name, relPath });
      } else {
        report.refused.push({
          skill: skill.name,
          relPath,
          reason: tracked ? 'edited since last install' : 'present but not tracked by manifest',
        });
      }
    }

    const hasRefusedFile = hasKeptFile || isRefused(skill.name);
    for (const relPath of Object.keys(skillManifest.source)) {
      if (skill.files.includes(relPath)) continue;
      const path = skillFilePath(skill.name, relPath);
      const recordedHash = skillManifest.source[relPath].sha256;
      const keepsFile = await isKept(path);
      const state = await retireSkillFile(
        join(sourceRoot, skill.name),
        relPath,
        recordedHash,
        dryRun || hasRefusedFile || keepsFile,
      );
      if (keepsFile) {
        if (state === 'removed') left.push(path);
        if (state === 'kept') edited.push(path);
        continue;
      }
      if (state === 'kept') continue;
      if (state === 'removed' && hasRefusedFile) {
        heldBack.add(`${skill.name}/${relPath}`);
        continue;
      }
      delete skillManifest.source[relPath];
      if (state === 'removed') report.removed.push({ skill: skill.name, relPath });
    }
    if (Object.keys(skillManifest.source).length > 0) manifest.skills[skill.name] = skillManifest;
  }

  if (!requested) {
    for (const name of new Set([...Object.keys(manifest.skills), ...REPLACED_BY.keys()])) {
      // Anyone can edit the manifest: a name that is a path would lead elsewhere.
      if (skillNameSet.has(name) || !isFolderName(name)) continue;
      const entry = manifest.skills[name] ?? { source: {} };
      let hasKeptFile = false;
      for (const relPath of Object.keys(entry.source)) {
        if (await isKept(skillFilePath(name, relPath))) hasKeptFile = true;
      }
      if (hasKeptFile) {
        // On a copy and without writing: only to know what would have gone.
        const { removed, retired } = await retireSkill(
          sourceRoot,
          name,
          structuredClone(entry),
          false,
          true,
        );
        left.push(...removed.map((relPath) => skillFilePath(name, relPath)));
        const changed = retired?.left.filter((file) => file.reason === 'edited') ?? [];
        edited.push(...changed.map((file) => skillFilePath(name, file.relPath)));
        continue;
      }
      const { removed, retired } = await retireSkill(
        sourceRoot,
        name,
        entry,
        isRefused(REPLACED_BY.get(name)),
        dryRun,
      );
      report.removed.push(...removed.map((relPath) => ({ skill: name, relPath })));
      if (retired) report.retired.push(retired);
      if (Object.keys(entry.source).length === 0) delete manifest.skills[name];
    }
  }

  // Pass 2: install the shipped files (`SHIPPED_FILES`).
  for (const file of selectedFiles) {
    const keepsFile = await isKept(file.path);
    const outcome = await installShippedFile(file, {
      dest,
      shippedVersion,
      force,
      showDiff,
      dryRun: dryRun || keepsFile,
      manifest: keepsFile ? structuredClone(manifest) : manifest,
    });
    if (keepsFile && (outcome.state === 'copied' || outcome.state === 'updated')) {
      if (manifest.files?.[file.path]) left.push(file.path);
    } else {
      recordFileOutcome(report, outcome);
    }
  }

  // Pass 3: maintain the AGENTS.md marker region (head regenerated, tail kept).
  if (agentsMdPlan) {
    const isFromNewer = !force && isNewerVersion(agentsMdPlan.replacedVersion, shippedVersion);
    if (isFromNewer && (await isSharedThroughGit(dest, AGENTS_MD_PATH))) left.push(AGENTS_MD_PATH);
    else report.agentsMd = await installAgentsMd(dest, agentsMdPlan, dryRun);
  }

  // --prune: drop manifest entries whose shipped source is gone. What was not
  // selected keeps its entries: a later run needs them to delete its old files.
  if (prune) {
    const prunedSkills = pruneSourceMissingSkillEntries(
      manifest,
      shipped,
      (skill, relPath) =>
        (!requested || requested.includes(skill)) &&
        !heldBack.has(`${skill}/${relPath}`) &&
        !keptPaths.get(skillFilePath(skill, relPath)) &&
        !isRefused(REPLACED_BY.get(skill)),
    );
    const keptFiles = new Set<string>();
    for (const path of Object.keys(manifest.files ?? {})) {
      if (await isKept(path)) keptFiles.add(path);
    }
    const prunedFiles = requested
      ? []
      : pruneSourceMissingFileEntries(manifest, (path) => !keptFiles.has(path));
    report.pruned = { skills: prunedSkills, files: prunedFiles };
  }

  // Surface the source-missing entries that remain, so the user knows to clean up.
  const shippedByName = new Map(shipped.map((s) => [s.name, s]));
  for (const [name, entry] of Object.entries(manifest.skills)) {
    const ship = shippedByName.get(name);
    for (const [relPath, fileEntry] of Object.entries(entry.source)) {
      // Both ghost shapes: the whole skill is gone, or this one file is.
      if (ship?.files.includes(relPath) || (await isKept(skillFilePath(name, relPath)))) continue;
      report.sourceMissing.push({
        skill: name,
        relPath,
        shippedVersion: fileEntry.shippedVersion,
        ...(heldBack.has(`${name}/${relPath}`) ? { heldBack: true as const } : {}),
      });
    }
  }
  for (const row of sourceMissingFileRows(manifest)) {
    report.files.sourceMissing.push({
      path: row.path,
      region: row.region,
      shippedVersion: row.shippedVersion ?? 'unknown',
    });
  }

  // An edited file that only the newer condash ships keeps its record. With its
  // version too, every later run would ask to update condash.
  const forgetNewerVersion = async (
    name: string,
    path: string,
    entry: ManifestFileEntry,
  ): Promise<void> => {
    if (requested && !requested.includes(name)) return;
    if (!isNewerVersion(entry.shippedVersion, shippedVersion) || (await isKept(path))) return;
    entry.shippedVersion = shippedVersion;
  };
  for (const [name, { source }] of Object.entries(manifest.skills)) {
    for (const [relPath, entry] of Object.entries(source)) {
      await forgetNewerVersion(name, skillFilePath(name, relPath), entry);
    }
  }
  for (const [path, entry] of Object.entries(manifest.files ?? {})) {
    await forgetNewerVersion(path, path, entry);
  }

  if (!dryRun) await writeManifest(dest, manifest);

  emit(ctx, report, formatInstallHuman, newer ? [describeNewerSkills(newer)] : []);
  const problems: string[] = [];
  if (newer && left.length > 0) {
    problems.push(
      `${left.length} file(s) from condash ${newer.installed} left as they are, because git shares them. ` +
        'Update condash, or re-run with --force, which also overwrites files changed by hand.',
    );
  }
  const refused: { kind: string; label: string; reason: string }[] = [];
  if (report.refused.length + report.files.refused.length > 0 && !force) {
    refused.push(
      ...report.refused.map((f) => ({
        kind: 'skill',
        label: `${f.skill}/${f.relPath}`,
        reason: f.reason,
      })),
      ...report.files.refused.map((f) => ({ kind: 'file', label: f.path, reason: f.reason })),
    );
    problems.push(
      `${refused.length} item(s) refused (locally edited). Re-run with --force to overwrite or --diff to inspect.`,
    );
  }
  if (problems.length > 0) {
    throw new CliError(ExitCodes.VALIDATION, problems.join('\n'), {
      ...(left.length > 0 ? { left } : {}),
      ...(refused.length > 0 ? { refused } : {}),
    });
  }
}

/** Path of a skill file relative to the conception root, as git and the report name it. */
function skillFilePath(skill: string, relPath: string): string {
  return posix.join(SOURCE_RELPATH, skill, relPath);
}

/**
 * Delete a file that a skill used to ship, so that an agent does not go on
 * reading it. One that the user changed has no other copy: it stays.
 *
 * @param skillDir Absolute `<dest>/.agents/skills/<name>` path.
 * @param relPath Path under `skillDir`, as the manifest records it.
 * @param recordedHash sha256 of the content condash installed.
 * @param dryRun Report the decision without deleting anything.
 * @returns What became of the file: `kept` also for anything that is not a
 *   regular file inside the folder of the skill, or that a link leads to.
 */
async function retireSkillFile(
  skillDir: string,
  relPath: string,
  recordedHash: string,
  dryRun: boolean,
): Promise<'removed' | 'kept' | 'absent'> {
  const path = join(skillDir, relPath);
  // Anyone can edit the manifest, or put a linked folder in a skill: neither may
  // lead to a deletion elsewhere.
  const location = await locatePath(path, skillDir);
  if (location === 'missing') return 'absent';
  if (location === 'outside' || !(await fs.lstat(path)).isFile()) return 'kept';
  if ((await fs.realpath(path)) !== join(await fs.realpath(skillDir), relPath)) return 'kept';
  if (sha256(await fs.readFile(path)) !== recordedHash) return 'kept';
  if (!dryRun) await fs.rm(path);
  return 'removed';
}

/** True for a name that is one folder: no path, no `..`, no trailing slash. */
function isFolderName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && basename(name) === name;
}

/**
 * Delete what condash installed for a skill that it no longer ships, then the
 * folder when nothing else is in it. All of it stays while the user has a changed
 * file in it, which may link to the others, or while the replacement is refused.
 * Harness views are rendered from these sources at launch, so they need no
 * cleaning here.
 *
 * @param sourceRoot Absolute `<dest>/.agents/skills` path.
 * @param name The skill: a plain folder name (`isFolderName`).
 * @param entry Its manifest entry. Changed in place: keeps only the files that stay.
 * @param replacementRefused The skill that replaces it was not installed in full.
 * @param dryRun Report the decision without deleting anything.
 * @returns The deleted files, and the fate of the folder (null when there is none).
 */
async function retireSkill(
  sourceRoot: string,
  name: string,
  entry: ManifestSkillEntry,
  replacementRefused: boolean,
  dryRun: boolean,
): Promise<{ removed: string[]; retired: RetiredSkill | null }> {
  const path = join(sourceRoot, name);
  const outcome = (
    state: RetiredSkill['state'],
    left: RetiredSkill['left'] = [],
    removed: string[] = [],
  ) => ({
    removed,
    retired: {
      skill: name,
      replacedBy: REPLACED_BY.get(name) ?? null,
      path,
      state: replacementRefused ? ('replacement-refused' as const) : state,
      left,
    },
  });

  const stat = await lstatOrNull(path);
  const tracked = new Map(Object.entries(entry.source));
  if (!stat || (tracked.size === 0 && !(await lstatOrNull(join(path, 'SKILL.md'))))) {
    entry.source = {};
    return { removed: [], retired: null };
  }
  if (tracked.size === 0) return outcome('untracked');
  // What is behind a link is not ours to delete.
  if (!stat.isDirectory()) return outcome('not-a-folder');

  const files = await collectFiles(path);
  const unedited: string[] = [];
  const left: RetiredSkill['left'] = [];
  let isChanged = false;
  for (const { relPath, isLink } of files) {
    const recorded = tracked.get(relPath);
    if (recorded && !isLink && sha256(await fs.readFile(join(path, relPath))) === recorded.sha256) {
      unedited.push(relPath);
      continue;
    }
    if (recorded) isChanged = true;
    const reason = recorded ? 'edited' : 'not installed by condash';
    left.push({ relPath, reason: isLink ? 'a link' : reason });
  }

  if (isChanged || replacementRefused) {
    const onDisk = new Set(files.map((file) => file.relPath));
    for (const relPath of tracked.keys()) if (!onDisk.has(relPath)) delete entry.source[relPath];
    left.push(...unedited.map((relPath) => ({ relPath, reason: 'not edited' })));
    return outcome('edited', left);
  }

  entry.source = {};
  if (!dryRun) for (const relPath of unedited) await fs.rm(join(path, relPath));
  if (left.length > 0) return outcome('added-files', left, unedited);
  if (!dryRun) await fs.rm(path, { recursive: true });
  return outcome('removed', left, unedited);
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  return fs.lstat(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  });
}

/** Every file under `dir`, recursively, as `/`-joined relative paths. Follows no link. */
async function collectFiles(dir: string): Promise<{ relPath: string; isLink: boolean }[]> {
  const out: { relPath: string; isLink: boolean }[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const next = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(next, rel);
      else out.push({ relPath: rel, isLink: entry.isSymbolicLink() });
    }
  }
  await walk(dir, '');
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function recordFileOutcome(report: InstallReport, outcome: FileInstallOutcome): void {
  const ref = { path: outcome.path, region: outcome.region };
  if (outcome.diff !== undefined && report.diffs) {
    report.diffs.push({ kind: 'file', label: outcome.path, diff: outcome.diff });
  }
  switch (outcome.state) {
    case 'copied':
      report.files.copied.push(ref);
      break;
    case 'updated':
      report.files.updated.push(ref);
      break;
    case 'unchanged':
      report.files.unchanged.push(ref);
      break;
    case 'forced':
      report.files.forced.push(ref);
      break;
    case 'refused':
      report.files.refused.push({ ...ref, reason: outcome.reason ?? 'refused' });
      break;
    case 'untracked':
      report.files.untracked.push({ ...ref, reason: outcome.reason ?? 'untracked' });
      break;
    case 'source-missing':
      // Surfaced via the manifest walk so the row carries shippedVersion.
      break;
  }
}

function formatRetired(retired: RetiredSkill, dryRun: boolean): string[] {
  const { skill, replacedBy, path, state } = retired;
  const left = retired.left.map((file) => `  · ${file.relPath}  (${file.reason})`);
  const intro = `/${skill} is no longer shipped${replacedBy ? `; /${replacedBy} replaces it` : ''}.`;
  switch (state) {
    case 'removed':
      return [`${intro} Folder ${dryRun ? 'that would be removed' : 'removed'}: ${path}`];
    case 'edited':
      return [
        `${intro} You changed it, so all its files stay in ${path}:`,
        ...left,
        '  Agents can still read it. Copy what you want to keep into a skill of your own,',
        '  under another name, then delete the folder.',
      ];
    case 'added-files':
      return [
        `${intro} Left in ${path}:`,
        ...left,
        '  Delete the folder when you no longer need these files.',
      ];
    case 'replacement-refused':
      return [
        `${intro} But /${replacedBy} was refused, so /${skill} stays in ${path}.`,
        `  If /${replacedBy} is a skill of your own, rename it, then install again.`,
        '  --force would overwrite it.',
      ];
    case 'untracked':
      return [
        `${intro} condash has no record of installing ${path}, so it stays.`,
        '  Delete the folder if you did not change it.',
      ];
    case 'not-a-folder':
      return [`${intro} Left alone, because it is a link or a file: ${path}`];
  }
}

function formatInstallHuman(report: InstallReport): string {
  const lines: string[] = [];
  lines.push(`Source-of-truth: ${report.destination}`);
  if (report.copied.length > 0) {
    lines.push(`Sources copied (${report.copied.length}):`);
    for (const f of report.copied) lines.push(`  + ${f.skill}/${f.relPath}`);
  }
  if (report.updated.length > 0) {
    lines.push(`Sources updated (${report.updated.length}):`);
    for (const f of report.updated) lines.push(`  ↻ ${f.skill}/${f.relPath}`);
  }
  if (report.removed.length > 0) {
    const verb = report.dryRun ? 'that would be removed' : 'removed';
    lines.push(`Sources ${verb}, no longer shipped (${report.removed.length}):`);
    for (const f of report.removed) lines.push(`  − ${f.skill}/${f.relPath}`);
  }
  if (report.unchanged.length > 0) {
    lines.push(`Sources unchanged: ${report.unchanged.length}`);
  }
  if (report.forced.length > 0) {
    lines.push(`Sources forced (${report.forced.length}):`);
    for (const f of report.forced) lines.push(`  ! ${f.skill}/${f.relPath}`);
  }
  if (report.refused.length > 0) {
    lines.push(`Sources refused (${report.refused.length}):`);
    for (const f of report.refused) {
      lines.push(`  × ${f.skill}/${f.relPath}  (${f.reason})`);
    }
  }
  if (report.newer && report.newer.left.length > 0) {
    lines.push(
      `Left as condash ${report.newer.installed} installed (${report.newer.left.length}):`,
    );
    for (const path of report.newer.left) lines.push(`  · ${path}`);
  }
  if (report.newer && report.newer.edited.length > 0) {
    lines.push(
      `Edited, and not shipped by condash ${report.newer.running} (${report.newer.edited.length}):`,
    );
    for (const path of report.newer.edited) lines.push(`  · ${path}`);
  }
  if (report.files.copied.length > 0) {
    lines.push(`Files copied (${report.files.copied.length}):`);
    for (const f of report.files.copied) lines.push(`  + ${f.path}  (${f.region})`);
  }
  if (report.files.updated.length > 0) {
    lines.push(`Files updated (${report.files.updated.length}):`);
    for (const f of report.files.updated) lines.push(`  ↻ ${f.path}  (${f.region})`);
  }
  if (report.files.unchanged.length > 0) {
    lines.push(`Files unchanged: ${report.files.unchanged.length}`);
  }
  if (report.files.forced.length > 0) {
    lines.push(`Files forced (${report.files.forced.length}):`);
    for (const f of report.files.forced) lines.push(`  ! ${f.path}  (${f.region})`);
  }
  if (report.files.refused.length > 0) {
    lines.push(`Files refused (${report.files.refused.length}):`);
    for (const f of report.files.refused) {
      lines.push(`  × ${f.path}  (${f.reason})`);
    }
  }
  if (report.files.untracked.length > 0) {
    lines.push(`Files left alone (${report.files.untracked.length}):`);
    for (const f of report.files.untracked) {
      lines.push(`  · ${f.path}  (${f.reason})`);
    }
  }
  if (report.agentsMd && report.agentsMd.state !== 'unchanged') {
    lines.push(`AGENTS.md (${report.agentsMd.state}): ${report.agentsMd.path}`);
  }
  const waiting = report.sourceMissing.filter((f) => f.heldBack);
  if (waiting.length > 0) {
    lines.push(
      `No longer shipped, left on disk because a file of the same skill was refused (${waiting.length}):`,
    );
    for (const f of waiting) {
      lines.push(`  ⊘ ${f.skill}/${f.relPath}  (last shipped ${f.shippedVersion})`);
    }
  }
  for (const retired of report.retired) lines.push(...formatRetired(retired, report.dryRun));
  const retiredNames = new Set(report.retired.map((retired) => retired.skill));
  const untrackable = report.sourceMissing.filter((f) => !f.heldBack && !retiredNames.has(f.skill));
  if (untrackable.length > 0 || report.files.sourceMissing.length > 0) {
    const total = untrackable.length + report.files.sourceMissing.length;
    lines.push(
      `No longer shipped, left on disk (${total}, run with --prune to stop tracking them):`,
    );
    for (const f of untrackable) {
      lines.push(`  ⊘ ${f.skill}/${f.relPath}  (last shipped ${f.shippedVersion})`);
    }
    for (const f of report.files.sourceMissing) {
      lines.push(`  ⊘ ${f.path}  (last shipped ${f.shippedVersion})`);
    }
  }
  if (report.pruned) {
    const total = report.pruned.skills.length + report.pruned.files.length;
    if (total > 0) {
      lines.push(`Pruned (${total}):`);
      for (const f of report.pruned.skills) {
        lines.push(`  − ${f.skill}/${f.relPath}  (last shipped ${f.shippedVersion})`);
      }
      for (const f of report.pruned.files) {
        lines.push(`  − ${f.path}  (last shipped ${f.shippedVersion})`);
      }
    }
  }
  if (report.diffs && report.diffs.length > 0) {
    for (const d of report.diffs) {
      lines.push('');
      lines.push(`--- diff: ${d.label}`);
      lines.push(d.diff);
    }
  }
  return lines.join('\n') + '\n';
}
