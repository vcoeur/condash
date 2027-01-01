import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNoteSaver, type NoteCopy, type NoteDisk } from './note-saver';

const PATH = '/notes/01-plan.md';

interface Gate {
  /** Carry the call out, then answer it. */
  release: () => Promise<void>;
  /** Answer it with an error, without carrying it out. */
  refuse: (message: string) => Promise<void>;
}

/** A disk in memory. A call to a held method waits until the test releases it. */
function createDisk(files: Record<string, string>) {
  const content = new Map(Object.entries(files));
  const held = new Set<keyof NoteDisk>();
  const gates: Gate[] = [];
  const calls: string[] = [];
  let problem: string | null = null;
  let giveUps = 0;
  const answer = <T>(method: keyof NoteDisk, carryOut: () => T): Promise<T> => {
    calls.push(method);
    const giveUpsBefore = giveUps;
    const run = (): T => {
      if (giveUps > giveUpsBefore && method !== 'read') throw new Error('given up');
      if (problem && method !== 'read') throw new Error(problem);
      return carryOut();
    };
    if (!held.has(method)) return Promise.resolve().then(run);
    return new Promise((resolve, reject) => {
      gates.push({
        release: async () => {
          try {
            resolve(run());
          } catch (error) {
            reject(error);
          }
          await settle();
        },
        refuse: async (message) => {
          reject(new Error(message));
          await settle();
        },
      });
    });
  };
  const disk: NoteDisk = {
    write: (path, expected, next) =>
      answer('write', () => {
        if (!content.has(path)) return 'missing';
        if (content.get(path) !== expected) return 'changed';
        content.set(path, next);
        return 'saved';
      }),
    read: (path) => answer('read', () => content.get(path) ?? null),
    createCopy: (path, text) =>
      answer('createCopy', () => {
        const copyPath = `${path}.copy${calls.filter((call) => call === 'createCopy').length}`;
        content.set(copyPath, text);
        return copyPath;
      }),
    giveUp: () => void (giveUps += 1),
  };
  return {
    disk,
    content,
    held,
    gates,
    calls,
    breakWith: (message: string | null) => void (problem = message),
    writeCount: () => calls.filter((call) => call === 'write').length,
  };
}

/** A note window in small: a text, and a merge that keeps a line which starts with "+". */
function createWindow(disk: NoteDisk, saved: string) {
  const window = {
    path: PATH,
    saved,
    typed: saved,
    copies: [] as NoteCopy[],
    mayMerge: false,
    keepsTyped: false,
  };
  const saver = createNoteSaver(disk, {
    path: () => window.path,
    isChanged: () => window.typed !== window.saved,
    texts: () => ({ saved: window.saved, current: window.typed }),
    onSaved: (text) => void (window.saved = text),
    merge: async (theirs) => {
      if (!window.mayMerge) return false;
      if (!window.keepsTyped) window.typed = window.typed.replace(window.saved, theirs);
      window.saved = theirs;
      return true;
    },
    onCopied: (copy) => {
      window.copies.push(copy);
      window.path = copy.path;
      window.saved = copy.text;
    },
  });
  const type = (text: string): void => {
    window.typed = text;
    saver.touch();
  };
  return { window, saver, type };
}

function setUp(text = 'one') {
  const files = createDisk({ [PATH]: text });
  return { ...files, ...createWindow(files.disk, text) };
}

const settle = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0));
const pass = async (milliseconds: number): Promise<void> =>
  void (await vi.advanceTimersByTimeAsync(milliseconds));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('a note that saves itself', () => {
  it('saves one second after the last key, once', async () => {
    const { saver, type, content, writeCount } = setUp();
    expect(saver.state()).toBeNull();
    type('one t');
    expect(saver.state()).toBe('saving');
    await pass(900);
    type('one two');
    await pass(999);
    expect(writeCount()).toBe(0);
    await pass(1);
    expect(content.get(PATH)).toBe('one two');
    expect(saver.state()).toBe('saved');
    expect(saver.isUnsaved()).toBe(false);
    await pass(60_000);
    expect(writeCount()).toBe(1);
  });

  it('writes nothing when the text is back as it was', async () => {
    const { saver, type, writeCount } = setUp();
    type('one two');
    type('one');
    await pass(2000);
    expect(writeCount()).toBe(0);
    expect(saver.isUnsaved()).toBe(false);
  });

  it('counts as saved only once the file was read again', async () => {
    const { saver, type, held, gates, content } = setUp();
    held.add('read');
    type('one two');
    await pass(1000);
    expect(content.get(PATH)).toBe('one two');
    expect(saver.state()).toBe('saving');
    await gates[0].release();
    expect(saver.state()).toBe('saved');
  });

  it('is not lost when a program writes the earlier text before the file is read again', async () => {
    for (const mayMerge of [false, true]) {
      const { type, held, gates, content, window } = setUp();
      held.add('read');
      type('one + mine');
      await pass(1000);
      content.set(PATH, 'one');
      window.mayMerge = mayMerge;
      // As a window does whose merge keeps an answer that was put back.
      if (mayMerge) window.keepsTyped = true;
      held.delete('read');
      await gates[0].release();
      const kept = mayMerge ? PATH : `${PATH}.copy1`;
      expect(content.get(kept)).toBe('one + mine');
      expect(window.copies).toHaveLength(mayMerge ? 0 : 1);
    }
  });

  it('saves what was typed while a write ran, which counts as unsaved meanwhile', async () => {
    const { saver, type, held, gates, content } = setUp();
    held.add('write');
    type('one two');
    await pass(1000);
    type('one two three');
    held.delete('write');
    await gates[0].release();
    expect(content.get(PATH)).toBe('one two');
    expect(saver.state()).toBe('saving');
    await pass(1000);
    expect(content.get(PATH)).toBe('one two three');
    expect(saver.state()).toBe('saved');
  });

  it('saves the earlier text again when it came back while a write ran', async () => {
    const { saver, type, held, gates, content, window } = setUp();
    held.add('write');
    type('one two');
    await pass(1000);
    window.typed = 'one';
    expect(saver.isUnsaved()).toBe(true);
    held.delete('write');
    const flushed = saver.flush();
    await gates[0].release();
    expect(await flushed).toBe(true);
    expect(content.get(PATH)).toBe('one');
  });
});

describe('a save that fails', () => {
  it('says why in plain words, tries again by itself, and recovers', async () => {
    const { saver, type, content, breakWith } = setUp();
    breakWith("Error invoking remote method 'saveNote': Error: EACCES: permission denied, open");
    type('one two');
    await pass(1000);
    expect(saver.state()).toBe('failed');
    expect(saver.failure()).toBe('condash may not write in this folder');
    await pass(5000);
    expect(saver.state()).toBe('failed');
    breakWith(null);
    await pass(5000);
    expect(content.get(PATH)).toBe('one two');
    expect(saver.failure()).toBeNull();
    expect(saver.state()).toBe('saved');
  });

  it('stays failed while the next try runs', async () => {
    const { saver, type, held, gates, breakWith } = setUp();
    breakWith('ENOSPC: no space left on device');
    type('one two');
    await pass(1000);
    expect(saver.failure()).toBe('the disk is full');
    breakWith("EIO: i/o error, open '/notes/.1767.4.1.tmp'");
    await saver.save();
    expect(saver.failure()).toBe('the disk answered with an error (EIO)');
    breakWith(null);
    held.add('write');
    void saver.save();
    expect(saver.state()).toBe('failed');
    await gates[0].release();
    expect(saver.state()).toBe('saved');
  });

  it('fails when the text cannot be put in the file at all', async () => {
    const { disk } = createDisk({ [PATH]: 'one' });
    const saver = createNoteSaver(disk, {
      path: () => PATH,
      isChanged: () => true,
      texts: () => {
        throw new Error('the rest of the note would be damaged');
      },
      onSaved: () => {},
      merge: async () => false,
      onCopied: () => {},
    });
    expect(await saver.flush()).toBe(false);
    expect(saver.failure()).toBe('the rest of the note would be damaged');
  });
});

describe('a copy that cannot be read back', () => {
  const setUpConflict = () => {
    const note = setUp();
    note.content.set(PATH, 'theirs');
    const { read } = note.disk;
    const copyReads = { answer: undefined as undefined | (() => string | null | undefined) };
    note.disk.read = (path) =>
      path !== PATH && copyReads.answer ? Promise.resolve(copyReads.answer()) : read(path);
    return { ...note, copyReads };
  };

  it('is not made again at each try, and is taken up with what was typed since', async () => {
    const { type, calls, saver, content, window, copyReads } = setUpConflict();
    copyReads.answer = () => undefined;
    type('mine');
    await pass(30_000);
    expect(saver.failure()).toBe('the copy does not hold the text');
    type('mine too');
    await pass(2000);
    expect(calls.filter((call) => call === 'createCopy')).toHaveLength(1);
    copyReads.answer = undefined;
    await pass(6000);
    expect(content.get(`${PATH}.copy1`)).toBe('mine too');
    expect(window.copies).toHaveLength(1);
    expect(saver.state()).toBe('saved');
  });

  it('is made once more when it is gone, after the name of the lost one', async () => {
    const { type, disk, saver, window, copyReads } = setUpConflict();
    const { createCopy } = disk;
    const besides: string[] = [];
    disk.createCopy = (path, text) => {
      besides.push(path);
      return createCopy(path, text);
    };
    copyReads.answer = () => null;
    type('mine');
    await pass(1000);
    expect(saver.state()).toBe('failed');
    copyReads.answer = undefined;
    await pass(5000);
    expect(besides).toEqual([PATH, `${PATH}.copy1`]);
    expect(window.copies).toMatchObject([{ text: 'mine' }]);
  });
});

describe('a write that never ends', () => {
  it('fails after five seconds, and a new try can save', async () => {
    const { saver, type, held, content } = setUp();
    held.add('write');
    type('one two');
    await pass(1000);
    await pass(4999);
    expect(saver.state()).toBe('saving');
    await pass(1);
    expect(saver.state()).toBe('failed');
    held.delete('write');
    expect(await saver.save()).toBe(true);
    expect(content.get(PATH)).toBe('one two');
    expect(saver.state()).toBe('saved');
  });

  it('takes the answer that comes late', async () => {
    const { saver, type, held, gates, writeCount } = setUp();
    held.add('write');
    type('one two');
    await pass(7000);
    expect(saver.state()).toBe('failed');
    await gates[0].release();
    expect(saver.state()).toBe('saved');
    expect(writeCount()).toBe(1);
  });

  it('is tried once more by itself, and saves when the disk is back', async () => {
    const { saver, type, held, content } = setUp();
    held.add('write');
    type('one two');
    await pass(6000);
    held.delete('write');
    await pass(5000);
    expect(content.get(PATH)).toBe('one two');
    expect(saver.state()).toBe('saved');
  });

  it('does not pile writes up, also while the user types and leaves the field', async () => {
    const { saver, type, held, gates, content, writeCount } = setUp();
    held.add('write');
    type('one two');
    await pass(60_000);
    expect(writeCount()).toBe(2);
    type('one two three');
    await pass(2000);
    expect(await saver.saveByItself()).toBe(false);
    await pass(60_000);
    expect(writeCount()).toBe(2);
    held.delete('write');
    await gates[1].release();
    await pass(0);
    expect(content.get(PATH)).toBe('one two three');
    expect(saver.state()).toBe('saved');
  });

  it('does not take its own late text for a change by somebody else', async () => {
    const { saver, type, held, content, window } = setUp();
    held.add('write');
    type('one two');
    await pass(6000);
    type('one two three');
    // The first write arrived, and its answer never does.
    content.set(PATH, 'one two');
    held.delete('write');
    expect(await saver.save()).toBe(true);
    expect(content.get(PATH)).toBe('one two three');
    expect(window.copies).toEqual([]);
  });

  it('ignores the late answer once another try has saved', async () => {
    const { saver, type, held, gates, content, window } = setUp();
    held.add('write');
    type('one two');
    await pass(6000);
    held.delete('write');
    await saver.save();
    type('one two three');
    await pass(1000);
    await gates[0].release();
    expect(content.get(PATH)).toBe('one two three');
    expect(saver.state()).toBe('saved');
    expect(window.copies).toEqual([]);
  });
});

describe('a note that somebody else changed', () => {
  it('goes on in a copy, and leaves the note to the other version', async () => {
    const { saver, type, content, window } = setUp();
    content.set(PATH, 'theirs');
    type('mine');
    await pass(1000);
    expect(content.get(PATH)).toBe('theirs');
    expect(window.copies).toEqual([{ path: `${PATH}.copy1`, text: 'mine', original: 'changed' }]);
    expect(content.get(`${PATH}.copy1`)).toBe('mine');
    expect(saver.state()).toBe('saved');
    type('mine and more');
    await pass(1000);
    expect(content.get(`${PATH}.copy1`)).toBe('mine and more');
    expect(content.get(PATH)).toBe('theirs');
  });

  it('needs no copy when both wrote the same', async () => {
    const { type, content, window, saver } = setUp();
    content.set(PATH, 'same');
    type('same');
    await pass(1000);
    expect(window.copies).toEqual([]);
    expect(saver.state()).toBe('saved');
  });

  it('puts the text in the new file when it can', async () => {
    const { type, content, window } = setUp();
    window.mayMerge = true;
    content.set(PATH, 'theirs');
    type('one + mine');
    await pass(1000);
    expect(content.get(PATH)).toBe('theirs + mine');
    expect(window.copies).toEqual([]);
  });

  it('puts in the copy what was typed while it was found out', async () => {
    const { type, content, held, gates, window } = setUp();
    content.set(PATH, 'theirs');
    held.add('read');
    type('mine');
    await pass(1000);
    window.typed = 'mine too';
    held.delete('read');
    await gates[0].release();
    expect(content.get(`${PATH}.copy1`)).toBe('mine too');
  });

  it('makes a copy when the note is deleted, unless it is only written anew', async () => {
    const deleted = setUp();
    deleted.content.delete(PATH);
    deleted.type('mine');
    await pass(2000);
    expect(deleted.content.has(PATH)).toBe(false);
    expect(deleted.window.copies).toMatchObject([{ text: 'mine', original: 'deleted' }]);

    for (const isGone of [true, false]) {
      const { type, content, window } = setUp();
      if (isGone) content.delete(PATH);
      else content.set(PATH, '');
      type('mine');
      await pass(1100);
      content.set(PATH, 'one');
      await pass(1000);
      expect(window.copies).toEqual([]);
      expect(content.get(PATH)).toBe('mine');
    }
  });

  it('keeps the text unsaved while no copy can be made, then makes one', async () => {
    const { saver, type, content, disk, window } = setUp();
    const { createCopy } = disk;
    disk.createCopy = async () => {
      throw new Error('EACCES: permission denied');
    };
    content.set(PATH, 'theirs');
    type('mine');
    await pass(1000);
    expect(saver.failure()).toBe('condash may not write in this folder');
    expect(content.get(PATH)).toBe('theirs');
    disk.createCopy = createCopy;
    await pass(5000);
    expect(window.copies).toHaveLength(1);
    expect(saver.state()).toBe('saved');
  });

  it('gives up for a while when the file changes all the time', async () => {
    const { saver, type, content, disk, window } = setUp();
    window.mayMerge = true;
    const { write } = disk;
    let count = 0;
    disk.write = (path, expected, next) => {
      content.set(path, `theirs ${(count += 1)}`);
      return write(path, expected, next);
    };
    type('one + mine');
    await pass(1000);
    expect(saver.failure()).toBe('something else keeps changing the file');
    disk.write = write;
    await pass(5000);
    expect(content.get(PATH)).toBe('theirs 5 + mine');
  });
});

describe('leaving a note', () => {
  it('leaves at once when nothing is unsaved', () => {
    const { saver } = setUp();
    const leave = vi.fn();
    saver.leaveThen(leave);
    expect(leave).toHaveBeenCalledOnce();
  });

  it('saves first, without waiting for the second', async () => {
    const { saver, type, content } = setUp();
    const leave = vi.fn(() => expect(content.get(PATH)).toBe('one two'));
    type('one two');
    saver.leaveThen(leave);
    expect(leave).not.toHaveBeenCalled();
    expect(saver.isLeaving()).toBe(true);
    await settle();
    expect(leave).toHaveBeenCalledOnce();
    expect(saver.isLeaving()).toBe(false);
  });

  it('waits for a write under way, and for what was typed since', async () => {
    const { saver, type, held, gates, content, writeCount } = setUp();
    held.add('write');
    type('one two');
    await pass(1000);
    type('one two three');
    const leave = vi.fn();
    saver.leaveThen(leave);
    expect(writeCount()).toBe(1);
    held.delete('write');
    await gates[0].release();
    expect(leave).toHaveBeenCalledOnce();
    expect(content.get(PATH)).toBe('one two three');
  });

  it('joins two flushes at once in one write', async () => {
    const { saver, type, writeCount } = setUp();
    type('one two');
    const flushes = [saver.flush(), saver.flush()];
    await settle();
    expect(await Promise.all(flushes)).toEqual([true, true]);
    expect(writeCount()).toBe(1);
  });

  it('stays when the save fails, and leaves when the user discards the text', async () => {
    const { saver, type, breakWith, content } = setUp();
    breakWith('ENOSPC: no space left on device');
    type('one two');
    const leave = vi.fn();
    saver.leaveThen(leave);
    expect(saver.canDiscard()).toBe(false);
    await settle();
    expect(leave).not.toHaveBeenCalled();
    expect(saver.canDiscard()).toBe(true);
    saver.discard();
    expect(leave).toHaveBeenCalledOnce();
    expect(content.get(PATH)).toBe('one');
  });

  it('can be discarded five seconds into a write that never ends', async () => {
    const { saver, type, held } = setUp();
    held.add('write');
    type('one two');
    const leave = vi.fn();
    saver.leaveThen(leave);
    await pass(5000);
    expect(saver.canDiscard()).toBe(true);
    saver.discard();
    expect(leave).toHaveBeenCalledOnce();
  });

  it('saves nothing after a discard until the next key, also when the window stays', async () => {
    const { saver, type, held, gates, content, window, writeCount } = setUp();
    held.add('write');
    type('one two');
    saver.leaveThen(() => {});
    await pass(5000);
    saver.discard();
    held.delete('write');
    saver.resume();
    expect(await saver.saveByItself()).toBe(false);
    await gates[0].release();
    await pass(30_000);
    expect(content.get(PATH)).toBe('one');
    expect(writeCount()).toBe(1);
    expect(saver.state()).toBe('failed');
    type('one two three');
    await pass(1000);
    expect(content.get(PATH)).toBe('one two three');
    expect(window.copies).toEqual([]);
    expect(saver.state()).toBe('saved');
  });

  it('offers to discard at once after an earlier failure, and leaves if this try works', async () => {
    const { saver, type, held, breakWith, gates } = setUp();
    breakWith('EIO: i/o error');
    type('one two');
    await pass(1000);
    breakWith(null);
    held.add('write');
    const leave = vi.fn();
    saver.leaveThen(leave);
    expect(saver.canDiscard()).toBe(true);
    await gates[0].release();
    expect(leave).toHaveBeenCalledOnce();
  });

  it('forgets a refused request once a later try saves, also what was typed since', async () => {
    const { saver, type, breakWith, content } = setUp();
    breakWith('EIO: i/o error');
    type('one two');
    const leave = vi.fn();
    saver.leaveThen(leave);
    await settle();
    type('one two three');
    expect(saver.canDiscard()).toBe(true);
    breakWith(null);
    await pass(6000);
    expect(saver.isLeaving()).toBe(false);
    expect(saver.state()).toBe('saved');
    expect(content.get(PATH)).toBe('one two three');
    expect(leave).not.toHaveBeenCalled();
  });

  it('leaves the way that was asked last', async () => {
    const { saver, type, held, gates } = setUp();
    held.add('write');
    type('one two');
    const [first, second] = [vi.fn(), vi.fn()];
    saver.leaveThen(first);
    saver.leaveThen(second);
    await gates[0].release();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  it('forgets everything on a reset, a write under way included', async () => {
    const { saver, type, held, gates, window, content, writeCount } = setUp();
    held.add('write');
    type('one two');
    await pass(1000);
    saver.reset();
    window.typed = window.saved;
    expect(saver.isUnsaved()).toBe(false);
    await gates[0].release();
    await pass(10_000);
    expect(content.get(PATH)).toBe('one');
    expect(saver.state()).toBeNull();
    expect(window.saved).toBe('one');
    expect(writeCount()).toBe(1);
  });
});
