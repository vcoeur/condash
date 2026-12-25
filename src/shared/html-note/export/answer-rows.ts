/** Fewer characters than a line of an answer has on A4 paper. */
const CHARACTERS_PER_LINE = 70;

/**
 * Rows for an answer field to show all of its text without `field-sizing`, which
 * Firefox does not have. An estimate, for paper and for a page without scripts.
 */
export function answerRows(text: string): number {
  return text
    .split('\n')
    .reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / CHARACTERS_PER_LINE)), 0);
}
