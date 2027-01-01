/** How often each line is there. Spaces around a line and empty lines do not count. */
export type LineCounts = ReadonlyMap<string, number>;

function countLines(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split(/[\r\n]+/).map((part) => part.trim()))
    if (line !== '') counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

/**
 * The lines that the user typed in this window, after one more save.
 *
 * @param before What the file held until this save.
 */
export function typedLinesAfterSave(typed: LineCounts, before: string, saved: string): LineCounts {
  const [old, next] = [countLines(before), countLines(saved)];
  const counts = new Map<string, number>();
  for (const line of new Set([...typed.keys(), ...next.keys()])) {
    const added = (next.get(line) ?? 0) - (old.get(line) ?? 0);
    const count = (typed.get(line) ?? 0) + added;
    if (count > 0) counts.set(line, count);
  }
  return counts;
}

/**
 * Whether the version of a program has fewer of a line that the user typed. Of two equal lines,
 * nothing tells which one is gone: it may be the user's.
 *
 * @param mine The last version of the user.
 */
export function isTypedLineLost(typed: LineCounts, mine: string, theirs: string): boolean {
  const [old, next] = [countLines(mine), countLines(theirs)];
  return [...typed.keys()].some((line) => (next.get(line) ?? 0) < (old.get(line) ?? 0));
}

/** The typed lines that the version of a program still has. */
export function typedLinesIn(typed: LineCounts, theirs: string): LineCounts {
  const next = countLines(theirs);
  const counts = new Map<string, number>();
  for (const [line, count] of typed) {
    const left = Math.min(count, next.get(line) ?? 0);
    if (left > 0) counts.set(line, left);
  }
  return counts;
}
