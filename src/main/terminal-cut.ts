/** Ends an OSC string (`ESC ]`), captured: `BEL`, `ESC \`, or what aborts it, another escape included. */
const OSC_END = String.raw`([\x07\x18\x1a\x80-\x9f]|\x1b\\|(?=\x1b[^]))`;
/** The same for the other strings, where `BEL` is content. */
const STRING_END = String.raw`([\x18\x1a\x80-\x9f]|\x1b\\|(?=\x1b[^]))`;

/** One escape sequence, as xterm reads it. A string whose end is not there yet captures nothing. */
const SEQUENCE = new RegExp(
  [
    String.raw`\x1b\][^\x07\x18\x1a\x1b\x80-\x9f]*${OSC_END}?`,
    String.raw`\x1b[PX^_][^\x18\x1a\x1b\x80-\x9f]*${STRING_END}?`,
    String.raw`\x1b\[[\x00-\x17\x19\x1c-\x3f\x7f]*[@-~]`,
    String.raw`\x1b[ -/]+[0-~]`,
    String.raw`\x1b[^]`,
  ].join('|'),
  'g',
);

/** Open strings that a terminal reads to their end and ignores, one for each kind of end. */
const IGNORED_OSC = '\x1b]x';
const IGNORED_STRING = '\x1b^';

/**
 * The last characters of a terminal's output, without the end of a sequence that the cut
 * would leave at the start: a terminal would show it as text. Of a string still being
 * received, such as a large image, an ignored one stays open, for what comes next.
 *
 * @param output Must not start inside a sequence, which is also true of the result.
 * @param length The most characters to keep.
 */
export function cutOutput(output: string, length: number): string {
  const start = output.length - length;
  if (start <= 0) return output;
  for (const match of output.matchAll(SEQUENCE)) {
    if (match.index >= start) break;
    const end = match.index + match[0].length;
    if (end <= start) continue;
    const isOsc = match[0][1] === ']';
    const isString = isOsc || /[PX^_]/.test(match[0][1]);
    const isOpen = isString && match[1] === undefined && match[2] === undefined;
    if (!isOpen) return output.slice(end);
    return (isOsc ? IGNORED_OSC : IGNORED_STRING) + output.slice(end);
  }
  return output.slice(start);
}
