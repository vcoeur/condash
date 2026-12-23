import { describe, expect, it } from 'vitest';
import { useModals } from './use-modals';

describe('working pane ownership', () => {
  /** A guard the test settles by hand, as the discard prompt does. */
  function heldGuard(): { guard: () => Promise<boolean>; settle: (allowed: boolean) => void } {
    let settle!: (allowed: boolean) => void;
    return {
      guard: () => new Promise((resolve) => (settle = resolve)),
      settle: (allowed) => settle(allowed),
    };
  }
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

  it('masks the terminal for a dialog of a pane, not for the pane', () => {
    const modals = useModals();
    modals.leaveThen(() => {});
    expect(modals.heightModalOpen()).toBe(false);
    modals.setPaneDialogOpen(true);
    expect(modals.heightModalOpen()).toBe(true);
    modals.setPaneDialogOpen(false);
    expect(modals.heightModalOpen()).toBe(false);
  });

  it('changes the pane only once its guard allows it and ignores duplicate requests', async () => {
    const modals = useModals();
    const { guard, settle } = heldGuard();
    modals.registerLeaveGuard(guard);
    const changes: string[] = [];
    modals.leaveThen(() => changes.push('refused'));
    modals.leaveThen(() => changes.push('duplicate'));
    expect(modals.transitionPending()).toBe(true);
    settle(false);
    await flush();
    expect(modals.transitionPending()).toBe(false);
    expect(changes).toEqual([]);

    modals.leaveThen(() => changes.push('allowed'));
    settle(true);
    await flush();
    expect(changes).toEqual(['allowed']);
    modals.registerLeaveGuard(null);
    modals.leaveThen(() => changes.push('unguarded'));
    expect(changes).toEqual(['allowed', 'unguarded']);
  });

  it('opens a window over unsaved edits, but asks before quitting', async () => {
    const modals = useModals();
    const { guard, settle } = heldGuard();
    modals.registerLeaveGuard(guard);
    modals.setSettingsOpen(true);
    expect(modals.activeModal()).toEqual({ kind: 'settings' });
    modals.setSettingsOpen(false);
    modals.setActiveModal({ kind: 'quitConfirm' });
    expect(modals.activeModal()).toBeNull();
    settle(true);
    await flush();
    expect(modals.activeModal()).toEqual({ kind: 'quitConfirm' });
  });

  it('reports a conception change only after the guard allowed it', async () => {
    const modals = useModals();
    const { guard, settle } = heldGuard();
    modals.registerLeaveGuard(guard);
    let seen = false;
    const changing = modals.withConceptionChange(async () => {
      seen = modals.conceptionChanging();
    });
    expect(modals.conceptionChanging()).toBe(false);
    settle(true);
    expect(await changing).toBe(true);
    expect(seen).toBe(true);
    expect(modals.conceptionChanging()).toBe(false);
  });

  it('owns the switch operation until completion and excludes launches and overlapping switches', async () => {
    const modals = useModals();
    let finish!: () => void;
    const changing = modals.withConceptionChange(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    expect(modals.transitionPending()).toBe(true);
    modals.setActiveModal({ kind: 'search' });
    expect(modals.activeModal()).toBeNull();
    expect(
      await modals.withConceptionChange(async () => {
        throw new Error('overlap must not run');
      }),
    ).toBe(false);
    finish();
    expect(await changing).toBe(true);
    expect(modals.transitionPending()).toBe(false);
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
    expect(modals.transitionPending()).toBe(false);
    modals.setSettingsOpen(true);
    expect(modals.settingsOpen()).toBe(true);
  });
});
