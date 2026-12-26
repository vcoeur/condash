import { describe, expect, it } from 'vitest';
import { useModals } from './use-modals';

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
