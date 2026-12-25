import { existsSync, promises as fs } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { conceptionConfigCandidates } from '../main/condash-dir';
import { readSettings } from '../main/settings';
import { noConception } from './output';

export interface Resolved {
  path: string;
  source: 'flag' | 'env' | 'CLAUDE_PROJECT_DIR' | 'cwd-walk' | 'settings';
}

/**
 * Resolve the conception root for this invocation. Order:
 *   1. --conception <path> flag.
 *   2. $CONDASH_CONCEPTION_PATH env var (legacy $CONDASH_CONCEPTION still
 *      honoured — see the reconcile note in `src/main/settings.ts`).
 *   3. $CLAUDE_PROJECT_DIR — the env var skill hooks set when running on
 *      behalf of a /projects skill. Trusted only when the directory carries
 *      one of the recognised config files (so a stray export from a sibling
 *      project doesn't silently retarget us).
 *   4. Walk up from cwd looking for a recognised config file.
 *   5. Settings.json (the same file the Electron app writes when the user
 *      picks a folder via "Open conception directory").
 *   6. Throw NO_CONCEPTION (exit 5) listing every source we tried — the
 *      skill / shell can read the list and explain why nothing matched.
 *
 * "Recognised config files" are, in priority order:
 *   `.condash/settings.json` (canonical), `condash.json` (legacy),
 *   `configuration.json` (legacy²).
 */
export async function resolveConception(flagValue: string | undefined): Promise<Resolved> {
  const tried: string[] = [];

  if (flagValue) {
    const abs = absolutise(flagValue);
    const problem = await findConceptionProblem(abs);
    if (!problem) return { path: abs, source: 'flag' };
    tried.push(`--conception ${flagValue} (${problem})`);
    noConception(tried);
  }

  // `_PATH` is the canonical name (matches main/settings.ts); the
  // legacy `CONDASH_CONCEPTION` is still honoured so existing skill
  // hooks don't break, but new docs should reference `_PATH`.
  const envOverride = process.env.CONDASH_CONCEPTION_PATH ?? process.env.CONDASH_CONCEPTION;
  const envName = process.env.CONDASH_CONCEPTION_PATH
    ? 'CONDASH_CONCEPTION_PATH'
    : 'CONDASH_CONCEPTION';
  if (envOverride) {
    const abs = absolutise(envOverride);
    const problem = await findConceptionProblem(abs);
    if (!problem) return { path: abs, source: 'env' };
    tried.push(`$${envName}=${envOverride} (${problem})`);
    noConception(tried);
  }

  const skillDir = process.env.CLAUDE_PROJECT_DIR;
  if (skillDir) {
    const abs = absolutise(skillDir);
    const problem = await findConceptionProblem(abs);
    if (!problem) return { path: abs, source: 'CLAUDE_PROJECT_DIR' };
    tried.push(`$CLAUDE_PROJECT_DIR=${skillDir} (${problem})`);
  }

  const { found, withoutProjects } = await walkUpForConception(process.cwd());
  if (found) return { path: found, source: 'cwd-walk' };
  const walkProblem = withoutProjects
    ? `${withoutProjects}: ${NO_PROJECTS_FOLDER}`
    : 'no recognised config file found';
  tried.push(`cwd-walk from ${process.cwd()} (${walkProblem})`);

  const settings = await readSettings();
  if (settings.lastConceptionPath) {
    const problem = await findConceptionProblem(settings.lastConceptionPath);
    if (!problem) return { path: settings.lastConceptionPath, source: 'settings' };
    tried.push(`settings.lastConceptionPath=${settings.lastConceptionPath} (${problem})`);
  } else {
    tried.push('settings.lastConceptionPath is unset');
  }

  noConception(tried);
}

const NO_CONFIG_FILE = 'no recognised config file';
const NO_PROJECTS_FOLDER = 'it has a config file, but no projects/ folder';

/** What `path` lacks to be a conception, in words for the user; null when it is one. */
async function findConceptionProblem(path: string): Promise<string | null> {
  if (!(await isDirectory(path))) return NO_CONFIG_FILE;
  // Both a config file and a `projects/` directory are required: any folder
  // with a stray config file (e.g. a webpack/babel config in an unrelated
  // repo) used to silently retarget the CLI. Any of the recognised config
  // candidates (`.condash/settings.json` canonical, then the legacy names)
  // satisfies the marker.
  if (!conceptionConfigCandidates(path).some((candidate) => existsSync(candidate))) {
    return NO_CONFIG_FILE;
  }
  return (await isDirectory(`${path}/projects`)) ? null : NO_PROJECTS_FOLDER;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// Defensive cap: walking up from a deeply nested directory inside a
// container or pathological symlink loop used to spin until cwd hit `/`.
// Sixteen levels covers every realistic project layout we ship and keeps
// the worst case bounded.
const MAX_WALK_UP_DEPTH = 16;

/** The nearest conception above `start`, or else the nearest folder that only lacks `projects/`. */
async function walkUpForConception(
  start: string,
): Promise<{ found: string | null; withoutProjects: string | null }> {
  let dir = absolutise(start);
  let withoutProjects: string | null = null;
  for (let depth = 0; depth < MAX_WALK_UP_DEPTH; depth++) {
    const problem = await findConceptionProblem(dir);
    if (!problem) return { found: dir, withoutProjects };
    if (problem === NO_PROJECTS_FOLDER) withoutProjects ??= dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { found: null, withoutProjects };
}

function absolutise(value: string): string {
  return isAbsolute(value) ? value : resolve(process.cwd(), value);
}
