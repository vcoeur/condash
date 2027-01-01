import { batch, createSignal } from 'solid-js';
import type { NoteSaveOutcome } from '@shared/types';
import { errorMessage } from './error-message';

const SAVE_DELAY_MS = 1000;
const SAVE_LIMIT_MS = 5000;
const RETRY_DELAY_MS = 5000;
/** How long a program that empties or removes a file before it writes it again may take. */
const REWRITE_PAUSE_MS = 300;
/** A file that somebody else writes all the time must not keep a save going for ever. */
const MAX_ROUNDS = 5;

export interface NoteDisk {
  /** Writes `next` only while the file holds `expected`. */
  write: (path: string, expected: string, next: string) => Promise<NoteSaveOutcome>;
  /** Resolves to null when the file is gone, and to undefined when it cannot be read now. */
  read: (path: string) => Promise<string | null | undefined>;
  /** Writes `text` to a new file beside the note. Resolves to its path. */
  createCopy: (path: string, text: string) => Promise<string>;
  /** What was asked for this note and is still under way must not land any more. */
  giveUp: (path: string) => void;
}

/** The user's version of a note, kept beside the version of somebody else. */
export interface NoteCopy {
  path: string;
  text: string;
  /** What became of the note itself. */
  original: 'changed' | 'deleted';
}

/** The text of a window, as the saver sees it. */
export interface NoteText {
  path: () => string;
  /** Whether the file is known to hold something else than what the user typed. */
  isChanged: () => boolean;
  /** What the file is known to hold, and what it has to hold.
   *  @throws When what was typed cannot be put in the file. */
  texts: () => { saved: string; current: string };
  /** The file holds this text now. The user may have typed more since. */
  onSaved: (text: string) => void;
  /** Somebody else changed the file: put what was typed into it, without a save.
   *  @returns False when only the user could choose. Nothing has changed here then. */
  merge: (theirs: string) => Promise<boolean>;
  /** Go on in the copy, which holds `copy.text`. */
  onCopied: (copy: NoteCopy) => void;
}

export interface NoteSaver {
  /** Whether closing now could lose something: a save that is under way counts. */
  isUnsaved: () => boolean;
  /** Whether a save is under way. */
  isSaving: () => boolean;
  state: () => 'saving' | 'saved' | 'failed' | null;
  /** Why the last save failed. It stays until the text is on disk. */
  failure: () => string | null;
  /** The user typed: save in a moment. */
  touch: () => void;
  /** Something else than a key left text to save: like {@link touch}, but not after a
   *  {@link discard}. */
  resume: () => void;
  /** The user asks to save, or leaves. Resolves to whether that succeeded. */
  save: () => Promise<boolean>;
  /** Save at once without having been asked: neither after a {@link discard}, nor beside a
   *  write that hangs. */
  saveByItself: () => Promise<boolean>;
  /** Save until nothing is unsaved. Resolves to false as soon as a save fails. */
  flush: () => Promise<boolean>;
  /** Save, then run `leave`. When the save fails, `leave` waits for {@link discard}. */
  leaveThen: (leave: () => void) => void;
  /** Whether something waits to take the note away. */
  isLeaving: () => boolean;
  /** Whether the user may leave without the text that could not be saved. */
  canDiscard: () => boolean;
  /** Leave without saving. What was typed is still there: `leave` drops it if the window stays.
   *  No save starts by itself before the next key, even when something else then keeps the
   *  window open. */
  discard: () => void;
  /** Forget everything, a save under way included: the window shows something else, or goes. */
  reset: () => void;
}

interface Attempt {
  /** It has taken too long: another one may take its place, but its end still counts. */
  isLate: boolean;
  /** Started by itself, in place of one that is late. */
  isRetry: boolean;
  result: Promise<boolean>;
}

interface LeaveRequest {
  leave: () => void;
  isRefused: boolean;
}

/**
 * Saves a note by itself: a moment after the last key, or at once when something takes the
 * note away. One write at a time, and the text counts as saved only once the file was read
 * again with the text in it.
 */
export function createNoteSaver(disk: NoteDisk, note: NoteText): NoteSaver {
  const [running, setRunning] = createSignal<Attempt | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [wasSaved, setWasSaved] = createSignal(false);
  const [leaveRequest, setLeaveRequest] = createSignal<LeaveRequest | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What was sent to the file without a proof of its arrival. A write that answers late, or
   *  never, can put it there: that is no change by somebody else. */
  const sent = new Set<string>();
  /** The notes that these writes, and the copy, were asked for. */
  const askedPaths = new Set<string>();
  /** A copy that was asked for and not read back yet: the next try takes it up again. */
  let copyInMaking: Promise<{ path: string; text: string }> | null = null;
  let lostCopyPath: string | null = null;
  /** After a discard, until the next key. */
  let isGivenUp = false;

  const isUnsaved = (): boolean => note.isChanged() || running() !== null || failure() !== null;

  const wait = (run: () => void, delay: number): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      run();
    }, delay);
  };
  const stopWaiting = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  /** What is under way goes first: its end looks at what was typed since. A write that hangs
   *  may never end, so one more is tried, and only one: they would pile up on a dead disk. */
  const saveWhenFree = (): void => {
    const attempt = running();
    if (isUnsaved() && (!attempt || (attempt.isLate && !attempt.isRetry))) start(attempt !== null);
  };
  const forgetAsked = (): void => {
    sent.clear();
    askedPaths.clear();
    copyInMaking = null;
    lostCopyPath = null;
  };
  const giveUpAsked = (): void => {
    for (const path of askedPaths) disk.giveUp(path);
  };

  const readSettled = async (path: string, saved: string): Promise<string | null | undefined> => {
    const text = await disk.read(path);
    if (text !== null && (text !== '' || saved === '')) return text;
    await new Promise((resolve) => setTimeout(resolve, REWRITE_PAUSE_MS));
    return disk.read(path);
  };

  const createCopy = async (): Promise<{ path: string; text: string }> => {
    const text = note.texts().current;
    // A copy that is gone keeps its name for itself: main numbers the next one after it.
    const beside = lostCopyPath ?? note.path();
    askedPaths.add(beside);
    return { path: await disk.createCopy(beside, text), text };
  };
  const writeCopy = async (original: NoteCopy['original'], check: () => void): Promise<void> => {
    const making = (copyInMaking ??= createCopy());
    const { path, text } = await making.catch((error) => {
      if (copyInMaking === making) copyInMaking = null;
      throw error;
    });
    check();
    const written = await disk.read(path);
    check();
    if (written === null) {
      copyInMaking = null;
      lostCopyPath = path;
    }
    if (written !== text) throw new Error('the copy does not hold the text');
    forgetAsked();
    note.onCopied({ path, text, original });
  };

  /** @param check Throws once another attempt has taken over. */
  const carryOut = async (check: () => void): Promise<void> => {
    const isNothingLeft = (): boolean => !note.isChanged() && sent.size === 0;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      if (isNothingLeft()) return;
      const path = note.path();
      const { saved, current } = note.texts();
      const isNew = !sent.has(current);
      sent.add(current);
      askedPaths.add(path);
      const outcome = await disk.write(path, saved, current).catch((error) => {
        if (isNew) sent.delete(current);
        throw error;
      });
      check();
      const found = await readSettled(path, saved);
      check();
      if (found === undefined) throw new Error('the file cannot be read');
      if (found !== null && sent.has(found)) {
        forgetAsked();
        note.onSaved(found);
        // An earlier text that arrived late is not the end of it.
        if (found === current) return;
        continue;
      }
      // Main compared and wrote: the text was in the file, and somebody has replaced it since.
      if (outcome === 'saved') {
        forgetAsked();
        note.onSaved(current);
      } else if (found === saved) continue;
      const isMerged = found !== null && (await note.merge(found));
      check();
      if (!isMerged) return writeCopy(found === null ? 'deleted' : 'changed', check);
      forgetAsked();
    }
    throw new Error('something else keeps changing the file');
  };

  const fail = (reason: string): void => {
    setFailure(reason);
    wait(saveWhenFree, RETRY_DELAY_MS);
  };
  const succeed = (): void => {
    isGivenUp = false;
    batch(() => {
      setRunning(null);
      setFailure(null);
      setWasSaved(true);
      if (leaveRequest()?.isRefused) setLeaveRequest(null);
    });
    if (note.isChanged() && timer === undefined) wait(saveWhenFree, 0);
  };

  const start = (isRetry = false): Attempt => {
    stopWaiting();
    const attempt: Attempt = { isLate: false, isRetry, result: Promise.resolve(false) };
    const isCurrent = (): boolean => running() === attempt;
    setRunning(attempt);
    attempt.result = new Promise((resolve) => {
      const limit = setTimeout(() => {
        attempt.isLate = true;
        if (isCurrent()) fail('the disk has not answered after five seconds');
        resolve(false);
      }, SAVE_LIMIT_MS);
      const check = (): void => {
        if (!isCurrent()) throw new Error('another save has taken over');
      };
      carryOut(check).then(
        () => {
          clearTimeout(limit);
          if (isCurrent()) succeed();
          resolve(true);
        },
        (error: unknown) => {
          clearTimeout(limit);
          if (isCurrent())
            batch(() => {
              setRunning(null);
              fail(reasonOf(error));
            });
          resolve(false);
        },
      );
    });
    return attempt;
  };

  const save = (): Promise<boolean> => {
    if (!isUnsaved()) return Promise.resolve(true);
    isGivenUp = false;
    const current = running();
    if (current && !current.isLate) return current.result;
    return start().result;
  };
  const saveByItself = (): Promise<boolean> =>
    isUnsaved() && (isGivenUp || running()?.isLate) ? Promise.resolve(false) : save();
  const flush = async (): Promise<boolean> => {
    while (isUnsaved()) if (!(await save())) return false;
    return true;
  };

  const leaveWith = (request: LeaveRequest): void =>
    batch(() => {
      setLeaveRequest(null);
      request.leave();
    });
  const leaveThen = (leave: () => void): void => {
    if (!isUnsaved()) return leave();
    const request: LeaveRequest = { leave, isRefused: false };
    setLeaveRequest(request);
    void flush().then((isDone) => {
      if (leaveRequest() !== request) return;
      if (isDone) leaveWith(request);
      else request.isRefused = true;
    });
  };

  const discard = (): void => {
    const request = leaveRequest();
    if (!request) return;
    stopWaiting();
    isGivenUp = true;
    giveUpAsked();
    copyInMaking = null;
    // What was sent is not forgotten: it may have landed just before.
    setRunning(null);
    leaveWith(request);
  };

  const reset = (): void => {
    stopWaiting();
    giveUpAsked();
    forgetAsked();
    batch(() => {
      setRunning(null);
      setFailure(null);
      setWasSaved(false);
      setLeaveRequest(null);
    });
  };

  return {
    isUnsaved,
    isSaving: () => running() !== null,
    state: () => {
      if (failure() !== null) return 'failed';
      if (isUnsaved()) return 'saving';
      return wasSaved() ? 'saved' : null;
    },
    failure,
    touch: () => {
      isGivenUp = false;
      wait(saveWhenFree, SAVE_DELAY_MS);
    },
    resume: () => {
      if (!isGivenUp) wait(saveWhenFree, SAVE_DELAY_MS);
    },
    save,
    saveByItself,
    flush,
    leaveThen,
    isLeaving: () => leaveRequest() !== null,
    canDiscard: () => leaveRequest() !== null && failure() !== null,
    discard,
    reset,
  };
}

const PLAIN_REASONS: readonly [RegExp, string][] = [
  [/\b(EACCES|EPERM|EROFS)\b/, 'condash may not write in this folder'],
  [/\b(ENOSPC|EDQUOT)\b/, 'the disk is full'],
  [/\bENOENT\b|^path does not resolve/, 'the folder of the note is gone'],
];

/** A failed save in words that follow "not saved:". */
function reasonOf(error: unknown): string {
  const message = errorMessage(error);
  const plain = PLAIN_REASONS.find(([pattern]) => pattern.test(message))?.[1];
  // The rest of such a message is a path, often that of a temporary file.
  const code = /\b(E[A-Z0-9]+):/.exec(message)?.[1];
  return plain ?? (code ? `the disk answered with an error (${code})` : message);
}
