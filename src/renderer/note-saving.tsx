import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
  untrack,
  type Accessor,
} from 'solid-js';
import { Button } from './actions';
import { readDisk } from './disk-state';
import type { WindowGuard } from './hooks/window-guards';
import { keepFocusInField } from './modal-helpers';
import {
  createNoteSaver,
  type NoteCopy,
  type NoteDisk,
  type NoteSaver,
  type NoteText,
} from './note-saver';

const noteDisk: NoteDisk = {
  write: (path, expected, next) => window.condash.saveNote(path, expected, next),
  read: readDisk,
  createCopy: (path, text) => window.condash.createConflictCopy(path, text),
  giveUp: (path) => void window.condash.giveUpNoteSave(path).catch(() => undefined),
};

/** What a window tells its host about the copy it goes on in. */
export interface CopyListener {
  /** The window shows this file from now on, in place of the note: same text, same caret. */
  onGoOnInCopy?: (path: string) => void;
  /** The window closes, or shows something else, before the user could read about the copy. */
  onLeaveCopy?: (copy: NoteCopy) => void;
}

interface NoteWindow<Request extends { path: string }> extends Omit<NoteText, 'path'> {
  /** What the host asks the window to show. Another object is another note, or the same one
   *  read anew. */
  request: () => Request;
  host: CopyListener;
}

interface NoteSaving<Request> {
  saver: NoteSaver;
  /** The request the window was opened with: it stays while the window goes on in a copy. */
  opened: Accessor<Request>;
  copy: Accessor<NoteCopy | null>;
  /** Save, then take the note away. */
  leaveThen: (leave: () => void) => void;
  /** The question of the window for its guard. */
  question: NonNullable<WindowGuard['question']>;
}

/** Wires the saver of a note window to the disk, and to what can take the window away. */
export function createNoteSaving<Request extends { path: string }>(
  note: NoteWindow<Request>,
): NoteSaving<Request> {
  const [copy, setCopy] = createSignal<NoteCopy | null>(null);
  const saver = createNoteSaver(noteDisk, {
    path: () => untrack(note.request).path,
    isChanged: note.isChanged,
    texts: note.texts,
    onSaved: note.onSaved,
    merge: note.merge,
    onCopied: (made) =>
      batch(() => {
        // When the copy itself was deleted, the line still tells about the note.
        const original = (made.original === 'deleted' && copy()?.original) || made.original;
        setCopy({ ...made, original });
        note.onCopied(made);
        note.host.onGoOnInCopy?.(made.path);
      }),
  });
  onCleanup(saver.reset);

  const opened = createMemo<Request>((before) => {
    const request = note.request();
    if (before && untrack(copy)?.path === request.path) return before;
    setCopy(null);
    saver.reset();
    return request;
  });

  const leaveThen = (leave: () => void): void => {
    const before = copy();
    saver.leaveThen(() => {
      const made = copy();
      if (made && made !== before) note.host.onLeaveCopy?.(made);
      leave();
    });
  };

  // A request of the window itself gives way to one that comes from outside.
  const [isAsked, setAsked] = createSignal(false);
  createEffect(() => {
    if (!saver.isLeaving()) setAsked(false);
  });
  return {
    saver,
    opened,
    copy,
    leaveThen: (leave) => {
      setAsked(false);
      leaveThen(leave);
    },
    question: {
      ask: (leave) => {
        setAsked(true);
        leaveThen(leave);
      },
      isAsking: () => isAsked() && saver.isLeaving(),
    },
  };
}

/** What the user has to know about the saves, under the bar of the window. */
export function SavingNotices(props: {
  saver: NoteSaver;
  copy: NoteCopy | null;
  onCopyText: () => void;
  onOpenOriginal: () => void;
}) {
  return (
    <>
      <Show when={props.saver.failure()}>
        {(reason) => (
          <div class="note-strip note-strip--failed">
            <span class="note-strip-message" role="alert">
              Your last changes are not saved: {reason()}.
            </span>
            <Button
              variant="default"
              onMouseDown={keepFocusInField}
              onClick={() => void props.saver.save()}
            >
              Try again
            </Button>
            <Button variant="default" onMouseDown={keepFocusInField} onClick={props.onCopyText}>
              Copy my text
            </Button>
            <Show when={props.saver.canDiscard()}>
              <Button variant="default" tone="danger" onClick={props.saver.discard}>
                Discard
              </Button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={props.copy}>
        {(copy) => (
          <div class="note-strip">
            <span class="note-strip-message" role="status">
              {copy().original === 'changed'
                ? 'The note also changed on disk. You are now writing in a copy.'
                : 'The note was deleted on disk. You are now writing in a copy.'}
            </span>
            <Show when={copy().original === 'changed'}>
              <Button variant="default" onClick={props.onOpenOriginal}>
                Open the other version
              </Button>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}
