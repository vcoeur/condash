import { createSignal } from 'solid-js';

const STORAGE_KEY = 'condash:settings-modal:subgroup-open';

/** The groups that are open until the user closes them. */
const OPEN_AT_FIRST = ['terminal.Behaviour', 'terminal.Shortcuts'];

function readStored(): Record<string, boolean> {
  try {
    return JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
  } catch {
    return {};
  }
}

/** Which groups of lines are open, kept from one opening of Settings to the next. */
export function createOpenGroups() {
  const [groups, setGroups] = createSignal(readStored());
  const isGroupOpen = (id: string): boolean => groups()[id] ?? OPEN_AT_FIRST.includes(id);
  const setGroupOpen = (id: string, isOpen: boolean): void => {
    const next = setGroups((current) => ({ ...current, [id]: isOpen }));
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // They are only forgotten when Settings closes.
    }
  };
  return { isGroupOpen, setGroupOpen };
}
