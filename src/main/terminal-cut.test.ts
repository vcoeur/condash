import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { cutOutput } from './terminal-cut';

/** What a terminal shows of an output. */
async function shown(output: string): Promise<string> {
  const terminal = new Terminal({ cols: 200, rows: 24, allowProposedApi: true });
  await new Promise<void>((resolve) => terminal.write(output, resolve));
  let text = '';
  for (let row = 0; row < terminal.buffer.active.length; row++) {
    text += terminal.buffer.active.getLine(row)!.translateToString(true);
  }
  terminal.dispose();
  return text;
}

/** Texts and sequences in turn: a text first, then a sequence. */
const PIECES = [
  'one]1;x',
  '\x1b[38;2;10;20;30m',
  'two[31m',
  '\x1b]1337;File=inline=1:QUJDREVGRw==\x07',
  'three==',
  '\x1b]8;;https://example.org\x1b\\',
  'four',
  '\x1b]0;title\x9c',
  'five;5',
  '\x1bP0;0;0q"1;1;2;2#0;2;0;0;0#0~~\x07@@\x1b\\',
  'six',
  '\x1b_Ga=T,f=100;QUJD\x1b\\',
  'seven',
  '\x1b(B',
  'eight',
  '\x1b7',
  'nine',
  '\x1b]2;aborted',
  '',
  '\x1b[1m',
  'ten',
  '\x1b^private\x18',
  'eleven',
];
const OUTPUT = PIECES.join('');

describe('cutOutput', () => {
  it('leaves an output that is short enough as it is', () => {
    expect(cutOutput(OUTPUT, OUTPUT.length)).toBe(OUTPUT);
    expect(cutOutput('', 5)).toBe('');
  });

  it('keeps all the text after the cut and shows nothing of a sequence, wherever it cuts', async () => {
    for (let start = 0; start <= OUTPUT.length; start++) {
      let position = 0;
      let expected = '';
      PIECES.forEach((piece, index) => {
        if (index % 2 === 0) expected += piece.slice(Math.max(0, start - position));
        position += piece.length;
      });
      const cut = cutOutput(OUTPUT, OUTPUT.length - start);
      expect(await shown(cut), `cut at ${start}`).toBe(expected);
    }
  });

  it.each([
    ['an OSC', '\x1b]1337;File=inline=1:', '\x07'],
    ['an OSC with the long end', '\x1b]1337;File=inline=1:', '\x1b\\'],
    ['a DCS', '\x1bP0;0;0q', '\x1b\\'],
    ['an APC', '\x1b_Ga=T,f=100;', '\x1b\\'],
  ])('shows nothing of %s longer than what is kept, read at any moment', async (_, head, end) => {
    const output = `before${head}${'8;0;QUJD'.repeat(40)}${end}after`;
    const kept = 60;
    for (const chunk of [1, 7]) {
      let tail = '';
      for (let at = 0; at < output.length; at += chunk) {
        tail = cutOutput(tail + output.slice(at, at + chunk), kept);
        if (at + chunk < kept + 'before'.length) continue;
        expect(tail.length).toBeLessThanOrEqual(kept);
        // The page shows this, then receives the rest.
        expect(await shown(tail + output.slice(at + chunk)), `read at ${at}`).toBe('after');
      }
      expect(tail.endsWith('after')).toBe(true);
    }
  });

  it('keeps the bell and the text of an ordinary output', () => {
    expect(cutOutput('hello\x07 world==\x07 end', 12)).toBe(' world==\x07 end'.slice(-12));
  });
});
