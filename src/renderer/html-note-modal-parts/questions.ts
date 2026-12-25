import type { NoteAnswer, NoteQuestion } from '@shared/html-note/questions';
import { NOTE_QUESTION_CLASS } from '@shared/html-note/vocabulary';

const QUESTION_SELECTOR = `fieldset.${NOTE_QUESTION_CLASS}`;

/** Drafts that differ from what the note holds: what a save has to write. */
export function unsavedAnswers(
  drafts: Record<string, NoteAnswer>,
  questions: readonly NoteQuestion[],
): Record<string, NoteAnswer> {
  const saved = new Map(questions.map(({ name, answer }) => [name, answer]));
  return Object.fromEntries(
    Object.entries(drafts).filter(
      ([name, draft]) => JSON.stringify(draft) !== JSON.stringify(saved.get(name)),
    ),
  );
}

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

/** A question may stand inside another one, whose controls are not its own. */
function controlsOf(fieldset: Element) {
  const isOwn = (element: Element): boolean => element.closest(QUESTION_SELECTOR) === fieldset;
  return {
    textarea: [...fieldset.querySelectorAll('textarea')].find(isOwn),
    inputs: [...fieldset.querySelectorAll('input')].filter(isOwn),
  };
}

/**
 * Sort the drafts for a note that changed on disk: those its questions still
 * take, and what no question or option is left for.
 */
export function carryOver(
  drafts: Record<string, NoteAnswer>,
  questions: readonly NoteQuestion[],
): { kept: Record<string, NoteAnswer>; lost: Record<string, NoteAnswer> } {
  const kept: Record<string, NoteAnswer> = {};
  const lost: Record<string, NoteAnswer> = {};
  for (const [name, draft] of Object.entries(drafts)) {
    const question = questions.find((candidate) => candidate.name === name);
    const isText = typeof draft === 'string';
    if (!question || isText !== (question.mode === 'text')) {
      lost[name] = draft;
    } else if (isText) {
      kept[name] = draft;
    } else {
      const options = question.options.map(({ value }) => value);
      const found = draft.filter((value) => options.includes(value));
      const fits = question.mode === 'multiple' || found.length <= 1;
      if (fits && (found.length > 0 || draft.length === 0)) kept[name] = found;
      if (!fits) lost[name] = draft;
      else if (found.length < draft.length) {
        lost[name] = draft.filter((value) => !options.includes(value));
      }
    }
  }
  return { kept, lost };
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
