import { createComputed, createSignal, on, Show, type Accessor, type Setter } from 'solid-js';
import { Button } from './actions';

/** How the file of a window compares with what the window shows. */
export type DiskState = 'same' | 'changed' | 'deleted';

/** @param path The file of the window: another one starts afresh. */
export function createDiskState(path: () => string): [Accessor<DiskState>, Setter<DiskState>] {
  const [diskState, setDiskState] = createSignal<DiskState>('same');
  createComputed(on(path, () => setDiskState('same'), { defer: true }));
  return [diskState, setDiskState];
}

export const isMissing = async (path: string): Promise<boolean> =>
  (await window.condash.locateInConception(path)) === 'missing';

/** @returns The text of a file, null when it is gone, undefined when it cannot be read now. */
export async function readDisk(path: string): Promise<string | null | undefined> {
  try {
    const text = await window.condash.readNote(path).catch(() => undefined);
    // A file that is gone reads as an empty text.
    return text || !(await isMissing(path)) ? text : null;
  } catch {
    return undefined;
  }
}

/** An empty file is most often one that a program is writing: the last text stays on show
 *  until the next change, or until the reader asks for it. */
export const isBeingWritten = (text: string | undefined, shown: string | undefined): boolean =>
  text === '' && Boolean(shown);

/** A text that was saved is on disk no more once its file is deleted. */
export const savedOnDisk = <State extends string | null>(
  state: State,
  diskState: DiskState,
): State | null => (state === 'saved' && diskState === 'deleted' ? null : state);

/** For a deleted file with unsaved edits: they have no file to go to, and Reload none to read. */
export function DeletedUnderEdits() {
  return (
    <div class="modal-error" role="alert">
      The file was deleted, so it cannot be saved. Copy your text first.
    </div>
  );
}

/** Says in the header of a window that its file is not what is on show. */
export function DiskNotice(props: {
  state: DiskState;
  isBusy?: boolean;
  onReload: () => void;
  reloadTitle?: string;
}) {
  return (
    <Show when={props.state !== 'same'}>
      <span
        class="modal-banner--warn"
        role="status"
        title={props.state === 'deleted' ? 'The window keeps the last content it had' : undefined}
      >
        {props.state === 'deleted' ? 'Deleted on disk' : 'Changed on disk'}
      </span>
      <Show when={props.state === 'changed'}>
        <Button
          variant="default"
          class="btn--modal-head btn--modal-head-text"
          onClick={() => props.onReload()}
          disabled={props.isBusy}
          aria-label="Reload"
          title={props.reloadTitle ?? 'Reload from disk'}
        >
          Reload
        </Button>
      </Show>
    </Show>
  );
}
