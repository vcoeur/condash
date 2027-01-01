interface WantedText {
  text: string;
  calls: number;
}

/** For each note with a write under way, the text that its window wants in the file. */
const wantedByPath = new Map<string, WantedText>();

/**
 * Carry out a write that may hang, and that must not land once its window has given it up or
 * wants a newer text. The same text asked again does not stop the first write: on a slow disk
 * none would ever end.
 *
 * @param write Asks `isWanted` at the last moment before the text takes its place.
 */
export async function writeWanted<Result>(
  path: string,
  text: string,
  write: (isWanted: () => boolean) => Promise<Result>,
): Promise<Result> {
  const before = wantedByPath.get(path);
  const wanted = before?.text === text ? before : { text, calls: 0 };
  wantedByPath.set(path, wanted);
  wanted.calls += 1;
  try {
    return await write(() => wantedByPath.get(path) === wanted);
  } finally {
    wanted.calls -= 1;
    if (wanted.calls === 0 && wantedByPath.get(path) === wanted) wantedByPath.delete(path);
  }
}

/** No write under way for this note may land any more. */
export function giveUpWrites(path: string): void {
  wantedByPath.delete(path);
}
