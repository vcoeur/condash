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

/**
 * The reader's answers to the questions of a note. Only {@link dismissLostAnswers}
 * and {@link noAnswers} drop one that did not reach the file.
 */
export interface AnswerState {
  /** What the file held when it was last read or written; null before that. */
  saved: SavedAnswers | null;
  /** The reader's answers by question name, those that the file now holds included. */
  drafts: Record<string, NoteAnswer>;
  lost: readonly LostAnswer[];
}

export const noAnswers: AnswerState = { saved: null, drafts: {}, lost: [] };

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
  return { ...state, saved };
}

/** The file was read again: put each answer where the note still has a place for it. */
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
  return { saved, drafts: Object.fromEntries(drafts), lost };
}

export function dismissLostAnswers(state: AnswerState): AnswerState {
  return { ...state, lost: [] };
}

/** Drafts that differ from what the note holds: what a save has to write. */
export function unsavedAnswers({ saved, drafts }: AnswerState): Record<string, NoteAnswer> {
  const savedByName = new Map(saved?.questions.map(({ name, answer }) => [name, answer]));
  return Object.fromEntries(
    Object.entries(drafts).filter(
      ([name, draft]) => JSON.stringify(draft) !== JSON.stringify(savedByName.get(name)),
    ),
  );
}

/** Whether closing the note would lose an answer. */
export function isAnythingUnsaved(state: AnswerState): boolean {
  return state.lost.length > 0 || Object.keys(unsavedAnswers(state)).length > 0;
}

/** Split an answer into what the question takes and what has no place in it. */
function fitAnswer(
  answer: NoteAnswer,
  question: NoteQuestion | undefined,
): { kept: NoteAnswer | null; missing: NoteAnswer | null } {
  const isText = typeof answer === 'string';
  if (!question || isText !== (question.mode === 'text')) return { kept: null, missing: answer };
  if (isText) return { kept: answer, missing: null };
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
