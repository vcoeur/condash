import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPdfPlace } from './pdf-place';

const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html';
const PLACE = { page: 7, zoom: 150, left: 0, top: 91 };

/** A webview with a frame at `url`, whose scripts answer as told. */
function webviewWith(url: string, answer: () => Promise<unknown>, isGone = false): WebContents {
  const viewer = { url, executeJavaScript: answer, isDestroyed: () => isGone };
  const framesInSubtree = [{ url: 'file:///a.pdf' }, viewer];
  return { mainFrame: { framesInSubtree } } as unknown as WebContents;
}

describe('readPdfPlace', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('gives the place, and whether a form is filled in', async () => {
    for (const hasEdits of [false, true]) {
      const webview = webviewWith(VIEWER, async () => ({ place: PLACE, hasEdits }));
      expect(await readPdfPlace(webview)).toEqual({ place: PLACE, hasEdits });
    }
  });

  it('is null without a viewer, and while the viewer starts', async () => {
    const other = webviewWith('about:blank', async () => ({ place: PLACE, hasEdits: true }));
    expect(await readPdfPlace(other)).toBeNull();
    expect(await readPdfPlace(webviewWith(VIEWER, async () => null))).toBeNull();
  });

  it('ends when the viewer never answers, and counts it as filled in', async () => {
    const answer = readPdfPlace(webviewWith(VIEWER, () => new Promise(() => {})));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await answer).toEqual({ place: null, hasEdits: true });
  });

  it('is null when a new load replaced the viewer meanwhile', async () => {
    const answer = readPdfPlace(webviewWith(VIEWER, () => new Promise(() => {}), true));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await answer).toBeNull();
  });

  it('counts a viewer that fails as filled in', async () => {
    const failing = webviewWith(VIEWER, () => Promise.reject(new Error('no such name')));
    expect(await readPdfPlace(failing)).toEqual({ place: null, hasEdits: true });
  });

  it('gives no place that is not made of numbers', async () => {
    const place = { ...PLACE, top: Number.NaN };
    const webview = webviewWith(VIEWER, async () => ({ place, hasEdits: false }));
    expect(await readPdfPlace(webview)).toEqual({ place: null, hasEdits: false });
  });
});
