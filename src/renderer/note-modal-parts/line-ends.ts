import { changedSpans, linesOf } from '../text-difference';

const withPlainLineEnds = (text: string): string => text.replace(/\r\n?/g, '\n');

/**
 * The text of an editor, which knows one kind of line end, with those that the file has: a
 * line that did not change keeps its own, and the others get the most common one.
 */
export function withLineEndsOf(file: string, typed: string): string {
  if (!file.includes('\r')) return typed;
  const fileLines = file.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+/g) ?? [];
  const lines = linesOf(typed);
  const [dos, old, plain] = ['\r\n', '\r', '\n'].map((end) => ({
    end,
    count: fileLines.filter((line) => /[\r\n]*$/.exec(line)![0] === end).length,
  }));
  const { end } = [dos, old, plain].reduce((most, kind) => (kind.count > most.count ? kind : most));
  const next = lines.map((line) => line.replace('\n', end));
  const spans = changedSpans(fileLines.map(withPlainLineEnds), lines);
  let [place, nextPlace] = [0, 0];
  for (const { from, to, nextFrom, nextTo } of [
    ...spans,
    { from: fileLines.length, to: 0, nextFrom: lines.length, nextTo: 0 },
  ]) {
    while (place < from && nextPlace < nextFrom) next[nextPlace++] = fileLines[place++];
    [place, nextPlace] = [to, nextTo];
  }
  return next.join('');
}
