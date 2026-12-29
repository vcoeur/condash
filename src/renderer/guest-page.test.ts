import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reloadGuestPage } from './guest-page';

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

describe('reloadGuestPage', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('scrolls back to the place', async () => {
    const { page, reloads, scripts } = pageThat(async () => [0, 1500], true);
    await reloadGuestPage(page);
    expect(reloads).toHaveBeenCalledTimes(1);
    expect(scripts.at(-1)).toBe('scrollTo(0, 1500)');
  });

  it('loads a page again that never tells its place', async () => {
    const { page, reloads, scripts } = pageThat(() => new Promise(() => {}), true);
    const reload = reloadGuestPage(page);
    await vi.runAllTimersAsync();
    await reload;
    expect(reloads).toHaveBeenCalledTimes(1);
    expect(scripts).toHaveLength(1);
  });

  it('is not blocked by a load that never ends', async () => {
    const { page, reloads } = pageThat(async () => [0, 0], false);
    void reloadGuestPage(page);
    const second = reloadGuestPage(page);
    await vi.runAllTimersAsync();
    await second;
    expect(reloads).toHaveBeenCalledTimes(2);
  });

  it('never puts the answer of a page in a script', async () => {
    const { page, scripts } = pageThat(async () => ['0);alert(1);(', 'x'], true);
    await reloadGuestPage(page);
    expect(scripts).toHaveLength(1);
  });
});
