import { diffArrays } from 'diff';

/** The items `from` to `to` of a list give way to `nextFrom` to `nextTo` of the next one. */
export interface ChangedSpan {
  from: number;
  to: number;
  nextFrom: number;
  nextTo: number;
}

/** Put `insert` between `from` and `to`. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** The time of a comparison grows with the square of this: about 0.2 s at most. */
const MOST_CHANGES = 1000;

/**
 * Where a list differs from its next version, in order. Where as many items came as went,
 * each pair has its own span.
 *
 * @returns One span around all the changes when there are more than 1000. Items that only
 *   one of the lists has count once per span, the others one by one.
 */
export function changedSpans(current: readonly string[], next: readonly string[]): ChangedSpan[] {
  const most = Math.min(current.length, next.length);
  let start = 0;
  while (start < most && current[start] === next[start]) start += 1;
  let end = 0;
  while (end < most - start && current.at(-1 - end) === next.at(-1 - end)) end += 1;
  const [to, nextTo] = [current.length - end, next.length - end];
  const whole = { from: start, to, nextFrom: start, nextTo };

  // An item the other list has not got cannot be common: without them, a large text that
  // is all different, or a long addition, costs next to nothing.
  const items = current.slice(start, to);
  const nextItems = next.slice(start, nextTo);
  const shared = placesOfShared(items, nextItems);
  const nextShared = placesOfShared(nextItems, items);
  const parts = diffArrays(
    shared.map((place) => items[place]),
    nextShared.map((place) => nextItems[place]),
    { maxEditLength: MOST_CHANGES },
  );
  if (!parts) return [whole];

  const spans: ChangedSpan[] = [];
  let [from, nextFrom] = [start, start];
  const addSpan = (until: number, nextUntil: number): void => {
    if (until > from || nextUntil > nextFrom) {
      spans.push({ from, to: until, nextFrom, nextTo: nextUntil });
    }
    [from, nextFrom] = [until + 1, nextUntil + 1];
  };
  let [position, nextPosition] = [0, 0];
  for (const { count, added, removed } of parts) {
    if (!added && !removed) {
      for (let item = 0; item < count; item += 1) {
        addSpan(start + shared[position + item], start + nextShared[nextPosition + item]);
      }
    }
    if (!added) position += count;
    if (!removed) nextPosition += count;
  }
  addSpan(to, nextTo);
  const pairs = spans.flatMap(inPairs);
  return pairs.length > MOST_CHANGES ? [whole] : pairs;
}

/** The places of the items that `others` has too. */
function placesOfShared(items: string[], others: string[]): number[] {
  const known = new Set(others);
  return items.flatMap((item, place) => (known.has(item) ? [place] : []));
}

function inPairs(span: ChangedSpan): ChangedSpan[] {
  const count = span.to - span.from;
  if (count !== span.nextTo - span.nextFrom) return [span];
  return Array.from({ length: count }, (_, index) => ({
    from: span.from + index,
    to: span.from + index + 1,
    nextFrom: span.nextFrom + index,
    nextTo: span.nextFrom + index + 1,
  }));
}

export const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/** The changes, in order, that make `next` of `current`: by line, then within the line. */
export function textChanges(current: string, next: string): TextChange[] {
  const lines = linesOf(current);
  const nextLines = linesOf(next);
  let line = 0;
  let offset = 0;
  return changedSpans(lines, nextLines).map(({ from, to, nextFrom, nextTo }) => {
    while (line < from) offset += lines[line++].length;
    const change = differenceOf(
      lines.slice(from, to).join(''),
      nextLines.slice(nextFrom, nextTo).join(''),
    );
    return { ...change, from: offset + change.from, to: offset + change.to };
  });
}

/** The one change that makes `next` of `current`. */
function differenceOf(current: string, next: string): TextChange {
  const most = Math.min(current.length, next.length);
  let start = 0;
  while (start < most && current[start] === next[start]) start += 1;
  let end = 0;
  while (end < most - start && current.at(-1 - end) === next.at(-1 - end)) end += 1;
  return { from: start, to: current.length - end, insert: next.slice(start, next.length - end) };
}
