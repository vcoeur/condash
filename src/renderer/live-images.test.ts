import { createRoot, createSignal } from 'solid-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentMark, TreeEvent } from '@shared/types';
import { followImages, withoutVersion, withVersion } from './live-images';

describe('the version of an address', () => {
  it('goes before the fragment, and away again', () => {
    for (const address of ['pic.svg', 'pic.svg#view', 'condash-file:///a/pic%20b.svg?x=1#view']) {
      for (const version of ['0a1b', 'missing', '67108865-1767100000000.25']) {
        expect(withoutVersion(withVersion(address, version))).toBe(address);
      }
    }
    expect(withVersion('pic.svg#view', '0a1b')).toBe('pic.svg?v=0a1b#view');
  });
});

/** What each file holds now. */
let disk: Record<string, ContentMark>;
/** The addresses that the browser can draw. All of them by default. */
let isDrawable: (address: string) => boolean;

beforeEach(() => {
  disk = {};
  isDrawable = () => true;
  vi.stubGlobal('document', { baseURI: 'file:///app/index.html' });
  vi.stubGlobal('DocumentFragment', class {});
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal(
    'Image',
    class {
      src = '';
      decode = (): Promise<void> => (isDrawable(this.src) ? Promise.resolve() : Promise.reject());
    },
  );
  vi.stubGlobal('window', {
    condash: {
      contentMark: async (path: string) => disk[path],
      followOnScreen: async () => false,
      unfollowOnScreen: async () => undefined,
    },
  });
});

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

/** A document with one image, and how its file changes. */
async function openDocument(path: string) {
  const attributes = new Map([['src', `condash-file://${path}`]]);
  const image = {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
  };
  const [events, setEvents] = createSignal<TreeEvent[]>([]);
  const root = { querySelectorAll: () => [image] } as unknown as HTMLElement;
  createRoot(() => followImages({ events, root: () => root }));
  await nextTask();
  return {
    address: () => attributes.get('src'),
    change: async (mark: ContentMark): Promise<void> => {
      disk[path] = mark;
      setEvents([{ kind: 'resources', op: 'change', path }]);
      await nextTask();
    },
  };
}

// The versions stay for as long as the app runs, so each test has an image of its own.
describe('followImages', () => {
  it('gives another address to an image that changed, once it can be drawn', async () => {
    disk['/tree/half.svg'] = 'a1';
    const { address, change } = await openDocument('/tree/half.svg');
    expect(address()).toBe('condash-file:///tree/half.svg');
    isDrawable = () => false;
    await change('b2');
    expect(address()).toBe('condash-file:///tree/half.svg');
    isDrawable = () => true;
    await change('c3');
    expect(address()).toBe('condash-file:///tree/half.svg?v=c3');
  });

  it('keeps an image that cannot be read now, and shows one that is missing', async () => {
    disk['/tree/locked.svg'] = 'a1';
    const { address, change } = await openDocument('/tree/locked.svg');
    await change(undefined);
    expect(address()).toBe('condash-file:///tree/locked.svg');
    await change(null);
    await vi.waitFor(() => expect(address()).toBe('condash-file:///tree/locked.svg?v=missing'));
    await change('a1');
    expect(address()).toBe('condash-file:///tree/locked.svg?v=a1');
  });

  it('shows the change in each document, whichever saw it first', async () => {
    disk['/tree/shared.svg'] = 'a1';
    const first = await openDocument('/tree/shared.svg');
    const second = await openDocument('/tree/shared.svg');
    await first.change('b2');
    await second.change('b2');
    expect(first.address()).toBe('condash-file:///tree/shared.svg?v=b2');
    expect(second.address()).toBe('condash-file:///tree/shared.svg?v=b2');
  });
});
