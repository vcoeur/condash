import { promises as fs } from 'node:fs';
import { basename, dirname } from 'node:path';
import { WRITE_DRIFT_MARKER } from '../shared/ipc-channels';
import type { NoteSaveOutcome } from '../shared/types';
import { atomicWrite } from './atomic-write';
import { isConceptionSettingsPath } from './condash-dir';
import { withFileQueue } from './mutate-shared';
import {
  parseSettings,
  readSettings,
  readSettingsFile,
  settingsPath,
  withSettingsQueue,
  writeSettingsFile,
} from './settings';

/** The file no longer holds what the caller read: nothing was written. */
class WriteDriftError extends Error {
  constructor() {
    super(`${WRITE_DRIFT_MARKER}; reload before saving`);
  }
}

/**
 * {@link writeNote} for a caller that has an answer to a change by somebody else, which an
 * error could only tell by its message once it has gone through the IPC.
 *
 * @param isWanted Asked just before the text takes its place in the file.
 */
export async function saveNote(
  path: string,
  expectedContent: string,
  newContent: string,
  isWanted?: () => boolean,
): Promise<NoteSaveOutcome> {
  try {
    await writeNote(path, expectedContent, newContent, isWanted);
    return 'saved';
  } catch (error) {
    if (error instanceof WriteDriftError) return 'changed';
    throw error;
  }
}

/**
 * Generic drift-checked note writer plus the settings/config canonicalisation
 * branch. This is the one README/note writer that needs config-schema
 * knowledge — it dispatches `condash.json` / `settings.json` saves through the
 * zod canonicalisers so the bytes that hit disk are schema-canonical. Keeping
 * it out of the step/status mutators leaves those free of the config layer.
 */
export async function writeNote(
  path: string,
  expectedContent: string,
  newContent: string,
  isWanted: () => boolean = () => true,
): Promise<string> {
  const baseName = basename(path);
  // The global per-machine settings.json is matched by its EXACT path, never by
  // basename — so an in-tree note that merely shares the name (an exported
  // sample, another tool's `settings.json`) saves as a plain note instead of
  // being canonicalised against — and rejected by — the global schema (B4).
  const isGlobalSettings = path === settingsPath();
  // The canonical conception config lives at `<conception>/.condash/settings.json`
  // of the ACTIVE conception — matched by directory layout AND by sitting under
  // the configured conception root, so a sample/exported `.condash/settings.json`
  // elsewhere in the tree saves as a plain note instead of being canonicalised
  // against — and rejected by — the conception schema. The two legacy names at
  // the conception root (`condash.json`, `configuration.json`) are still
  // recognised — keeps `condash config set` working against an unmigrated file
  // — but ONLY when the file sits directly at the conception root, for the same
  // reason (which would either throw a baffling `Unrecognized key` or silently
  // reformat it — B4).
  const isCanonicalConceptionConfig =
    isConceptionSettingsPath(path) && (await isAtConceptionRoot(dirname(path)));
  const isConceptionConfig =
    isCanonicalConceptionConfig ||
    ((baseName === 'condash.json' || baseName === 'configuration.json') &&
      (await isAtConceptionRoot(path)));

  const work = async (): Promise<string> => {
    // `config-schema` (≈45 ms of zod schema construction) is dynamic-imported for a
    // config/settings save only, so this module — reachable on the pre-window boot path via
    // the `mutate` barrel — stays off the eager zod graph (S4). Before the read, so that a
    // file broken from outside meanwhile is refused and not replaced.
    const schema = isConceptionConfig || isGlobalSettings ? await import('./config-schema') : null;
    let onDisk = '';
    if (isGlobalSettings) {
      const settings = await readSettingsFile(path);
      if (settings !== null) parseSettings(path, settings);
      onDisk = settings ?? '';
    } else {
      // File doesn't exist yet — expected baseline must also be empty.
      onDisk = await readOrEmpty(path);
    }
    if (onDisk !== expectedContent) {
      throw new WriteDriftError();
    }

    let finalContent = newContent;
    if (schema) {
      finalContent = isConceptionConfig
        ? schema.validateAndCanonicaliseConceptionConfig(
            newContent,
            isCanonicalConceptionConfig ? undefined : baseName,
          )
        : schema.validateAndCanonicaliseGlobalSettings(newContent);
    }
    // The new canonical config lives in `.condash/`, which may not exist
    // yet when the user saves Settings for the first time on a fresh
    // conception. Ensure the parent dir before atomicWrite — cheap, and
    // covers any other future write to a not-yet-created subdir too.
    if (isCanonicalConceptionConfig) {
      await fs.mkdir(dirname(path), { recursive: true });
    }
    if (isGlobalSettings) await writeSettingsFile(path, finalContent);
    else if (schema) await atomicWrite(path, finalContent);
    else {
      await atomicWrite(path, finalContent, {
        mode: await modeOf(path),
        // Writing the new text to the disk takes milliseconds, in which another program may
        // save the note. What it writes between this read and the rename that follows is still
        // lost: no system call renames only over a known content.
        beforeRename: async () => {
          if ((await readOrEmpty(path)) !== onDisk) throw new WriteDriftError();
          if (!isWanted()) throw new Error('this save was given up');
        },
      });
    }
    return finalContent;
  };

  // The global settings.json save additionally runs under the in-process
  // settings queue shared with `updateSettings`, so a narrow IPC mutation
  // (setLayout, setTheme, …) can't land inside this read→write window and be
  // silently overwritten — the raw save's drift check then fails loudly
  // instead. Failures are folded into a Result inside the queue and rethrown
  // out here: the promise withFileQueue retains internally would otherwise
  // surface every drift/validation error as an unhandled rejection.
  const result = await withFileQueue(path, () =>
    (isGlobalSettings ? withSettingsQueue(work) : work()).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
  );
  if (!result.ok) throw result.error;
  return result.value;
}

async function readOrEmpty(path: string): Promise<string> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '';
  }
}

/** @returns The permissions of a file, undefined when there is none. */
async function modeOf(path: string): Promise<number | undefined> {
  try {
    return (await fs.stat(path)).mode & 0o7777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

/** True when `path` sits directly at the active conception root — the only
 *  place a legacy `condash.json` / `configuration.json` is treated as config
 *  rather than a plain note. */
async function isAtConceptionRoot(path: string): Promise<boolean> {
  const { lastConceptionPath } = await readSettings();
  return lastConceptionPath !== null && dirname(path) === lastConceptionPath;
}
