import { createEffect, createSignal } from 'solid-js';
import type { OpenWithSlots, TerminalPrefs } from '@shared/types';
import { getBootstrap } from '../bootstrap';

export interface UseConfigBindingsDeps {
  conceptionPath: () => string | null;
}

export interface UseConfigBindings {
  openWithSlots: () => OpenWithSlots;
  terminalPrefs: () => TerminalPrefs | undefined;
  reloadConfig: () => Promise<void>;
}

/** Open With slots + terminal prefs are config-bound — they change only
 *  on a `'config'` tree event or a save in Settings, whose global file is not
 *  watched. Plain signals keep them out of the Suspense/resource graph so a knowledge edit
 *  doesn't refetch them. */
export function useConfigBindings(deps: UseConfigBindingsDeps): UseConfigBindings {
  const [openWithSlots, setOpenWithSlots] = createSignal<OpenWithSlots>({});
  const [terminalPrefs, setTerminalPrefs] = createSignal<TerminalPrefs | undefined>(undefined);

  let lastRead = 0;
  /** Show what `read` gives, unless a later read has started. */
  const show = async (
    read: () => Promise<[OpenWithSlots, TerminalPrefs | undefined]>,
  ): Promise<void> => {
    const ownRead = ++lastRead;
    const [slots, prefs] = await read();
    if (ownRead !== lastRead) return;
    setOpenWithSlots(slots);
    setTerminalPrefs(prefs);
  };

  const reloadConfig = (): Promise<void> =>
    show(() =>
      deps.conceptionPath()
        ? Promise.all([window.condash.listOpenWith(), window.condash.termGetPrefs()])
        : Promise.resolve([{}, undefined]),
    );

  // The boot bundle already has them for the first conception, and for that moment only:
  // later, even on the way back to that conception, they are read again.
  let isFirst = true;
  const readFirst = async (path: string): Promise<void> => {
    const boot = await getBootstrap();
    if (deps.conceptionPath() !== path || lastRead > 0) return;
    if (path === boot.conceptionPath) await show(async () => [boot.openWith, boot.terminalPrefs]);
    else await reloadConfig();
  };

  createEffect(() => {
    const path = deps.conceptionPath();
    if (path && isFirst) {
      isFirst = false;
      void readFirst(path);
    } else if (!isFirst) void reloadConfig();
  });

  return { openWithSlots, terminalPrefs, reloadConfig };
}
