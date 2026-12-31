import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTypedIn, reloadGuestPage } from './guest-page';

/** A webview whose page answers as told. */
function pageThat(answer: () => Promise<unknown>, isLoadedAtOnce: boolean) {
  const reloads = vi.fn();
  const scripts: string[] = [];
  const page = Object.assign(new EventTarget(), {
    executeJavaScript: (script: string) => {
      scripts.push(script);
      return answer();
    },
    reloadIgnoringCache: () => {
      reloads();
      if (isLoadedAtOnce) page.dispatchEvent(new Event('did-stop-loading'));
    },
  });
  return { page: page as unknown as HTMLElement, reloads, scripts };
}

describe('isTypedIn', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is what the page says', async () => {
    expect(await isTypedIn(pageThat(async () => true, true).page)).toBe(true);
    expect(await isTypedIn(pageThat(async () => false, true).page)).toBe(false);
  });

  it('is true for a page that does not answer in time, or fails', async () => {
    const answer = isTypedIn(pageThat(() => new Promise(() => {}), true).page);
    await vi.runAllTimersAsync();
    expect(await answer).toBe(true);
    const failing = pageThat(() => Promise.reject(new Error('no')), true);
    expect(await isTypedIn(failing.page)).toBe(true);
  });

  it('is false while the webview has no page', async () => {
    const empty = pageThat(() => {
      throw new Error('The WebView must be attached to the DOM');
    }, true);
    expect(await isTypedIn(empty.page)).toBe(false);
  });
});

describe('reloadGuestPage', () => {
  const mayLoad = async (): Promise<boolean> => true;
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('scrolls back to the place', async () => {
    const { page, reloads, scripts } = pageThat(async () => [0, 1500], true);
    await reloadGuestPage(page, mayLoad);
    expect(reloads).toHaveBeenCalledTimes(1);
    expect(scripts.at(-1)).toBe('scrollTo(0, 1500)');
  });

  it('loads a page again that never tells its place', async () => {
    const { page, reloads, scripts } = pageThat(() => new Promise(() => {}), true);
    const reload = reloadGuestPage(page, mayLoad);
    await vi.runAllTimersAsync();
    await reload;
    expect(reloads).toHaveBeenCalledTimes(1);
    expect(scripts).toHaveLength(1);
  });

  it('asks whether it may load once the page has told its place, and not before', async () => {
    let tellPlace = (_place: number[]): void => undefined;
    const { page, reloads } = pageThat(() => new Promise((resolve) => (tellPlace = resolve)), true);
    const mayNotLoad = vi.fn(async () => false);
    const reload = reloadGuestPage(page, mayNotLoad);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mayNotLoad).not.toHaveBeenCalled();
    tellPlace([0, 1500]);
    await reload;
    expect(mayNotLoad).toHaveBeenCalledTimes(1);
    expect(reloads).not.toHaveBeenCalled();
  });

  it('is not blocked by a load that never ends', async () => {
    const { page, reloads } = pageThat(async () => [0, 0], false);
    void reloadGuestPage(page, mayLoad);
    const second = reloadGuestPage(page, mayLoad);
    await vi.runAllTimersAsync();
    await second;
    expect(reloads).toHaveBeenCalledTimes(2);
  });

  it('never puts the answer of a page in a script', async () => {
    const { page, scripts } = pageThat(async () => ['0);alert(1);(', 'x'], true);
    await reloadGuestPage(page, mayLoad);
    expect(scripts).toHaveLength(1);
  });
});
