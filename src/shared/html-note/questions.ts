/**
 * Questions in a note, and saving their answers. An answer lives in the note
 * itself: the `checked` attribute of an option, or the text of a `<textarea>`.
 * Saving edits only those characters, so a git diff shows the answer alone.
 */
import {
  attributeValue,
  classNamesOf,
  isElement,
  isHtmlElement,
  parseNoteSource,
  quote,
  textContent,
  walkNodes,
  type NoteDocument,
  type NoteElement,
} from './source';
import { asciiLowerCase } from './policy';
import { NOTE_QUESTION_CLASS } from './vocabulary';

export type NoteQuestionMode = 'single' | 'multiple' | 'text';

/** The chosen option values, or the text of a free-text question. */
export type NoteAnswer = string[] | string;

export interface NoteQuestionOption {
  value: string;
  label: string;
}

export interface NoteQuestion {
  name: string;
  legend: string;
  mode: NoteQuestionMode;
  /** Empty for a free-text question. */
  options: NoteQuestionOption[];
  /** An array for `single` (one value at most) and `multiple`, a string for `text`. */
  answer: NoteAnswer;
}

export type ApplyAnswersResult = { ok: true; source: string } | { ok: false; errors: string[] };

interface SourceOption extends NoteQuestionOption {
  input: NoteElement;
}

interface QuestionProblem {
  message: string;
  element: NoteElement;
}

/** A question as found in the source. With a problem, it cannot be saved. */
interface SourceQuestion extends NoteQuestion {
  fieldset: NoteElement;
  options: SourceOption[];
  textarea: NoteElement | null;
  problems: QuestionProblem[];
}

/** The labels of one question, read once: reading them for each input takes quadratic time. */
interface Labels {
  texts: Map<NoteElement, string>;
  textsByInputId: Map<string, string>;
}

interface SourceEdit {
  start: number;
  end: number;
  text: string;
}

/**
 * The questions of a note, in order. One that the checker reports an error for
 * is left out, since its answer could not be saved.
 */
export function extractQuestions(source: string): NoteQuestion[] {
  return savableQuestions(source).map(({ name, legend, mode, options, answer }) => ({
    name,
    legend,
    mode,
    options: options.map(({ value, label }) => ({ value, label })),
    answer,
  }));
}

/**
 * Whether bytes were lost when the file was read as UTF-8. Saving such a text
 * would write the loss back, so an editor should refuse to.
 */
export function hasReplacementCharacter(source: string): boolean {
  return source.includes('\ufffd');
}

/**
 * Write answers into a note.
 *
 * @param answers question name → answer; questions left out keep theirs
 * @returns the new source, or every reason why nothing was changed
 */
export function applyAnswers(
  source: string,
  answers: Readonly<Record<string, NoteAnswer>>,
): ApplyAnswersResult {
  const questions = savableQuestions(source);
  const errors: string[] = [];
  const edits: SourceEdit[] = [];
  const expected = new Map(questions.map((question) => [question.name, question.answer]));

  for (const [name, answer] of Object.entries(answers)) {
    const question = questions.find((candidate) => candidate.name === name);
    if (!question) {
      errors.push(`question ${quote(name)} is not in this note, or has an error`);
      continue;
    }
    const problem = answerProblem(question, answer);
    if (problem !== null) {
      errors.push(`question ${quote(name)}: ${problem}`);
      continue;
    }
    if (typeof answer === 'string') {
      const text = answer.replace(/\r\n?/g, '\n');
      expected.set(name, text);
      edits.push(...textEdits(source, question, text));
    } else {
      expected.set(name, valuesInOrder(question, answer));
      edits.push(...choiceEdits(source, question, answer));
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  if (edits.length === 0) return { ok: true, source };

  const updated = applyEdits(source, edits);
  // Reading the result back turns any odd markup the edits did not foresee into
  // a refused save instead of a damaged note.
  const saved = new Map(
    savableQuestions(updated).map((question) => [question.name, question.answer]),
  );
  if (JSON.stringify([...saved]) !== JSON.stringify([...expected])) {
    return { ok: false, errors: ['the markup of a question prevents saving its answer'] };
  }
  return { ok: true, source: updated };
}

function savableQuestions(source: string): SourceQuestion[] {
  return findQuestions(parseNoteSource(source)).filter(
    (question) => question.problems.length === 0,
  );
}

/** Every question of a parsed note, with what is wrong with it. */
export function findQuestions(document: NoteDocument): SourceQuestion[] {
  const questions: SourceQuestion[] = [];
  walkNodes(document, (node) => {
    if (isElement(node) && isQuestion(node)) questions.push(readQuestion(node));
  });

  const nameCounts = new Map<string, number>();
  for (const { name } of questions) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  for (const { name, fieldset, problems } of questions) {
    if (name !== '' && nameCounts.get(name)! > 1) {
      problems.push({
        message: `question name ${quote(name)} is used more than once`,
        element: fieldset,
      });
    }
  }
  return questions;
}

function isQuestion(element: NoteElement): boolean {
  return (
    isHtmlElement(element) &&
    element.tagName === 'fieldset' &&
    classNamesOf(element).includes(NOTE_QUESTION_CLASS)
  );
}

function readQuestion(fieldset: NoteElement): SourceQuestion {
  const inputs: NoteElement[] = [];
  const textareas: NoteElement[] = [];
  const labels: Labels = { texts: new Map(), textsByInputId: new Map() };
  let legend = '';
  walkNodes(fieldset, (node) => {
    if (!isElement(node) || !isHtmlElement(node)) return;
    if (isQuestion(node)) return false;
    if (node.tagName === 'input') inputs.push(node);
    if (node.tagName === 'textarea') textareas.push(node);
    if (node.tagName === 'legend' && legend === '') legend = visibleText(node);
    if (node.tagName === 'label') addLabel(labels, node);
  });

  const name = attributeValue(fieldset, 'name')?.trim() ?? '';
  const inputTypes = new Set(inputs.map(inputType));
  const mode: NoteQuestionMode =
    textareas.length > 0 ? 'text' : inputTypes.has('checkbox') ? 'multiple' : 'single';
  const options = inputs.map((input) => ({
    value: attributeValue(input, 'value') ?? '',
    label: labelOf(input, fieldset, labels),
    input,
  }));

  const problems: QuestionProblem[] = [];
  if (name === '') problems.push({ message: 'question without a name', element: fieldset });
  const controlKinds = inputTypes.size + textareas.length;
  if (controlKinds !== 1 || (inputs.length > 0 && !isChoiceType(inputType(inputs[0])))) {
    problems.push({
      message: 'a question needs radio options, checkbox options or one textarea, not a mix',
      element: fieldset,
    });
  }
  problems.push(...optionProblems(name, options));
  for (const textarea of textareas) {
    // Its text would run to the end of the file, and saving would replace it all.
    if (!textarea.sourceCodeLocation?.endTag) {
      problems.push({ message: 'textarea is not closed', element: textarea });
    }
  }

  const checked = options.filter(({ input }) => isChecked(input));
  const answer =
    mode === 'text'
      ? textContent(textareas[0])
      : // A browser keeps the last checked radio of a group.
        (mode === 'single' ? checked.slice(-1) : checked).map(({ value }) => value);

  const textarea = textareas[0] ?? null;
  return { name, legend, mode, options, answer, fieldset, textarea, problems };
}

function optionProblems(name: string, options: SourceOption[]): QuestionProblem[] {
  const problems: QuestionProblem[] = [];
  const seen = new Set<string>();
  for (const { value, input } of options) {
    if (value === '') {
      problems.push({ message: 'question option without a value', element: input });
    } else if (seen.has(value)) {
      problems.push({ message: `option value ${quote(value)} is used twice`, element: input });
    }
    seen.add(value);
    // Browsers group radios by this name; without it several can be chosen.
    if (inputType(input) === 'radio' && name !== '' && attributeValue(input, 'name') !== name) {
      problems.push({ message: `radio option needs name=${quote(name)}`, element: input });
    }
  }
  return problems;
}

/** The type of an input as a browser reads it; `text` when it is missing. */
export function inputType(input: NoteElement): string {
  return asciiLowerCase(attributeValue(input, 'type') ?? 'text');
}

function isChoiceType(type: string): boolean {
  return type === 'radio' || type === 'checkbox';
}

function addLabel(labels: Labels, label: NoteElement): void {
  const text = visibleText(label);
  labels.texts.set(label, text);
  const inputId = attributeValue(label, 'for');
  if (inputId !== null) labels.textsByInputId.set(inputId, text);
}

function labelOf(input: NoteElement, fieldset: NoteElement, labels: Labels): string {
  for (let node = input.parentNode; node !== null && node !== fieldset; ) {
    if (!isElement(node)) break;
    const text = labels.texts.get(node);
    if (text !== undefined) return text;
    node = node.parentNode;
  }
  const id = attributeValue(input, 'id');
  return (id !== null && labels.textsByInputId.get(id)) || '';
}

function visibleText(element: NoteElement): string {
  return textContent(element).replace(/\s+/g, ' ').trim();
}

function answerProblem(question: SourceQuestion, answer: NoteAnswer): string | null {
  if (question.mode === 'text') {
    if (typeof answer !== 'string') return 'expects text, not options';
    if (answer.includes('\0')) {
      return 'the text holds a NUL character, which a note cannot keep: remove it first';
    }
    // Half a surrogate pair is written to a file as U+FFFD too.
    return /[\ufffd\p{Surrogate}]/u.test(answer)
      ? 'the text holds the character "\ufffd", which stands for lost text: remove it first'
      : null;
  }
  if (typeof answer === 'string') return 'expects options, not text';
  const known = new Set(question.options.map(({ value }) => value));
  const unknown = answer.filter((value) => !known.has(value));
  if (unknown.length > 0) return `unknown option ${unknown.map(quote).join(', ')}`;
  if (question.mode === 'single' && new Set(answer).size > 1) return 'takes one option only';
  const malformed = question.options.find(
    ({ value, input }) => answer.includes(value) !== isChecked(input) && hasStrayEquals(input),
  );
  if (malformed) {
    return `option ${quote(malformed.value)} has a stray "=" in its <input>: remove it first`;
  }
  return null;
}

function isChecked(input: NoteElement): boolean {
  return attributeValue(input, 'checked') !== null;
}

/** In `<input =x>`, whatever a changed `checked` leaves before the `=x` takes it as its value. */
function hasStrayEquals(input: NoteElement): boolean {
  return input.attrs.some(({ name }) => name.startsWith('='));
}

function valuesInOrder(question: SourceQuestion, answer: string[]): string[] {
  return question.options.map(({ value }) => value).filter((value) => answer.includes(value));
}

function choiceEdits(source: string, question: SourceQuestion, answer: string[]): SourceEdit[] {
  const edits: SourceEdit[] = [];
  for (const { value, input } of question.options) {
    const shouldBeChecked = answer.includes(value);
    if (shouldBeChecked && !isChecked(input)) edits.push(addChecked(input));
    if (!shouldBeChecked && isChecked(input)) edits.push(removeChecked(source, input));
  }
  return edits;
}

/**
 * Right after the tag name is the one place where an attribute always fits:
 * at the end, `value=app/>` would take it into the value.
 */
function addChecked(input: NoteElement): SourceEdit {
  const position = input.sourceCodeLocation!.startOffset + '<input'.length;
  return { start: position, end: position, text: ' checked' };
}

/** parse5 gives the position of the first `checked` only, so a repeated one takes another turn. */
function removeChecked(source: string, input: NoteElement): SourceEdit {
  const start = input.sourceCodeLocation!.startOffset;
  const end = tagEnd(input);
  let tag = source.slice(start, end);
  for (let next = withoutChecked(tag); next !== null; next = withoutChecked(tag)) tag = next;
  return { start, end, text: tag };
}

/** The tag of an input without its first `checked`, or null when it has none. */
function withoutChecked(tag: string): string | null {
  let location: { startOffset: number; endOffset: number } | undefined;
  walkNodes(parseNoteSource(tag), (node) => {
    if (isElement(node)) location ??= node.sourceCodeLocation?.attrs?.checked;
  });
  if (!location) return null;
  let { startOffset: start, endOffset: end } = location;
  // parse5 ends the position at the name when another attribute touches the
  // closing quote, as in `checked="x"disabled`.
  if (!tag.slice(start, end).includes('=')) {
    const value = /^[ \t\r\n\f]*=[ \t\r\n\f]*(?:"[^"]*"|'[^']*')/.exec(tag.slice(end));
    end += value?.[0].length ?? 0;
  }
  // The space before goes too, unless it is what separates the neighbours.
  if (/[ \t\r\n\f>]/.test(tag[end])) {
    while (/[ \t\r\n\f]/.test(tag[start - 1])) start -= 1;
  }
  return tag.slice(0, start) + tag.slice(end);
}

function tagEnd(element: NoteElement): number {
  const location = element.sourceCodeLocation!;
  return location.startTag?.endOffset ?? location.endOffset;
}

function textEdits(source: string, question: SourceQuestion, text: string): SourceEdit[] {
  if (question.answer === text) return [];
  const textarea = question.textarea!;
  const start = tagEnd(textarea);
  const end = textarea.sourceCodeLocation!.endTag!.startOffset;
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // HTML ignores one line break right after <textarea>.
  const content = escaped.startsWith('\n') ? `\n${escaped}` : escaped;
  const lineBreak = source.includes('\r\n') ? '\r\n' : '\n';
  return [{ start, end, text: content.replace(/\n/g, lineBreak) }];
}

function applyEdits(source: string, edits: SourceEdit[]): string {
  let updated = source;
  for (const { start, end, text } of [...edits].sort((a, b) => b.start - a.start)) {
    updated = updated.slice(0, start) + text + updated.slice(end);
  }
  return updated;
}
