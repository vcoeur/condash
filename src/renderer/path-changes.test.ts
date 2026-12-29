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
    expect(mayHaveChanged([{ kind: 'ignore' }], ITEM)).toBe(false);
  });
});

/** What listens for the focus of the window. */
const focusListeners = new Set<() => void>();
beforeEach(() => {
  focusListeners.clear();
  vi.stubGlobal('window', {
    condash: {
      onWindowFocus: (listener: () => void) => {
        focusListeners.add(listener);
        return () => focusListeners.delete(listener);
      },
    },
  });
});

function setUp(mayReadAtFirst = true, path = ITEM) {
  return createRoot((dispose) => {
    const [events, setEvents] = createSignal<TreeEvent[]>([]);
    const [mayRead, setMayRead] = createSignal(mayReadAtFirst);
    const reads: { end: () => void }[] = [];
    const markOutOfDate = followPath({
      events,
      path: () => path,
      mayRead,
      read: () => new Promise<void>((resolve) => reads.push({ end: resolve })),
    });
    const change = (): void => void setEvents([noteChange]);
    const end = async (index: number): Promise<void> => {
      reads[index].end();
      await new Promise((resolve) => setTimeout(resolve));
    };
    return { change, setEvents, setMayRead, markOutOfDate, reads, end, dispose };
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

  it('checks on the focus of the window what is not watched, and nothing else', () => {
    const watched = setUp();
    const unwatched = setUp(true, '/tree/resources/local/page.html');
    focusListeners.forEach((listener) => listener());
    expect(watched.reads).toHaveLength(0);
    expect(unwatched.reads).toHaveLength(1);
    watched.dispose();
    unwatched.dispose();
    expect(focusListeners.size).toBe(0);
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
