import { formatAnswerText } from '@shared/html-note/answer-text';
import type { ExportedNote } from '@shared/html-note/export/build';
import type { NoteAnswer } from '@shared/html-note/questions';
import { NOTE_QUESTION_CLASS } from '@shared/html-note/vocabulary';
import { isSameAnswer } from '../html-note-modal-parts/answers';
import { answerAt } from '../html-note-modal-parts/questions';
import { make } from './elements';

/** A bar that copies the answers which differ from the exported ones. */
export function addAnswersBar(page: HTMLElement, note: ExportedNote, root: ShadowRoot): void {
  const copy = make('button', { type: 'button', className: 'main' }, 'Copy my answers');
  const status = make('p', { role: 'status' });
  root.append(make('div', { className: 'bar' }, copy, status));

  const changedAnswers = (): [string, NoteAnswer][] => {
    const exported = new Map(note.questions.map(({ name, answer }) => [name, answer]));
    return [...page.querySelectorAll(`fieldset.${NOTE_QUESTION_CLASS}`)].flatMap((fieldset) => {
      const current = answerAt(fieldset);
      if (!current || !exported.has(current.name)) return [];
      if (isSameAnswer(current.answer, exported.get(current.name))) return [];
      return [[current.name, current.answer]];
    });
  };
  const update = (): void => {
    const { length } = changedAnswers();
    copy.disabled = length === 0;
    root.host.toggleAttribute('data-has-changes', length > 0);
    status.textContent =
      length === 0
        ? 'Answer a question first.'
        : `${length} new ${length === 1 ? 'answer' : 'answers'}`;
  };
  copy.addEventListener('click', () => {
    let text: string;
    try {
      const answers = Object.fromEntries(changedAnswers());
      text = formatAnswerText({ file: note.file, title: note.title, answers }, note.questions);
    } catch (cause) {
      status.textContent = `Could not copy: ${cause instanceof Error ? cause.message : cause}`;
      return;
    }
    copyText(text).then(
      () => (status.textContent = 'Copied: paste it in a message'),
      () => showText(root, text),
    );
  });
  page.addEventListener('input', update);
  // A browser may fill in what the reader had typed before a reload.
  window.addEventListener('pageshow', update);
  update();
}

/** Rejects where the browser gives a page no clipboard, as some do for a local file. */
async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

function showText(root: ShadowRoot, text: string): void {
  const area = make('textarea', { readOnly: true, value: text, ariaLabel: 'Your answers' });
  const close = make('button', { type: 'button', onclick: () => dialog.close() }, 'Close');
  const dialog = make(
    'dialog',
    { className: 'message', ariaLabel: 'Your answers' },
    make('p', {}, 'This browser does not let the page copy. Copy this text yourself:'),
    area,
    close,
  );
  dialog.addEventListener('close', () => dialog.remove());
  root.append(dialog);
  dialog.showModal();
  area.focus();
  area.select();
}
