import type { AnswerText } from '@shared/html-note/answer-text';
import type { NoteAnswer, NoteQuestion } from '@shared/html-note/questions';
import type { SavedAnswers } from './open-note';

/** An answer that the note on disk has no place for any more, or only for a part. */
export interface LostAnswer {
  name: string;
  /** All that the reader answered. */
  answer: NoteAnswer;
  /** The part without a place. */
  missing: NoteAnswer;
  /** The reader has answered the question anew since: this one never replaces that. */
  isReplaced: boolean;
}

/** What a question has held in the file while the note was open. */
interface AnswerInFile {
  latest: NoteAnswer;
  /** The answer at the opening, or the last one that somebody else has put there since. */
  undoTo: NoteAnswer;
}

/**
 * The reader's answers to the questions of a note. Only {@link dismissLostAnswers},
 * {@link undoAnswers} and {@link noAnswers} drop one that did not reach the file.
 */
export interface AnswerState {
  /** What the file held when it was last read or written; null before that. */
  saved: SavedAnswers | null;
  /** The reader's answers by question name, those that the file now holds included. */
  drafts: Record<string, NoteAnswer>;
  lost: readonly LostAnswer[];
  /** By question name. A question that left the note stays, since it may come back. */
  inFile: ReadonlyMap<string, AnswerInFile>;
}

/** An answer that a reader of an exported note sent back. */
export interface PastedAnswer {
  /** With the answer that the file holds. */
  question: NoteQuestion;
  answer: NoteAnswer;
  /** An unsaved answer on screen that it replaces. */
  unsaved: NoteAnswer | null;
}

export type PasteReview = { ok: true; pasted: PastedAnswer[] } | { ok: false; problem: string };

export const noAnswers: AnswerState = { saved: null, drafts: {}, lost: [], inFile: new Map() };

/** The reader changed the answer to a question. */
export function editAnswer(state: AnswerState, name: string, answer: NoteAnswer): AnswerState {
  return {
    ...state,
    drafts: { ...state.drafts, [name]: answer },
    lost: state.lost.map((lost) => (lost.name === name ? { ...lost, isReplaced: true } : lost)),
  };
}

/** A save finished. The drafts stay: the reader may have gone on typing meanwhile. */
export function finishSave(state: AnswerState, saved: SavedAnswers): AnswerState {
  const inFile = new Map(state.inFile);
  for (const { name, answer } of saved.questions)
    inFile.set(name, { latest: answer, undoTo: inFile.get(name)?.undoTo ?? answer });
  return { ...state, saved, inFile };
}

/** The file was opened, or read again: put each answer where the note still has a place for it. */
export function reloadAnswers(state: AnswerState, saved: SavedAnswers): AnswerState {
  // A lost answer that was not replaced is the reader's last word on its question.
  const wanted = new Map(Object.entries(unsavedAnswers(state)));
  for (const { name, answer, isReplaced } of state.lost) if (!isReplaced) wanted.set(name, answer);

  // A map, since a question may have the name of a property that every object has.
  const drafts = new Map<string, NoteAnswer>();
  const lost = state.lost.filter(({ isReplaced }) => isReplaced);
  for (const [name, answer] of wanted) {
    const question = saved.questions.find((candidate) => candidate.name === name);
    const { kept, missing } = fitAnswer(answer, question);
    if (kept !== null) drafts.set(name, kept);
    if (missing !== null) lost.push({ name, answer, missing, isReplaced: false });
  }
  const inFile = new Map(state.inFile);
  for (const { name, answer } of saved.questions) {
    // Another answer than the latest one was put there by somebody else.
    if (!isSameAnswer(inFile.get(name)?.latest, answer))
      inFile.set(name, { latest: answer, undoTo: answer });
  }
  return { saved, drafts: Object.fromEntries(drafts), lost, inFile };
}

/**
 * Compare pasted answers with the note as it is on disk.
 *
 * @returns every pasted answer next to what it replaces, or why none is accepted
 */
export function reviewPaste(
  state: AnswerState,
  note: { file: string; title: string | null; saved: SavedAnswers },
  content: AnswerText,
): PasteReview {
  if (content.file !== note.file) {
    return refused(`These answers are for the file "${content.file}", not for "${note.file}".`);
  }
  const title = note.title ?? note.file;
  if (withSingleSpaces(content.title) !== withSingleSpaces(title)) {
    return refused(
      `These answers are for a note titled "${content.title}". This one is titled "${title}".`,
    );
  }
  const questions = new Map(note.saved.questions.map((question) => [question.name, question]));
  const unsaved = new Map(Object.entries(unsavedAnswers(movedTo(state, note.saved))));
  const pasted: PastedAnswer[] = [];
  for (const [name, answer] of Object.entries(content.answers)) {
    const question = questions.get(name);
    if (!question) return refused(`The note has no question "${name}" that can be answered.`);
    const isTooLong = Array.isArray(answer) && answer.length > question.options.length;
    const { kept, missing } = isTooLong
      ? { kept: null, missing: answer }
      : fitAnswer(answer, question);
    if (kept === null || missing !== null) {
      const values = typeof missing === 'string' ? missing : missing?.join(', ');
      return refused(`The question "${question.legend || name}" does not take "${values}".`);
    }
    const draft = unsaved.get(name) ?? null;
    pasted.push({ question, answer: kept, unsaved: isSameAnswer(draft, kept) ? null : draft });
  }
  if (pasted.length === 0) return refused('The text holds no answer.');
  return { ok: true, pasted };
}

/**
 * Pasted answers were saved. The other unsaved answers stay unsaved.
 *
 * @param read what the file held when the pasted answers were compared with it
 * @param saved what it holds now
 */
export function finishPaste(
  state: AnswerState,
  read: SavedAnswers,
  pasted: readonly PastedAnswer[],
  saved: SavedAnswers,
): AnswerState {
  const answered = pasted.reduce(
    (current, { question, answer }) => editAnswer(current, question.name, answer),
    movedTo(state, read),
  );
  return finishSave(answered, saved);
}

export function dismissLostAnswers(state: AnswerState): AnswerState {
  return { ...state, lost: [] };
}

/** Whether {@link undoAnswers} would change anything. */
export function isAnythingToUndo(state: AnswerState): boolean {
  return state.lost.length > 0 || Object.keys(answersToPutBack(state)).length > 0;
}

/** Put back the answers of the opening, or those that somebody else has written since. */
export function undoAnswers(state: AnswerState): AnswerState {
  return { ...state, drafts: { ...state.drafts, ...answersToPutBack(state) }, lost: [] };
}

/** Every question with an answer, saved or not. */
export function givenAnswers(state: AnswerState): Record<string, NoteAnswer> {
  const questions = state.saved?.questions ?? [];
  return Object.fromEntries(
    questions
      .map(({ name, answer }): [string, NoteAnswer] => [name, shownAnswer(state, name) ?? answer])
      .filter(([, answer]) => (typeof answer === 'string' ? answer.trim() : answer).length > 0),
  );
}

/** Drafts that differ from what the note holds: what a save has to write. */
export function unsavedAnswers({ saved, drafts }: AnswerState): Record<string, NoteAnswer> {
  const savedByName = new Map(saved?.questions.map(({ name, answer }) => [name, answer]));
  return Object.fromEntries(
    Object.entries(drafts).filter(([name, draft]) => !isSameAnswer(draft, savedByName.get(name))),
  );
}

/** Whether closing the note would lose an answer. */
export function isAnythingUnsaved(state: AnswerState): boolean {
  return state.lost.length > 0 || Object.keys(unsavedAnswers(state)).length > 0;
}

/** Choices are the same in any order, which is only that of the options in the file. */
export function isSameAnswer(
  first: NoteAnswer | null | undefined,
  second: NoteAnswer | null | undefined,
): boolean {
  const [one, other] = [first, second].map((answer) =>
    JSON.stringify(Array.isArray(answer) ? [...answer].sort() : answer),
  );
  return one === other;
}

/** What the file holds for a question, or undefined when the note has no such question. */
function savedAnswer({ saved }: AnswerState, name: string): NoteAnswer | undefined {
  return saved?.questions.find((candidate) => candidate.name === name)?.answer;
}

/** What the page shows for a question, or undefined when the note has no such question. */
function shownAnswer(state: AnswerState, name: string): NoteAnswer | undefined {
  const inFile = savedAnswer(state, name);
  return inFile !== undefined && Object.hasOwn(state.drafts, name) ? state.drafts[name] : inFile;
}

function answersToPutBack(state: AnswerState): Record<string, NoteAnswer> {
  return Object.fromEntries(
    (state.saved?.questions ?? []).flatMap((question): [string, NoteAnswer][] => {
      const { name, answer } = question;
      const earlier = state.inFile.get(name)?.undoTo ?? answer;
      // The options may have changed since: then what the file holds is all there is.
      const { kept, missing } = fitAnswer(earlier, question);
      const target = kept === null || missing !== null ? answer : kept;
      return isSameAnswer(target, shownAnswer(state, name)) ? [] : [[name, target]];
    }),
  );
}

function movedTo(state: AnswerState, saved: SavedAnswers): AnswerState {
  return state.saved?.source === saved.source ? state : reloadAnswers(state, saved);
}

function refused(problem: string): PasteReview {
  return { ok: false, problem };
}

function withSingleSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Split an answer into what the question takes and what has no place in it. */
function fitAnswer(
  answer: NoteAnswer,
  question: NoteQuestion | undefined,
): { kept: NoteAnswer | null; missing: NoteAnswer | null } {
  const isText = typeof answer === 'string';
  if (!question || isText !== (question.mode === 'text')) return { kept: null, missing: answer };
  // A file holds one kind of line break, whatever the text was typed on.
  if (isText) return { kept: answer.replace(/\r\n?/g, '\n'), missing: null };
  const options = question.options.map(({ value }) => value);
  // In the order of the question, as the file is read back after a save.
  const found = options.filter((value) => answer.includes(value));
  // Which of several answers to keep is for the reader to say.
  if (question.mode === 'single' && found.length > 1) return { kept: null, missing: answer };
  const missing = answer.filter((value) => !options.includes(value));
  return {
    kept: found.length > 0 || answer.length === 0 ? found : null,
    missing: missing.length > 0 ? missing : null,
  };
}
