/** The one change that makes `next` of `current`: put `insert` between `from` and `to`. */
export function differenceOf(
  current: string,
  next: string,
): { from: number; to: number; insert: string } {
  const most = Math.min(current.length, next.length);
  let start = 0;
  while (start < most && current[start] === next[start]) start += 1;
  let end = 0;
  while (end < most - start && current.at(-1 - end) === next.at(-1 - end)) end += 1;
  return { from: start, to: current.length - end, insert: next.slice(start, next.length - end) };
}
