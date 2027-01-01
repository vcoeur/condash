import { ipcMain } from 'electron';
import { existsSync, promises as fsp } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseHeader } from '../../shared/header';
import { MAX_EXPORT_CHARACTERS } from '../../shared/html-note/export/limits';
import {
  applyStarredSlug,
  compareByStatusThenSlug,
  normaliseStarredSlugs,
  pruneStarredSlugs,
} from '../../shared/projects';
import type {
  NextChangeResult,
  NextFields,
  NoteSaveOutcome,
  Project,
  ProjectCreateInput,
  ProjectCreateResult,
  StepMarker,
} from '../../shared/types';
import { condashSettingsPath } from '../condash-dir';
import { migrateLegacyConfig } from '../condash-dir-migrate';
import { createProjectCore } from '../create-project';
import { touchDirtyMarker } from '../dirty';
import { getEffectiveConceptionConfig, mutateConceptionConfig } from '../effective-config';
import {
  createProjectEntry,
  listProjectFiles,
  requireCreatableName,
  resolveCreateParent,
} from '../files';
import {
  addStep,
  changeNext,
  editStepText,
  saveNote,
  toggleStep,
  transitionStatus,
  writeNote,
} from '../mutate';
import { createConflictCopy, createProjectNote, readNote } from '../note';
import { keepReplacedText } from '../replaced-text';
import { userDataDir } from '../user-data-dir';
import { giveUpWrites, writeWanted } from '../wanted-writes';
import { parseReadmeCached } from '../parse-cache';
import { readProjectForExport, readProjectImage } from '../project-export';
import { getProjectForgeLink } from '../project-forge-link';
import { locatePath, requirePathUnder } from '../path-bounds';
import { partitionScopesAndReport } from '../scope-partition-migrate';
import { readSettings, readSettingsText, settingsPath } from '../settings';
import { findProjectReadmes } from '../walk';
import { checkBranchState } from '../worktree-ops';
import {
  requireConception,
  requireMainWindowSender,
  requireNonEmptyString,
  requireOptionalStringArray,
  requireRecord,
  requireString,
  requireStringArray,
  withConception,
} from './utils';

/**
 * Defence-in-depth: every IPC handler that accepts a `path` from the
 * renderer and reads or writes the filesystem at that path runs through
 * here first. Realpathed bound check against the current conception
 * root via shared/path-bounds.
 *
 * @returns The real path: where a symbolic link leads.
 */
async function assertUnderConception(path: string): Promise<string> {
  const { lastConceptionPath: conceptionPath } = await readSettings();
  if (!conceptionPath) {
    throw new Error('no conception path is set');
  }
  return requirePathUnder(path, conceptionPath);
}

/**
 * What to check in place of `path` before a write: itself, or the nearest folder that
 * exists when it is the settings file of the conception, which the first save creates. What
 * an older file holds is moved there first, as when the conception opens.
 */
async function prepareSettingsWrite(path: string): Promise<string> {
  const { lastConceptionPath: root } = await readSettings();
  if (!root || resolve(path) !== resolve(condashSettingsPath(root))) return path;
  const { migrated } = await migrateLegacyConfig(root);
  if (migrated) await partitionScopesAndReport(root);
  return [path, dirname(path)].find((candidate) => existsSync(candidate)) ?? root;
}

function requireNextFields(channel: string, value: unknown): NextFields {
  const { next, nextReason, nextBlockedBy } = requireRecord(channel, value);
  return {
    next: next === null ? null : requireString(channel, next),
    nextReason: nextReason === null ? null : requireString(channel, nextReason),
    nextBlockedBy: requireOptionalStringArray(channel, nextBlockedBy) ?? [],
  };
}

/**
 * Feed `resolveCreateParent` (files.ts — where the whole bound lives and is
 * unit-tested) the conception's `projects/` root. The create verbs get a
 * tighter bound than the read-side `assertUnderConception`: only a real item
 * directory (`<month>/<dated-slug>`) may be created into.
 */
async function createParentFromSettings(projectPath: string, dirRelPath: string): Promise<string> {
  const { lastConceptionPath: conceptionPath } = await readSettings();
  if (!conceptionPath) throw new Error('no conception path is set');
  return resolveCreateParent(projectPath, dirRelPath, join(conceptionPath, 'projects'));
}

/**
 * Slim a parsed project for the resident list: drop the unbounded `timeline[]`
 * (it grows with a project's age — G1) while keeping the precomputed
 * `lastActivity` scalar the card needs. The preview lazy-fetches the full
 * project (with `timeline`) via `getProject`. Returns the cached object
 * untouched when there's nothing to trim; otherwise a shallow copy so the
 * parse-cache entry keeps its full timeline.
 */
function toListProjection(project: Project): Project {
  if (project.timeline.length === 0) return project;
  return { ...project, timeline: [] };
}

async function listProjects(): Promise<Project[]> {
  const { lastConceptionPath: conceptionPath } = await readSettings();
  if (!conceptionPath) return [];

  const readmes = await findProjectReadmes(conceptionPath);
  // parseReadmeCached memoises on path + mtime, so a reload with no file changes
  // re-parses nothing — the R2 fix for the whole-tree re-parse on every reload.
  const projects = (await Promise.all(readmes.map(parseReadmeCached))).map(toListProjection);

  return projects.sort(compareByStatusThenSlug);
}

async function getProject(path: string): Promise<Project | null> {
  try {
    return await parseReadmeCached(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

async function readBranchFromReadme(readmePath: string): Promise<string | null> {
  try {
    const raw = await fsp.readFile(readmePath, 'utf8');
    return parseHeader(raw).branch;
  } catch {
    return null;
  }
}

function buildBranchWarning(
  branch: string,
  lingeringWorktrees: { expectedWorktree: string }[],
  lingeringBranches: { name: string }[],
): string {
  const parts: string[] = [];
  if (lingeringWorktrees.length > 0) {
    const paths = lingeringWorktrees.map((r) => r.expectedWorktree).join(', ');
    parts.push(`worktree(s) still on disk at ${paths}`);
  }
  if (lingeringBranches.length > 0) {
    const repos = lingeringBranches.map((r) => r.name).join(', ');
    parts.push(`local branch '${branch}' still exists in ${repos}`);
  }
  return `${parts.join('; ')} — run \`condash worktrees remove ${branch}\` then \`git branch -d ${branch}\` to clean up.`;
}

/**
 * Wire IPC verbs covering project enumeration, README parsing, step
 * mutations, status transitions, project creation, note read/write, and
 * raw settings.json access (settings.read/writeRaw target a project-style
 * note path so they live with the rest of the note plumbing).
 */
export function registerProjectsIpc(): void {
  ipcMain.handle('getProjectForgeLink', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString(path, 'path');
    const { lastConceptionPath } = await readSettings();
    if (!lastConceptionPath) return null;
    return getProjectForgeLink(lastConceptionPath, path);
  });

  ipcMain.handle('listProjects', (event) => {
    requireMainWindowSender(event);
    return listProjects();
  });

  ipcMain.handle('getProject', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('getProject', path);
    // Renamed or deleted since the page heard of it.
    const { lastConceptionPath } = await readSettings();
    if (lastConceptionPath && (await locatePath(path, lastConceptionPath)) === 'missing') {
      return null;
    }
    await assertUnderConception(path);
    return getProject(path);
  });

  ipcMain.handle(
    'toggleStep',
    async (
      event,
      path: string,
      lineIndex: number,
      expectedMarker: StepMarker,
      newMarker: StepMarker,
    ) => {
      requireMainWindowSender(event);
      // Not awaited here: two quick clicks must enter the file's queue in order.
      return toggleStep(path, lineIndex, expectedMarker, newMarker, assertUnderConception);
    },
  );

  ipcMain.handle(
    'editStepText',
    async (event, path: string, lineIndex: number, expectedText: string, newText: string) => {
      requireMainWindowSender(event);
      await assertUnderConception(path);
      return editStepText(path, lineIndex, expectedText, newText);
    },
  );

  ipcMain.handle('addStep', async (event, path: string, text: string) => {
    requireMainWindowSender(event);
    await assertUnderConception(path);
    return addStep(path, text);
  });

  ipcMain.handle('listProjectFiles', async (event, path: string) => {
    requireMainWindowSender(event);
    await assertUnderConception(path);
    return listProjectFiles(path);
  });

  ipcMain.handle('readProjectForExport', async (event, path: string) => {
    requireMainWindowSender(event);
    requireNonEmptyString('readProjectForExport', path);
    return requireConception((conceptionPath) =>
      readProjectForExport(dirname(path), conceptionPath),
    );
  });

  ipcMain.handle(
    'readProjectImage',
    async (event, path: string, imagePath: string, room: number) => {
      requireMainWindowSender(event);
      requireNonEmptyString('readProjectImage', path);
      requireNonEmptyString('readProjectImage', imagePath);
      if (!Number.isFinite(room)) throw new Error('readProjectImage: expected a number');
      const roomForOne = Math.min(room, MAX_EXPORT_CHARACTERS);
      return requireConception((conceptionPath) =>
        readProjectImage(dirname(path), imagePath, conceptionPath, roomForOne),
      );
    },
  );

  ipcMain.handle(
    'setStatus',
    async (event, path: string, newStatus: string, opts?: { summary?: string }) => {
      requireMainWindowSender(event);
      // Bound at the IPC layer like every sibling path-accepting handler —
      // setStatus previously skipped this, the lone gap D1-4 flagged.
      await assertUnderConception(path);
      const result = await transitionStatus(path, newStatus, opts);
      // Touch the dirty marker so a follow-up `condash projects index` is
      // surfaced. Best-effort: if the conception path isn't set we just
      // skip it — the in-memory list rebuild still happens via the watcher.
      const { lastConceptionPath: conceptionPath } = await readSettings();
      if (conceptionPath) {
        await touchDirtyMarker(conceptionPath, 'projects').catch((err) => {
          console.error('[setStatus] touchDirtyMarker failed', err);
        });
        // On close (done-edge: prev !== done, new === done), surface any
        // leftover-branch warnings so the GUI can toast them — silently
        // swallowing the miss let the same broken cleanup ship twice in
        // April. Keep the call best-effort so a failed probe never blocks
        // the close itself.
        if (result.timelineAppended && /^- .* — Closed/.test(result.timelineAppended)) {
          const branch = await readBranchFromReadme(path);
          if (branch) {
            try {
              const state = await checkBranchState(conceptionPath, branch);
              const lingeringWorktrees = state.repos.filter((r) => r.worktreeExists);
              const lingeringBranches = state.repos.filter((r) => r.localBranchExists);
              if (lingeringWorktrees.length > 0 || lingeringBranches.length > 0) {
                result.branchWarning = buildBranchWarning(
                  branch,
                  lingeringWorktrees,
                  lingeringBranches,
                );
              }
            } catch {
              // Best-effort probe — never block the close on its own failure.
            }
          }
        }
      }
      return result;
    },
  );

  ipcMain.handle(
    'setNext',
    async (event, path: unknown, fields: unknown, expected: unknown): Promise<NextChangeResult> => {
      requireMainWindowSender(event);
      const readmePath = requireNonEmptyString('setNext', path);
      const wanted = requireNextFields('setNext', fields);
      const seen = requireNextFields('setNext', expected);
      await assertUnderConception(readmePath);
      return requireConception(async (conceptionPath) => {
        const result = await changeNext(conceptionPath, readmePath, wanted, seen);
        if (result.outcome === 'saved') {
          await touchDirtyMarker(conceptionPath, 'projects').catch((err) => {
            console.error('[setNext] touchDirtyMarker failed', err);
          });
        }
        return result;
      });
    },
  );

  ipcMain.handle(
    'createProject',
    async (event, input: ProjectCreateInput): Promise<ProjectCreateResult> => {
      requireMainWindowSender(event);
      // Shape-guard the payload first — a null / non-object input would
      // otherwise die on field access with a bare TypeError instead of the
      // uniform `<channel>: expected an object` decoder error every other
      // handler emits (utils.ts).
      requireRecord('createProject', input);
      const { lastConceptionPath: conceptionPath } = await readSettings();
      if (!conceptionPath) throw new Error('No conception path set');
      const result = await createProjectCore(conceptionPath, {
        kind: input.kind,
        slug: input.slug,
        title: input.title,
        // Apps stays empty for the GUI quick-create form; users fill it in
        // by editing the README or via the popup.
        apps: [],
        branch: null,
        base: null,
        // The renderer asked for status `now | review | later | backlog`.
        // createProjectCore writes it into the YAML directly — no post-flip
        // via transitionStatus needed, since none of the four edges
        // transitionStatus's done-edge logic.
        status: input.status,
        severity: input.severity ?? null,
        severityImpact: input.severityImpact ?? null,
        environment: input.environment ?? null,
      });
      return {
        slug: result.slug,
        path: result.path,
        relPath: result.relPath,
        readme: result.readme,
      };
    },
  );

  ipcMain.handle('readNote', async (event, path: string) => {
    requireMainWindowSender(event);
    await assertUnderConception(path);
    return readNote(path);
  });

  ipcMain.handle(
    'writeNote',
    async (event, path: string, expectedContent: string, newContent: string) => {
      requireMainWindowSender(event);
      await assertUnderConception(await prepareSettingsWrite(path));
      return writeNote(path, expectedContent, newContent);
    },
  );

  ipcMain.handle(
    'saveNote',
    async (
      event,
      path: unknown,
      expectedContent: unknown,
      newContent: unknown,
    ): Promise<NoteSaveOutcome> => {
      requireMainWindowSender(event);
      const notePath = requireNonEmptyString('saveNote', path);
      const expected = requireString('saveNote', expectedContent);
      const next = requireString('saveNote', newContent);
      return writeWanted(notePath, next, async (isWanted) => {
        const { lastConceptionPath } = await readSettings();
        if (lastConceptionPath && (await locatePath(notePath, lastConceptionPath)) === 'missing') {
          return 'missing';
        }
        // To the real path: a rename over a link would put a file in its place.
        return saveNote(await assertUnderConception(notePath), expected, next, isWanted);
      });
    },
  );

  ipcMain.handle('createConflictCopy', async (event, path: unknown, content: unknown) => {
    requireMainWindowSender(event);
    const notePath = requireNonEmptyString('createConflictCopy', path);
    const text = requireString('createConflictCopy', content);
    return writeWanted(notePath, text, async (isWanted) => {
      // The note itself may be gone.
      await assertUnderConception(dirname(notePath));
      return createConflictCopy(notePath, text, isWanted);
    });
  });

  // The note only gives its name: its folder may be gone.
  ipcMain.handle('keepReplacedText', async (event, path: unknown, content: unknown) => {
    requireMainWindowSender(event);
    const notePath = requireNonEmptyString('keepReplacedText', path);
    const text = requireString('keepReplacedText', content);
    return keepReplacedText(join(userDataDir(), 'replaced-notes'), notePath, text);
  });

  ipcMain.handle('giveUpNoteSave', (event, path: unknown) => {
    requireMainWindowSender(event);
    giveUpWrites(requireNonEmptyString('giveUpNoteSave', path));
  });

  // Raw read of the per-machine `settings.json`. Used by the Settings modal
  // to compute inheritance badges (compare global vs. condash.json values)
  // and to drive the Global-tab editor through the same patchConfig flow it
  // uses for condash.json. Returns `''` when the file doesn't exist yet —
  // the modal treats that as "fresh defaults" and creates the file on first
  // save.
  ipcMain.handle('getGlobalSettingsRaw', async (event) => {
    requireMainWindowSender(event);
    return readSettingsText();
  });

  // Atomic CAS write to settings.json. Canonicalises through
  // `globalSettingsSchema` (handled by `writeNote`'s basename dispatch).
  // Returns the bytes actually written so the caller can keep its CAS
  // baseline aligned with disk after Zod re-orders keys.
  ipcMain.handle(
    'writeGlobalSettings',
    async (event, expectedContent: string, newContent: string) => {
      requireMainWindowSender(event);
      return writeNote(settingsPath(), expectedContent, newContent);
    },
  );

  // Projects-pane star flag. Both sides target the conception-owned
  // `starredProjects` list in `<conception>/.condash/settings.json` —
  // `starredProjects` is a conception-scoped key
  // (`SCOPE_OF.starredProjects === 'conception'`), so it must never land in the
  // per-machine global `settings.json`. Deliberately NOT a README field: the
  // sweeper commits every settled README change, and starring is transient
  // attention, not project history.
  ipcMain.handle('getStarredProjects', (event) => {
    requireMainWindowSender(event);
    return withConception(async (conceptionPath) => {
      const config = await getEffectiveConceptionConfig(conceptionPath);
      return normaliseStarredSlugs(config.starredProjects);
    }, []);
  });

  // Drop the stars of items that are done. A star pins a live item to the top
  // of its section, so it has no meaning past the close — and the caller hands
  // over the done slugs rather than this handler deriving them, because the
  // pane already holds the parsed project list. Deriving them here would walk
  // and parse the whole tree a second time, racing the projects store's own
  // load on boot and doubling exactly the cost `parseReadmeCached` exists to
  // remove. One write for the whole batch, not one per slug.
  ipcMain.handle('pruneStarredProjects', async (event, doneSlugs: unknown) => {
    requireMainWindowSender(event);
    const slugs = requireStringArray('pruneStarredProjects', doneSlugs);
    // `requireStringArray` checks the container, not the elements — the one
    // other caller re-checks the same way rather than trusting it.
    for (const slug of slugs) {
      if (typeof slug !== 'string') {
        throw new Error('pruneStarredProjects: expected an array of strings');
      }
    }
    return withConception(async (conceptionPath) => {
      const config = await getEffectiveConceptionConfig(conceptionPath);
      const current = normaliseStarredSlugs(config.starredProjects);
      // Nothing to remove — return without a write. `mutateConceptionConfig`
      // always rewrites the file, and a pointless rewrite bumps the mtime and
      // fans a `config` watcher event out to four unrelated reloads. This read
      // is outside the file queue, so a `setProjectStar` landing between it and
      // the decision leaves that star in place; it can only under-prune, and
      // the caller's next list change reconciles it.
      if (pruneStarredSlugs(current, slugs).length === current.length) return current;
      let next: string[] = [];
      await mutateConceptionConfig(conceptionPath, (draft) => {
        next = pruneStarredSlugs(draft.starredProjects, slugs);
        // Drop the key entirely once nothing is starred, matching
        // `setProjectStar` — an untouched conception keeps no empty scaffolding.
        if (next.length > 0) draft.starredProjects = next;
        else delete draft.starredProjects;
      });
      return next;
    }, []);
  });

  ipcMain.handle('setProjectStar', async (event, slug: unknown, starred: unknown) => {
    requireMainWindowSender(event);
    const projectSlug = requireNonEmptyString('setProjectStar', slug);
    const isStarred = starred === true;
    return withConception(async (conceptionPath) => {
      let next: string[] = [];
      await mutateConceptionConfig(conceptionPath, (config) => {
        next = applyStarredSlug(config.starredProjects, projectSlug, isStarred);
        // Drop the key entirely once nothing is starred, so an untouched
        // conception's config file stays free of empty scaffolding.
        if (next.length > 0) config.starredProjects = next;
        else delete config.starredProjects;
      });
      return next;
    }, []);
  });

  ipcMain.handle('createProjectNote', async (event, projectPath: string, slug: string) => {
    requireMainWindowSender(event);
    await assertUnderConception(projectPath);
    return createProjectNote(projectPath, slug);
  });

  ipcMain.handle(
    'createProjectFile',
    async (event, projectPath: string, dirRelPath: string, name: string) => {
      requireMainWindowSender(event);
      requireNonEmptyString('createProjectFile', projectPath);
      requireString('createProjectFile', dirRelPath);
      requireNonEmptyString('createProjectFile', name);
      const cleanName = requireCreatableName(name);
      const parent = await createParentFromSettings(projectPath, dirRelPath);
      return createProjectEntry(parent, cleanName, 'file');
    },
  );

  ipcMain.handle(
    'createProjectDir',
    async (event, projectPath: string, dirRelPath: string, name: string) => {
      requireMainWindowSender(event);
      requireNonEmptyString('createProjectDir', projectPath);
      requireString('createProjectDir', dirRelPath);
      requireNonEmptyString('createProjectDir', name);
      const cleanName = requireCreatableName(name);
      const parent = await createParentFromSettings(projectPath, dirRelPath);
      return createProjectEntry(parent, cleanName, 'dir');
    },
  );
}
