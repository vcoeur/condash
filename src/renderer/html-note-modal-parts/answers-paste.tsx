import { createSignal, For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { NoteAnswer, NoteQuestion } from '@shared/html-note/questions';
import { ActionBar, Button } from '../actions';
import type { GuardWindow } from '../hooks/window-guards';
import { Modal } from '../modal';
import { isSameAnswer, type PastedAnswer } from './answers';

const MAX_PROBLEM_LENGTH = 400;

interface AcceptedPaste {
  ok: true;
  pasted: PastedAnswer[];
  /** Resolves to what went wrong, or to null. */
  save: () => Promise<string | null>;
}
export type CheckedPaste = AcceptedPaste | { ok: false; problem: string };

/**
 * Brings the answers from an exported note back: the reader pastes the text,
 * sees what each answer replaces, then confirms. Portalled, like every dialog
 * opened from the note's window.
 */
export function AnswersPasteDialog(props: {
  onCheck: (text: string) => Promise<CheckedPaste>;
  onClose: () => void;
  guardWindow: GuardWindow;
}) {
  let dialogBody!: HTMLDivElement;
  let textarea: HTMLTextAreaElement | undefined;
  let review: HTMLParagraphElement | undefined;
  const [text, setText] = createSignal('');
  const [accepted, setAccepted] = createSignal<AcceptedPaste | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [work, setWork] = createSignal<'check' | 'save' | null>(null);

  props.guardWindow({
    // It goes with the note it was opened from.
    place: 'htmlNote',
    element: () => dialogBody,
    hasUnsaved: () => text().trim() !== '',
  });

  const check = async (): Promise<void> => {
    setWork('check');
    setProblem(null);
    const checked = await props.onCheck(text());
    setWork(null);
    if (checked.ok) {
      setAccepted(checked);
      review?.focus();
    } else {
      showProblem(checked.problem);
    }
  };
  const save = async (paste: AcceptedPaste): Promise<void> => {
    setWork('save');
    const failure = await paste.save();
    setWork(null);
    if (failure === null) return;
    goBack();
    showProblem(failure);
  };
  const goBack = (): void => {
    setAccepted(null);
    textarea?.focus();
  };
  // The names in it come from the pasted text, and can be of any length.
  const showProblem = (message: string): void => {
    setProblem(
      message.length > MAX_PROBLEM_LENGTH ? `${message.slice(0, MAX_PROBLEM_LENGTH)}…` : message,
    );
  };
  const close = (): void => {
    if (work() !== 'save') props.onClose();
  };
  const changesNothing = (paste: AcceptedPaste): boolean =>
    paste.pasted.every(
      ({ question, answer, unsaved }) => unsaved === null && isSameAnswer(question.answer, answer),
    );

  return (
    <Portal mount={document.body}>
      <Modal
        class="html-note-paste"
        ariaLabel="Paste answers"
        title="Paste answers"
        onClose={close}
        firstFocus={() => textarea}
      >
        <div class="html-note-paste-body" ref={dialogBody}>
          <Show
            when={accepted()}
            fallback={
              <>
                <label for="html-note-paste-text">
                  Paste the text that came back from an exported copy of this note:
                </label>
                <textarea
                  id="html-note-paste-text"
                  ref={textarea}
                  spellcheck={false}
                  readOnly={work() !== null}
                  value={text()}
                  onInput={(event) => setText(event.currentTarget.value)}
                />
                <Show when={problem()}>
                  <p class="html-note-paste-problem" role="alert">
                    {problem()}
                  </p>
                </Show>
                <ActionBar>
                  <Button variant="default" onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => void check()}
                    disabled={text().trim() === '' || work() !== null}
                  >
                    Check answers
                  </Button>
                </ActionBar>
              </>
            }
          >
            {(paste) => (
              <>
                <p ref={review} tabindex={-1}>
                  {changesNothing(paste())
                    ? 'The note already holds these answers.'
                    : 'Nothing is saved yet. Saving changes these answers in the note:'}
                </p>
                <ul class="html-note-paste-list">
                  <For each={paste().pasted}>{(answer) => <PastedRow {...answer} />}</For>
                </ul>
                <ActionBar>
                  <Button variant="default" onClick={goBack} disabled={work() !== null}>
                    Back
                  </Button>
                  <Button variant="default" onClick={close} disabled={work() !== null}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => void save(paste())}
                    disabled={changesNothing(paste()) || work() !== null}
                  >
                    Save to the note
                  </Button>
                </ActionBar>
              </>
            )}
          </Show>
        </div>
      </Modal>
    </Portal>
  );
}

function PastedRow(props: PastedAnswer) {
  return (
    <li>
      <strong>{props.question.legend || props.question.name}</strong>
      <dl>
        <dt>In the note</dt>
        <dd>{readable(props.question, props.question.answer)}</dd>
        <dt>Pasted</dt>
        <dd>
          {isSameAnswer(props.question.answer, props.answer)
            ? 'The same answer'
            : readable(props.question, props.answer)}
        </dd>
        <Show when={props.unsaved !== null}>
          <dt class="replaced">Replaces your unsaved answer</dt>
          <dd class="replaced">{readable(props.question, props.unsaved!)}</dd>
        </Show>
      </dl>
    </li>
  );
}

function readable(question: NoteQuestion, answer: NoteAnswer): string {
  if (answer.length === 0) return 'No answer';
  if (typeof answer === 'string') return answer;
  const labels = new Map(question.options.map(({ value, label }) => [value, label]));
  return answer.map((value) => labels.get(value) || value).join('\n');
}
