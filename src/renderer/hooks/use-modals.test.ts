import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { useModals } from './use-modals';
import type { WindowGuard } from './window-guards';

describe('working pane ownership', () => {
  it('masks the terminal for a dialog of a pane, not for the pane', () => {
    const modals = useModals();
    modals.changeRightSide(() => {});
    expect(modals.heightModalOpen()).toBe(false);
    modals.setPaneDialogOpen(true);
    expect(modals.heightModalOpen()).toBe(true);
    modals.setPaneDialogOpen(false);
    expect(modals.heightModalOpen()).toBe(false);
  });

  it('owns the switch operation until completion and excludes launches, pane changes and overlapping switches', async () => {
    const modals = useModals();
    let finish!: () => void;
    const changing = modals.withConceptionChange(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    expect(modals.conceptionChanging()).toBe(true);
    const changes: string[] = [];
    modals.changeRightSide(() => changes.push('during'));
    modals.setActiveModal({ kind: 'search' });
    expect(modals.activeModal()).toBeNull();
    expect(
      await modals.withConceptionChange(async () => {
        throw new Error('overlap must not run');
      }),
    ).toBe(false);
    finish();
    expect(await changing).toBe(true);
    expect(modals.conceptionChanging()).toBe(false);
    modals.changeRightSide(() => changes.push('after'));
    expect(changes).toEqual(['after']);
    modals.setActiveModal({ kind: 'about' });
    expect(modals.activeModal()).toEqual({ kind: 'about' });
  });

  it('releases switch ownership when its operation fails', async () => {
    const modals = useModals();
    await expect(
      modals.withConceptionChange(async () => {
        throw new Error('fixture failure');
      }),
    ).rejects.toThrow('fixture failure');
    expect(modals.conceptionChanging()).toBe(false);
    modals.setSettingsOpen(true);
    expect(modals.settingsOpen()).toBe(true);
  });
});

describe('leaving the windows for another conception', () => {
  const noReport = (): void => {};

  /** A window that has its own question. */
  function askingWindow(hasUnsaved = true) {
    const [pending, setPending] = createSignal<{ leave: () => void } | null>(null);
    const guard: WindowGuard = {
      hasUnsaved: () => hasUnsaved,
      question: { ask: (leave) => setPending({ leave }), isAsking: () => pending() !== null },
    };
    const agree = (): void => {
      const { leave } = pending()!;
      setPending(null);
      leave();
    };
    return { guard, pending, agree, refuse: () => setPending(null) };
  }

  function openModals(...guards: WindowGuard[]) {
    return createRoot((dispose) => {
      const modals = useModals();
      guards.forEach(modals.guardWindow);
      return { modals, dispose };
    });
  }

  it('leaves at once when nothing is unsaved', () => {
    const { modals, dispose } = openModals(askingWindow(false).guard);
    let left = 0;
    modals.leaveWindowsThen(() => (left += 1), noReport);
    expect(left).toBe(1);
    dispose();
  });

  it('asks every window, and one refusal drops the request', async () => {
    const first = askingWindow();
    const { modals, dispose } = openModals(first.guard, { hasUnsaved: () => true });
    let left = 0;
    const leave = (): void => modals.leaveWindowsThen(() => (left += 1), noReport);

    leave();
    leave();
    expect(first.pending()).not.toBeNull();
    expect(modals.isAskingForWindow()).toBe(false);
    first.agree();
    expect(modals.isAskingForWindow()).toBe(true);
    modals.answerForWindow(false);
    expect(modals.isAskingForWindow()).toBe(false);
    expect(left).toBe(0);

    leave();
    first.refuse();
    leave();
    first.agree();
    modals.answerForWindow(true);
    expect(modals.isAskingForWindow()).toBe(false);
    expect(left).toBe(1);
    dispose();
  });

  it('asks nothing while the conception changes', async () => {
    const window = askingWindow();
    const { modals, dispose } = openModals(window.guard);
    let finish!: () => void;
    const changing = modals.withConceptionChange(
      () => new Promise((resolve) => (finish = resolve)),
    );
    modals.leaveWindowsThen(() => {}, noReport);
    expect(window.pending()).toBeNull();
    finish();
    await changing;
    dispose();
  });

  it('keeps the windows until they are told to close', async () => {
    const { modals, dispose } = openModals();
    modals.setSettingsOpen(true);
    modals.setHtmlNotePath('/a.note.html');
    await modals.withConceptionChange(async () => {});
    expect(modals.settingsOpen()).toBe(true);
    modals.closeWindows();
    expect(modals.settingsOpen()).toBe(false);
    expect(modals.htmlNotePath()).toBeNull();
    dispose();
  });
});
