import { Show } from 'solid-js';
import { Button } from '../actions';
import { keepFocusInField } from '../modal-helpers';

/** The user's version of a note, in which a program replaced typed text. */
export interface KeptVersion {
  /** The path of the note. */
  note: string;
  text: string;
  /** Null when it could not be written: only the window has it then. */
  file: string | null;
}

/** Writes the user's version outside the notes. It never fails: the window has the text too. */
export async function keepVersion(note: string, text: string): Promise<KeptVersion> {
  const file = await window.condash.keepReplacedText(note, text).catch(() => null);
  return { note, text, file };
}

/** The line about the oldest version that was kept, and its text when the user asks for it. */
export function KeptVersionLine(props: {
  version: KeptVersion;
  count: number;
  isShown: boolean;
  onToggle: () => void;
  onCopy: () => void;
  onDismiss: () => void;
}) {
  return (
    <>
      <div class="note-strip note-strip--kept">
        <span class="note-strip-message" role="alert" title={props.version.file ?? undefined}>
          A program replaced text that you typed in {props.version.note.split('/').pop()}.{' '}
          {props.version.file === null
            ? 'Your version could not be written to the disk: only this window has it.'
            : 'Your version is kept.'}
          {props.count > 1 ? ` This is the oldest of ${props.count} versions.` : ''}
        </span>
        <Button
          variant="default"
          aria-expanded={props.isShown}
          onMouseDown={keepFocusInField}
          onClick={props.onToggle}
        >
          {props.isShown ? 'Hide my version' : 'Show my version'}
        </Button>
        <Button variant="default" onMouseDown={keepFocusInField} onClick={props.onCopy}>
          Copy my text
        </Button>
        <Button variant="default" onMouseDown={keepFocusInField} onClick={props.onDismiss}>
          Dismiss
        </Button>
      </div>
      <Show when={props.isShown}>
        <pre class="note-kept-text" role="region" aria-label="My version" tabIndex={0}>
          {props.version.text}
        </pre>
      </Show>
    </>
  );
}
