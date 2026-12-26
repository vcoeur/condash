/**
 * Aggregate sync state of the condash-shipped skills for one conception —
 * backs the status-bar shipped-skills indicator.
 *
 * The per-file classification mirrors `condash skills status`
 * (`cli/commands/skills-status.ts`), but this is a compact aggregate for the
 * indicator (how many files need installing) rather than the full per-file
 * report, and it resolves the shipped source from the caller (the main process
 * passes `app.getAppPath()`-derived path) instead of the CLI's `__dirname`
 * lookup. It is a pure fs read: no manifest mutation, no install.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { planAgentsMd } from '../cli/commands/files';
import { isSharedThroughGit } from '../cli/commands/install-shared';
import type { SkillsSyncStatus } from '../shared/types';
import { findNewerSkills } from '../shared/shipped-version';
import { isIgnoredSourceArtifact } from '../shared/source-artifacts';

/** Minimal slice of `.condash-skills.json` we read: per-file installed sha. */
interface ShippedManifest {
  skills?: Record<string, { source?: Record<string, { sha256?: string }> }>;
}

interface ShippedSkillDir {
  name: string;
  /** Absolute source directory of this shipped skill. */
  dir: string;
  /** Files relative to `dir`, recursively (hidden + ignored artifacts skipped). */
  files: string[];
}

/**
 * Compute the aggregate shipped-skills sync state for one conception.
 *
 * `shippedRoot` is the running condash's bundled skill source
 * (`<appPath>/conception-template/.agents/skills`); `dest` is the conception
 * root. For every shipped file the on-disk copy under `<dest>/.agents/skills`
 * is compared against the shipped bytes and the install manifest
 * (`<dest>/.agents/.condash-skills.json`):
 *
 *   - absent on disk                          → needs install (missing)
 *   - on disk === shipped                     → in sync
 *   - differs, but on disk === manifest sha   → needs install (outdated: condash
 *                                               shipped a newer version)
 *   - differs from both                       → edited (local change; informational)
 *
 * When a newer condash installed the skills, an outdated file needs an update of
 * condash, not an install: `newer` says so instead. A missing one still counts,
 * unless git shares it: `skills install` would then not write it. `newer` also
 * speaks for the head of `AGENTS.md`, which names its own version.
 *
 * A missing shipped source, an unreadable dest, or a malformed manifest all
 * degrade to a not-installed / zeroed result rather than throwing.
 */
export async function getSkillsSyncStatus(
  shippedRoot: string,
  dest: string,
  runningVersion: string,
): Promise<SkillsSyncStatus> {
  const installedRoot = join(dest, '.agents', 'skills');
  const manifest = await readManifest(join(dest, '.agents', '.condash-skills.json'));
  const skills = await listShippedSkills(shippedRoot);

  let shippedTotal = 0;
  let outdated = 0;
  const missing: string[] = [];
  let edited = 0;
  let anyOnDisk = false;

  for (const skill of skills) {
    for (const rel of skill.files) {
      shippedTotal += 1;
      const [shippedSha, diskSha] = await Promise.all([
        sha256OfFile(join(skill.dir, rel)),
        sha256OfFile(join(installedRoot, skill.name, rel)),
      ]);
      if (diskSha === null) {
        missing.push(join('.agents', 'skills', skill.name, rel));
        continue;
      }
      anyOnDisk = true;
      if (shippedSha !== null && diskSha === shippedSha) continue; // unchanged
      const manifestSha = manifest?.skills?.[skill.name]?.source?.[rel]?.sha256 ?? null;
      if (manifestSha !== null && diskSha === manifestSha) {
        outdated += 1; // installed matches the manifest, shipped moved on
      } else {
        edited += 1; // locally modified (install would overwrite)
      }
    }
  }

  const installed = anyOnDisk || manifest !== null;
  const areNewer = findNewerSkills(manifest, runningVersion) !== null;
  let needsInstall = areNewer ? 0 : outdated;
  for (const path of missing) {
    if (!areNewer || !(await isSharedThroughGit(dest, path))) needsInstall += 1;
  }
  const agentsMd = await planAgentsMd(dest, runningVersion, join(shippedRoot, '..', '..')).catch(
    () => null,
  );
  const newer = findNewerSkills(manifest, runningVersion, agentsMd?.replacedVersion);
  return {
    newer,
    installed,
    shippedTotal,
    needsInstall,
    edited,
    synced: installed && needsInstall === 0 && newer === null,
  };
}

async function listShippedSkills(root: string): Promise<ShippedSkillDir[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ShippedSkillDir[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = join(root, entry.name);
    out.push({ name: entry.name, dir, files: await collectFilesRelative(dir) });
  }
  return out;
}

/** Recursive relative file list under `dir`, skipping hidden entries and the
 *  ignored source artifacts (`.DS_Store`, etc.) — matching what
 *  `condash skills install` lays down. */
async function collectFilesRelative(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || isIgnoredSourceArtifact(entry.name)) continue;
      const next = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(next, rel);
      else if (entry.isFile()) out.push(rel);
    }
  }
  await walk(dir, '');
  return out;
}

async function readManifest(path: string): Promise<ShippedManifest | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as ShippedManifest) : null;
  } catch {
    return null;
  }
}

async function sha256OfFile(path: string): Promise<string | null> {
  // Memo on (mtimeMs, size) — the same staleness contract as the v4.65.3
  // settings-read memo (settings.ts). The status bar polls this aggregate
  // every 20 s, and the previous unconditional read + sha256 of every shipped
  // and installed skill file cost ~100 ms of main-process work per tick while
  // idle; an unchanged file now costs one `fs.stat`. Any real edit moves the
  // mtime or the size, so the hash recomputes; a missing file drops its entry.
  let stat;
  try {
    stat = await fs.stat(path);
  } catch {
    shaMemo.delete(path);
    return null;
  }
  const memo = shaMemo.get(path);
  if (memo && memo.mtimeMs === stat.mtimeMs && memo.size === stat.size) return memo.sha;
  try {
    const sha = createHash('sha256')
      .update(await fs.readFile(path))
      .digest('hex');
    shaMemo.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, sha });
    return sha;
  } catch {
    // TOCTOU: the file may have been removed between stat and read.
    shaMemo.delete(path);
    return null;
  }
}

interface ShaMemoEntry {
  mtimeMs: number;
  size: number;
  sha: string;
}
// Keyed by absolute path, so shipped and installed copies never collide and a
// conception switch needs no flush. Bounded by the number of skill files seen
// this session — small.
const shaMemo = new Map<string, ShaMemoEntry>();

/** Drop every memoised hash. Exported for tests. */
export function clearSkillsSyncHashMemo(): void {
  shaMemo.clear();
}
