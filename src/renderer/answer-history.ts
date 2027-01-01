/** What one question has held in the file while the note was open. */
export interface AnswerHistory<Answer> {
  latest: Answer;
  earlier: readonly Answer[];
  /** Whether `latest` was put there from this window. */
  isReaders: boolean;
}

type Compare<Answer> = (one: Answer, other: Answer) => boolean;

/** The file holds this answer now. The same one as before changes nothing. */
export function addToHistory<Answer>(
  history: AnswerHistory<Answer> | undefined,
  answer: Answer,
  isReaders: boolean,
  isSame: Compare<Answer>,
): AnswerHistory<Answer> {
  if (!history) return { latest: answer, earlier: [], isReaders };
  if (isSame(history.latest, answer)) return history;
  const others = history.earlier.filter((value) => !isSame(value, answer));
  return { latest: answer, earlier: [...others, history.latest], isReaders };
}

/**
 * Whether a new version of the file takes back what the reader has answered, to a value that
 * the question had before. A program that read the note earlier writes such a version: it does
 * not know the answer, and did not choose against it.
 *
 * @param answer What the new version holds.
 * @param mine What the reader has answered, saved or not.
 */
export function isPutBack<Answer>(
  history: AnswerHistory<Answer> | undefined,
  answer: Answer,
  mine: Answer,
  isSame: Compare<Answer>,
): boolean {
  if (!history?.isReaders || isSame(answer, mine)) return false;
  return [history.latest, ...history.earlier].some((value) => isSame(value, answer));
}
