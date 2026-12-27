import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import { isFocusRestorePending, useDialogFocus } from './modal-helpers';

const body = { closest: () => null, getRootNode: () => fakeDocument };
const fakeDocument = {
  body,
  activeElement: body as unknown,
  addEventListener: () => {},
  removeEventListener: () => {},
  querySelector: () => null,
  querySelectorAll: () => [],
};

/** Mount a dialog's focus handling; the returned function closes the dialog. */
function openDialog(): () => void {
  return createRoot((dispose) => {
    const element = {} as HTMLElement;
    useDialogFocus(() => element, { firstFocus: () => element });
    return dispose;
  });
}

describe('isFocusRestorePending', () => {
  beforeEach(() => {
    fakeDocument.activeElement = body;
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('ShadowRoot', class {});
    vi.stubGlobal(
      'MutationObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('holds from the close until the fallback has had its turn', async () => {
    const close = openDialog();
    expect(isFocusRestorePending()).toBe(false);
    close();
    expect(isFocusRestorePending()).toBe(true);
    await Promise.resolve();
    expect(isFocusRestorePending()).toBe(true);
    await Promise.resolve();
    expect(isFocusRestorePending()).toBe(false);
  });

  it('ends early when something else took the focus', async () => {
    openDialog()();
    fakeDocument.activeElement = { closest: () => null };
    await Promise.resolve();
    expect(isFocusRestorePending()).toBe(false);
  });

  it('stays off when the focus was already elsewhere at the close', () => {
    const close = openDialog();
    fakeDocument.activeElement = { closest: () => null };
    close();
    expect(isFocusRestorePending()).toBe(false);
  });

  it('waits for the last of several dialogs that close one after another', async () => {
    const closeFirst = openDialog();
    const closeSecond = openDialog();
    closeFirst();
    await Promise.resolve();
    closeSecond();
    await Promise.resolve();
    expect(isFocusRestorePending()).toBe(true);
    await Promise.resolve();
    expect(isFocusRestorePending()).toBe(false);
  });
});
