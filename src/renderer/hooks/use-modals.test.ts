import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { useModals } from './use-modals';
import type { WindowGuard, WindowPlace } from './window-guards';

// There is no page here in which to move the focus.
vi.mock('../modal-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modal-helpers')>()),
  focusTopWindow: () => {},
}));

/** A window that has its own question. */
function askingWindow(hasUnsaved = true, place?: WindowPlace) {
  const [pending, setPending] = createSignal<{ leave: () => void } | null>(null);
  const guard: WindowGuard = {
    place,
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
    const modals = useModals({ flashToast: () => {} });
    guards.forEach(modals.guardWindow);
    return { modals, dispose };
  });
}

describe('working pane ownership', () => {
  it('masks the terminal for a window, not for a pane', () => {
    const modals = useModals({ flashToast: () => {} });
    modals.changeRightSide(() => {});
    expect(modals.heightModalOpen()).toBe(false);
    modals.setHelpDoc('welcome');
    expect(modals.heightModalOpen()).toBe(true);
    modals.setHelpDoc(null);
    expect(modals.heightModalOpen()).toBe(false);
  });

  it('masks the terminal for a document outside the conception until the windows close', () => {
    const modals = useModals({ flashToast: () => {} });
    modals.setOutsideDocument({ path: '/elsewhere/guide.md', text: '' });
    expect(modals.heightModalOpen()).toBe(true);
    modals.closeWindows();
    expect(modals.outsideDocument()).toBeNull();
    expect(modals.heightModalOpen()).toBe(false);
  });

  it('owns the switch operation until completion and excludes launches, pane changes and overlapping switches', async () => {
    const modals = useModals({ flashToast: () => {} });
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
    const modals = useModals({ flashToast: () => {} });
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

  it('tells what is unsaved, and that a question is on screen, whoever asked it', () => {
    const window = askingWindow();
    const { modals, dispose } = openModals(askingWindow(false).guard, window.guard);
    expect(modals.hasUnsaved()).toBe(true);
    expect(modals.isAsking()).toBe(false);
    // As its own close button does.
    window.guard.question!.ask(() => {}, noReport);
    expect(modals.isAsking()).toBe(true);
    window.refuse();
    modals.setQuitConfirmOpen(true);
    expect(modals.isAsking()).toBe(true);
    dispose();
  });

  it('lets a newer request take the place of one that waits beside the text', () => {
    const note = askingWindow();
    note.guard.question!.mayBeReplaced = () => true;
    const other = askingWindow();
    const { modals, dispose } = openModals(other.guard, note.guard);
    const left: string[] = [];
    const leave = (way: string): void =>
      modals.leaveWindowsThen(() => void left.push(way), noReport);
    leave('first');
    other.agree();
    expect(note.pending()).not.toBeNull();
    expect(modals.isAsking()).toBe(false);
    leave('second');
    other.agree();
    note.agree();
    expect(left).toEqual(['second']);
    dispose();
  });

  it('shows the other windows again beside a note that waits, for any window that opens', () => {
    const note = askingWindow();
    note.guard.question!.mayBeReplaced = () => true;
    const attributes = new Set<string>();
    const backdrop = {
      setAttribute: (name: string) => attributes.add(name),
      removeAttribute: (name: string) => attributes.delete(name),
    };
    note.guard.element = () => ({ closest: () => backdrop }) as unknown as Element;
    const { modals, dispose } = openModals(note.guard);
    let left = 0;
    for (const open of [
      () => modals.setSettingsOpen(true),
      // Already open, and hidden by the note.
      () => modals.setSettingsOpen(true),
      () => modals.setQuitConfirmOpen(true),
    ]) {
      modals.leaveWindowsThen(() => (left += 1), noReport);
      expect([...attributes]).toEqual(['data-asking']);
      open();
      expect([...attributes]).toEqual([]);
    }
    note.agree();
    expect(left).toBe(1);
    dispose();
  });

  it('keeps one question when Quit is chosen while it is asked whether to wait', async () => {
    const { modals, dispose } = openModals();
    const answered = modals.askToLeaveAnyway('close', new Promise(() => {}), 'a note');
    modals.setQuitConfirmOpen(true);
    expect(modals.quitConfirmOpen()).toBe(false);
    expect(modals.isAsking()).toBe(true);
    modals.leaveAnyway()!.answer(false);
    expect(await answered).toBe(false);
    modals.setQuitConfirmOpen(true);
    expect(modals.quitConfirmOpen()).toBe(true);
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

describe('a window that takes the place of another', () => {
  it('goes on in a copy of its note without a question, and says so in the title', () => {
    const note = askingWindow(true, 'markdown');
    const { modals, dispose } = openModals(note.guard);
    modals.setModal({ path: '/notes/a.md', title: 'Plan' });
    note.agree();
    for (const path of ['/notes/copy.md', '/notes/copy-2.md']) {
      modals.goOnInCopy('markdown', path);
      expect(modals.modal()).toEqual({ path, title: 'Plan (your copy)' });
    }
    modals.goOnInCopy('htmlNote', '/notes/copy.note.html');
    expect(modals.htmlNotePath()).toBe('/notes/copy.note.html');
    expect(note.pending()).toBeNull();
    dispose();
  });

  it('opens once the one with unsaved text agrees', () => {
    const settings = askingWindow(true, 'overlay');
    const { modals, dispose } = openModals(settings.guard);
    modals.setNewProjectOpen(true);
    expect(modals.newProjectOpen()).toBe(false);
    settings.refuse();
    expect(modals.newProjectOpen()).toBe(false);
    modals.setNewProjectOpen(true);
    settings.agree();
    expect(modals.newProjectOpen()).toBe(true);
    dispose();
  });

  it('asks only the window it replaces, and none to close or to open over it', () => {
    const note = askingWindow(true, 'markdown');
    const { modals, dispose } = openModals(note.guard);
    modals.setModal({ path: '/a.md' });
    note.agree();
    modals.setSettingsOpen(true);
    modals.setMdxPath('/b.mdx');
    modals.setQuitConfirmOpen(true);
    expect(note.pending()).toBeNull();
    expect(modals.settingsOpen()).toBe(true);
    expect(modals.mdxPath()).toBe('/b.mdx');
    expect(modals.quitConfirmOpen()).toBe(true);
    modals.setModal(null);
    expect(modals.modal()).toBeNull();
    dispose();
  });

  it('leaves an edited note as it is when the same file is opened again', () => {
    const { modals, dispose } = openModals(askingWindow(false, 'markdown').guard);
    modals.setModal({ path: '/a.md' });
    modals.setModal({ path: '/a.md', readOnly: true });
    expect(modals.modal()?.readOnly).toBe(true);
    dispose();

    const edited = openModals({ hasUnsaved: () => true, place: 'markdown' });
    edited.modals.setModal({ path: '/a.md' });
    edited.modals.answerForWindow(true);
    edited.modals.setModal({ path: '/a.md', readOnly: true });
    expect(edited.modals.modal()).toEqual({ path: '/a.md' });
    edited.dispose();
  });

  it('brings the document already open to the top, unsaved text or not', () => {
    const { modals, dispose } = openModals(
      { hasUnsaved: () => true, place: 'markdown' },
      { hasUnsaved: () => true, place: 'htmlNote' },
    );
    modals.setModal({ path: '/a.md' });
    modals.answerForWindow(true);
    modals.setHtmlNotePath('/b.note.html');
    modals.answerForWindow(true);
    expect(modals.documentOrder().at(-1)).toBe('htmlNote');
    modals.setModal({ path: '/a.md', readOnly: true });
    expect(modals.documentOrder().at(-1)).toBe('markdown');
    modals.setHtmlNotePath('/b.note.html');
    expect(modals.documentOrder().at(-1)).toBe('htmlNote');
    expect(modals.isAskingForWindow()).toBe(false);
    dispose();
  });

  it('leaves the order as it is while the window on top is asked about', () => {
    const note = askingWindow(true, 'markdown');
    const { modals, dispose } = openModals(note.guard);
    modals.setMdxPath('/b.mdx');
    modals.setModal({ path: '/a.md' });
    expect(modals.documentOrder().at(-1)).toBe('mdx');
    note.agree();
    expect(modals.documentOrder().at(-1)).toBe('markdown');
    dispose();
  });

  it('asks each window once for an opener that sets several', () => {
    const note = askingWindow(true, 'htmlNote');
    const mdx = askingWindow(true, 'mdx');
    const { modals, dispose } = openModals(note.guard, mdx.guard);
    modals.leavePlacesThen(['htmlNote', 'mdx'], () => modals.setMdxPath('/b.mdx'));
    [note, mdx].forEach((window) => window.agree());
    expect(modals.mdxPath()).toBe('/b.mdx');
    // Agreed for that time only.
    modals.setMdxPath('/c.mdx');
    expect(mdx.pending()).not.toBeNull();
    expect(modals.mdxPath()).toBe('/b.mdx');
    dispose();
  });

  it('opens nothing over unsaved text while the conception changes', async () => {
    const note = askingWindow(true, 'markdown');
    const { modals, dispose } = openModals(note.guard);
    await modals.withConceptionChange(async () => {
      modals.setModal({ path: '/a.md' });
      modals.setMdxPath('/b.mdx');
    });
    expect(note.pending()).toBeNull();
    expect(modals.modal()).toBeNull();
    expect(modals.mdxPath()).toBe('/b.mdx');
    dispose();
  });
});
