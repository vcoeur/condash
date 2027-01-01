/**
 * Refuse to save over a file that lost bytes when it was read as UTF-8: that would write the
 * loss back.
 *
 * @param source The text as it was read from the file.
 * @throws With words that follow "not saved:".
 */
export function requireUtf8Text(source: string): void {
  if (source.includes('\ufffd')) {
    throw new Error('the file is not valid UTF-8, and saving it would lose characters');
  }
}
