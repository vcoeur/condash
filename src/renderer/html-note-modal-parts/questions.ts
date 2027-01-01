import type { NoteAnswer, NoteQuestion } from '@shared/html-note/questions';
import { NOTE_QUESTION_CLASS } from '@shared/html-note/vocabulary';

const QUESTION_SELECTOR = `fieldset.${NOTE_QUESTION_CLASS}`;

/** The question a control of the page belongs to, and what the page now answers. */
export function answerAt(control: Element): { name: string; answer: NoteAnswer } | null {
  const fieldset = control.closest(QUESTION_SELECTOR);
  if (!fieldset) return null;
  const { textarea, inputs } = controlsOf(fieldset);
  const checked = inputs.filter((input) => input.checked);
  return {
    name: questionName(fieldset),
    answer: textarea ? textarea.value : checked.map(({ value }) => value),
  };
}

/** Show an answer in the controls of its question. */
export function showAnswer(page: HTMLElement, name: string, answer: NoteAnswer): void {
  for (const fieldset of page.querySelectorAll(QUESTION_SELECTOR)) {
    if (questionName(fieldset) !== name) continue;
    const { textarea, inputs } = controlsOf(fieldset);
    if (typeof answer === 'string') {
      if (textarea) textarea.value = answer;
    } else {
      for (const input of inputs) input.checked = answer.includes(input.value);
    }
  }
}

/** Take the answers that came with the file out of the page: {@link showAnswer} shows them.
 *  Else the page of a later file would differ from this one wherever an answer was saved. */
export function clearAnswers(page: HTMLElement, questions: readonly NoteQuestion[]): void {
  const names = new Set(questions.map(({ name }) => name));
  for (const fieldset of page.querySelectorAll(QUESTION_SELECTOR)) {
    if (!names.has(questionName(fieldset))) continue;
    const { textarea, inputs } = controlsOf(fieldset);
    textarea?.replaceChildren();
    for (const input of inputs) input.removeAttribute('checked');
  }
}

/** A question may stand inside another one, whose controls are not its own. */
function controlsOf(fieldset: Element) {
  const isOwn = (element: Element): boolean => element.closest(QUESTION_SELECTOR) === fieldset;
  return {
    textarea: [...fieldset.querySelectorAll('textarea')].find(isOwn),
    inputs: [...fieldset.querySelectorAll('input')].filter(isOwn),
  };
}

/** Lock the controls whose answer could not be saved. */
export function lockUnsavableControls(page: HTMLElement, questions: readonly NoteQuestion[]): void {
  const savable = new Set(questions.map(({ name }) => name));
  const controls = page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  for (const control of controls) {
    const fieldset = control.closest(QUESTION_SELECTOR);
    control.disabled = !fieldset || !savable.has(questionName(fieldset));
  }
}

function questionName(fieldset: Element): string {
  return fieldset.getAttribute('name')?.trim() ?? '';
}
