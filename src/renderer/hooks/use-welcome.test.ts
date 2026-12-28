/**
 * Regression test for the template-init welcome-marker race. The one-shot
 * effect in `use-welcome` persists `welcome.initShown = true` the instant
 * `welcomeInitPending` flips, so `handleTemplateInit` must land the `false`
 * marker on disk BEFORE flipping the signal — flipping first makes the two
 * `updateSettings` calls race (concurrent read-modify-write, last finisher
 * wins) and the shown-marker can be clobbered, re-showing the welcome on
 * every launch. Surfaced by the tree-reload activation gate (B2a), which
 * removed a second, accidental effect re-fire that used to write `true`
 * again after the dust settled (first-run-onboarding.spec.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, createSignal } from 'solid-js';

const getBootstrap = vi.hoisted(() => vi.fn());
vi.mock('../bootstrap', () => ({ getBootstrap }));

import { useWelcome } from './use-welcome';

/** Solid effects are scheduled, not synchronous — let them run. */
const flushEffects = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const setWelcomeInitShown = vi.fn();
const flashToast = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.clearAllMocks();
  // Bootstrap reports the marker already shown, so only handleTemplateInit
  // can flip the pending signal in these tests.
  getBootstrap.mockResolvedValue({ welcomeDismissed: false, welcomeInitShown: true });
  vi.stubGlobal('window', {
    condash: { setWelcomeInitShown, setWelcomeDismissed: vi.fn().mockResolvedValue(undefined) },
  });
});

function bootWelcome(loaded = true) {
  const [conceptionPath] = createSignal<string | null>('/c');
  const [projectsLoaded, setProjectsLoaded] = createSignal(loaded);
  let welcome!: ReturnType<typeof useWelcome>;
  const dispose = createRoot((disposeRoot) => {
    welcome = useWelcome({
      conceptionPath,
      projectsLoaded,
      projects: () => [],
      knowledgeIsEmpty: () => true,
      setHelpDoc: () => {},
      flashToast,
    });
    return disposeRoot;
  });
  return { welcome, dispose, setProjectsLoaded };
}

describe('useWelcome — handleTemplateInit sequences the marker writes', () => {
  it('flips the pending signal only after the false-write resolves', async () => {
    const write = deferred();
    setWelcomeInitShown.mockReturnValue(write.promise);
    const { welcome, dispose } = bootWelcome();
    await flushEffects();

    welcome.handleTemplateInit();

    // The false-write is in flight; pending must NOT have flipped yet, so
    // the effect cannot have fired a racing true-write.
    expect(setWelcomeInitShown).toHaveBeenCalledTimes(1);
    expect(setWelcomeInitShown).toHaveBeenNthCalledWith(1, false);
    await flushEffects();
    expect(setWelcomeInitShown).toHaveBeenCalledTimes(1);

    // Once the false-write lands, pending flips and the effect persists true.
    write.resolve();
    await flushEffects();
    expect(setWelcomeInitShown).toHaveBeenNthCalledWith(2, true);
    dispose();
  });

  it('still flips the pending signal when the false-write rejects', async () => {
    setWelcomeInitShown.mockRejectedValue(new Error('ipc down'));
    const { welcome, dispose } = bootWelcome();
    await flushEffects();

    welcome.handleTemplateInit();
    await flushEffects();

    // Rejection still flips pending (the welcome shows; the marker just
    // won't persist) — and the effect then attempts the true-write.
    expect(setWelcomeInitShown).toHaveBeenCalledWith(false);
    expect(setWelcomeInitShown).toHaveBeenCalledWith(true);
    expect(flashToast).toHaveBeenCalledTimes(1);
    dispose();
  });
});

describe('useWelcome — a dismissal that is not saved', () => {
  it('stays on screen for the session, and is reported', async () => {
    const { welcome, dispose } = bootWelcome();
    await flushEffects();
    vi.mocked(window.condash.setWelcomeDismissed).mockRejectedValue(new Error('broken file'));
    welcome.handleWelcomeDismiss();
    await flushEffects();
    expect(welcome.shouldShowWelcome()).toBe(false);
    expect(flashToast).toHaveBeenCalledWith(expect.stringContaining('broken file'), 'error');
    dispose();
  });
});

describe('useWelcome — hiding for the session', () => {
  it('hides the welcome on screen without saving a dismissal', async () => {
    const { welcome, dispose } = bootWelcome();
    await flushEffects();
    expect(welcome.shouldShowWelcome()).toBe(true);

    welcome.hideWelcomeForSession();

    expect(welcome.shouldShowWelcome()).toBe(false);
    expect(window.condash.setWelcomeDismissed).not.toHaveBeenCalled();
    dispose();
  });

  it('stays away when a pane was chosen before the projects loaded', async () => {
    const { welcome, dispose, setProjectsLoaded } = bootWelcome(false);
    await flushEffects();

    welcome.hideWelcomeForSession();
    setProjectsLoaded(true);

    expect(welcome.shouldShowWelcome()).toBe(false);
    dispose();
  });

  it('shows again after a template init', async () => {
    setWelcomeInitShown.mockResolvedValue(undefined);
    const { welcome, dispose } = bootWelcome();
    await flushEffects();
    welcome.hideWelcomeForSession();

    welcome.handleTemplateInit();
    await flushEffects();

    expect(welcome.shouldShowWelcome()).toBe(true);
    expect(setWelcomeInitShown).toHaveBeenLastCalledWith(true);
    dispose();
  });
});
