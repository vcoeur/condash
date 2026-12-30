import { createRoot, createSignal } from 'solid-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TreeEvent } from '@shared/types';
import { followPath, mayHaveChanged } from './path-changes';

const ITEM = '/tree/projects/2026-12/2026-12-24-item';
const README = `${ITEM}/README.md`;
const NOTE = `${ITEM}/notes/01.md`;
const noteChange: TreeEvent = { kind: 'project', op: 'change', path: README, changedPath: NOTE };

describe('mayHaveChanged', () => {
  it('names the file that changed, not the README the event is filed under', () => {
    expect(mayHaveChanged([noteChange], NOTE)).toBe(true);
    expect(mayHaveChanged([noteChange], README)).toBe(false);
    expect(mayHaveChanged([{ kind: 'project', op: 'change', path: README }], README)).toBe(true);
  });

  it('covers what is under a folder, not a folder with a longer name', () => {
    expect(mayHaveChanged([noteChange], ITEM)).toBe(true);
    expect(mayHaveChanged([noteChange], ITEM.slice(0, -1))).toBe(false);
  });

  it('compares paths of Windows with those of the page', () => {
    const event: TreeEvent = { kind: 'knowledge', op: 'change', path: 'C:\\tree\\knowledge\\a.md' };
    expect(mayHaveChanged([event], 'C:/tree/knowledge/a.md')).toBe(true);
  });

  it('counts an event without a path when it can concern the path', () => {
    expect(mayHaveChanged([{ kind: 'unknown' }], '/tree/knowledge/a.md')).toBe(true);
    expect(mayHaveChanged([{ kind: 'projects-reload' }], ITEM)).toBe(true);
    expect(mayHaveChanged([{ kind: 'projects-reload' }], '/tree/knowledge/a.md')).toBe(false);
  });

  it('counts a file of no pane for its viewer only', () => {
    const event: TreeEvent = { kind: 'file', path: '/tree/projects/2026-12/index.md' };
    expect(mayHaveChanged([event], '/tree/projects/2026-12/index.md')).toBe(true);
    expect(mayHaveChanged([event], ITEM)).toBe(false);
  });
});

/** What main was told, in order, and its answers to `followOnScreen`. */
let calls: string[] = [];
let answers: ((mustReadAgain: boolean) => void)[] = [];
beforeEach(() => {
  calls = [];
  answers = [];
  vi.stubGlobal('window', {
    condash: {
      followOnScreen: (path: string) => {
        calls.push(`follow ${path}`);
        return new Promise<boolean>((resolve) => answers.push(resolve));
      },
      unfollowOnScreen: async (path: string) => void calls.push(`unfollow ${path}`),
    },
  });
});
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

const LOCAL_PAGE = '/tree/resources/local/page.html';

function setUp(mayReadAtFirst = true, firstPath: string | null = ITEM) {
  return createRoot((dispose) => {
    const [path, setPath] = createSignal(firstPath);
    const [isOnScreen, setOnScreen] = createSignal(true);
    const [events, setEvents] = createSignal<TreeEvent[]>([]);
    const [mayRead, setMayRead] = createSignal(mayReadAtFirst);
    const reads: { end: () => void }[] = [];
    const markOutOfDate = followPath({
      events,
      path,
      mayRead,
      isOnScreen,
      read: () => new Promise<void>((resolve) => reads.push({ end: resolve })),
    });
    const change = (): void => void setEvents([noteChange]);
    const end = async (index: number): Promise<void> => {
      reads[index].end();
      await nextTask();
    };
    return {
      change,
      setEvents,
      setPath,
      setOnScreen,
      setMayRead,
      markOutOfDate,
      reads,
      end,
      dispose,
    };
  });
}

describe('followPath', () => {
  it('reads on a change of its path only', () => {
    const { setEvents, change, reads, dispose } = setUp();
    expect(reads).toHaveLength(0);
    setEvents([{ kind: 'knowledge', op: 'change', path: '/tree/knowledge/a.md' }]);
    expect(reads).toHaveLength(0);
    change();
    expect(reads).toHaveLength(1);
    dispose();
  });

  it('reads once more for all the changes during a read', async () => {
    const { change, reads, end, dispose } = setUp();
    for (let count = 0; count < 20; count += 1) change();
    expect(reads).toHaveLength(1);
    await end(0);
    expect(reads).toHaveLength(2);
    await end(1);
    expect(reads).toHaveLength(2);
    dispose();
  });

  it('waits while hidden, then reads once, and only if something changed', () => {
    const { change, setMayRead, reads, dispose } = setUp(false);
    setMayRead(true);
    setMayRead(false);
    expect(reads).toHaveLength(0);
    for (let count = 0; count < 20; count += 1) change();
    expect(reads).toHaveLength(0);
    setMayRead(true);
    expect(reads).toHaveLength(1);
    dispose();
  });

  it('tells main what is on screen, and when it no longer is', () => {
    const { setPath, setOnScreen, setMayRead, dispose } = setUp(true, LOCAL_PAGE);
    // Busy is not hidden.
    setMayRead(false);
    setMayRead(true);
    expect(calls).toEqual([`follow ${LOCAL_PAGE}`]);
    setPath(ITEM);
    setOnScreen(false);
    setPath(LOCAL_PAGE);
    setOnScreen(true);
    dispose();
    expect(calls).toEqual([
      `follow ${LOCAL_PAGE}`,
      `unfollow ${LOCAL_PAGE}`,
      `follow ${ITEM}`,
      `unfollow ${ITEM}`,
      `follow ${LOCAL_PAGE}`,
      `unfollow ${LOCAL_PAGE}`,
    ]);
  });

  it('tells main nothing without a path', () => {
    setUp(true, null).dispose();
    expect(calls).toEqual([]);
  });

  it('reads once more when main has just begun to follow the path, and only then', async () => {
    const followed = setUp(true, LOCAL_PAGE);
    const watched = setUp();
    answers[0](true);
    answers[1](false);
    await nextTask();
    expect(followed.reads).toHaveLength(1);
    expect(watched.reads).toHaveLength(0);
    followed.dispose();
    watched.dispose();
  });

  it('reads nothing for an answer about a path that is no longer on screen', async () => {
    const { setPath, setOnScreen, reads, dispose } = setUp(true, LOCAL_PAGE);
    setPath(ITEM);
    setOnScreen(false);
    answers.forEach((answer) => answer(true));
    await nextTask();
    expect(reads).toHaveLength(0);
    dispose();
  });

  it('reads when told to, and not after it is gone', async () => {
    const { markOutOfDate, reads, end, dispose } = setUp();
    markOutOfDate();
    markOutOfDate();
    expect(reads).toHaveLength(1);
    dispose();
    await end(0);
    markOutOfDate();
    expect(reads).toHaveLength(1);
  });
});
