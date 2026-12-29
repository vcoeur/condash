import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import { buildSavePayload, mergeRawConfig, type RawConfig, stableEqual } from './data';
import { type ReadyFile, readyFile } from './file-state';

const serialiseDraft = (draft: RawConfig): string =>
  JSON.stringify(buildSavePayload(draft), null, 2) + '\n';

/**
 * Write a single tree draft to disk through its CAS write IPC. Returns true
 * if it actually wrote (false when the serialized draft matches disk).
 *
 * **On drift, rebase and retry once rather than failing.** The modal holds
 * its CAS baseline for as long as it is open, so *any* write to the same file
 * meanwhile invalidates it — the status-bar theme cycle, a second condash
 * window, `condash config set`, a hand edit. Surfacing that as a conflict
 * rejected the user's whole staged batch with no way to act on it: the only
 * exit was to close the modal and lose every edit. Instead the draft is
 * three-way merged against the file's new content (`baseline` = what the
 * draft was seeded from) and re-written against the fresh baseline, so the
 * external change and the staged edits both survive.
 *
 * Exactly one retry. A second drift means something is writing continuously,
 * and a loop would either spin or livelock the Save button; the conflict
 * surfaces then, as it did before.
 *
 * **The rebase is refused unless the file's new content actually parses.**
 * Merging against `{}` instead would read every key the user did *not* touch
 * as "deleted on disk".
 * A Save would then quietly reduce `settings.json` to the handful of keys in
 * the draft, taking `lastConceptionPath` and the whole terminal block with it.
 * That is the data loss this retry exists to prevent, arriving through a
 * different door and worse for being silent: the plain conflict at least
 * failed loudly. Same for a file that vanished (`''` reads as `{}`).
 */
export const writeTreeDraft = async (
  draft: RawConfig,
  baseline: RawConfig,
  expected: string,
  reread: () => Promise<string>,
  write: (text: string, next: string) => Promise<string>,
  onWritten: (written: ReadyFile) => void,
): Promise<boolean> => {
  const next = serialiseDraft(draft);
  if (next === expected) {
    // Such as a blank row, which is never written: nothing is left to save.
    onWritten(readyFile(expected));
    return false;
  }
  let written: string;
  try {
    written = await write(expected, next);
  } catch (err) {
    if (!(err as Error).message?.includes(WRITE_DRIFT_MARKER)) throw err;
    const fresh = await reread();
    // Nothing safe to rebase onto — surface the drift rather than merging
    // against an empty object. See the note above.
    if (!fresh) throw err;
    let freshFile: ReadyFile;
    try {
      freshFile = readyFile(fresh);
    } catch {
      throw err;
    }
    const rebased = serialiseDraft(mergeRawConfig(baseline, draft, freshFile.config));
    // The external write already says everything the draft did — nothing left
    // to persist, so adopt disk as the new baseline and report "no write".
    if (rebased === fresh) {
      onWritten(freshFile);
      return false;
    }
    written = await write(fresh, rebased);
  }
  onWritten(readyFile(written));
  return true;
};

/** What is left of a draft once `submitted` is saved in `onDisk`: nothing, or
 *  what was staged during the write, on top of the new content of the file. */
export const draftAfterWrite = (
  draft: RawConfig | null,
  submitted: RawConfig,
  onDisk: RawConfig,
): RawConfig | null => {
  if (!draft || stableEqual(draft, submitted)) return null;
  const rebased = mergeRawConfig(submitted, draft, onDisk);
  // A copy: some edits change a draft in place, and the file must keep what was read.
  return stableEqual(rebased, onDisk) ? null : structuredClone(rebased);
};
