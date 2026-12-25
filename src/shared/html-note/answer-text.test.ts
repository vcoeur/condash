import { describe, expect, it } from 'vitest';
import { formatAnswerText, parseAnswerText, type AnswerText } from './answer-text';

const questions = [
  {
    name: 'where',
    legend: 'Where should it render?',
    options: [
      { value: 'app', label: 'Inside the app' },
      { value: 'view', label: 'In its own view' },
    ],
  },
  { name: 'why', legend: 'Why?', options: [] },
];
const content: AnswerText = {
  file: 'sample.note.html',
  title: 'Where a visual note renders',
  answers: { where: ['app', 'view'], why: 'Because\nit is close' },
};
const text = formatAnswerText(content, questions);
const damaged = { ok: false, problem: expect.stringContaining('damaged or incomplete') };

const withAnswers = (answers: Iterable<[string, string | string[]]>): AnswerText => ({
  ...content,
  answers: Object.fromEntries(answers),
});
const roundTrip = (sent: AnswerText) => parseAnswerText(formatAnswerText(sent, questions));

/** A well-formed block around any content, as somebody could write by hand. */
function forge(content: string | number[]): string {
  const data = Buffer.from(content as string)
    .toString('base64')
    .replace(/=+$/, '');
  let hash = 0x811c9dc5;
  for (const character of data) hash = Math.imul(hash ^ character.charCodeAt(0), 0x01000193);
  return `condash-answers.1.${(hash >>> 0).toString(16).padStart(8, '0')}.${data}.end`;
}

describe('the text of the answers', () => {
  it('reads as questions with the labels chosen', () => {
    expect(text.split('For condash')[0]).toBe(
      `Answers to "Where a visual note renders" (sample.note.html)

Where should it render?
  - Inside the app
  - In its own view

Why?
  Because
  it is close

`,
    );
    expect(Math.max(...text.split('\n').map((line) => line.length))).toBeLessThan(76);
  });

  it('says so when an answer was cleared', () => {
    const cleared = withAnswers([
      ['where', []],
      ['why', ''],
    ]);
    expect(formatAnswerText(cleared, questions).match(/ {2}\(no answer\)/g)).toHaveLength(2);
    expect(roundTrip(cleared)).toEqual({ ok: true, content: cleared });
  });

  it('refuses answers that are too long to be read back', () => {
    const long = withAnswers([['why', 'x'.repeat(600_000)]]);
    expect(() => formatAnswerText(long, questions)).toThrow('too long');
  });
});

describe('reading it back', () => {
  const rewrap = (width: number) => text.replace(new RegExp(`(.{${width}})`, 'g'), '$1\n');
  it.each([
    ['as it is', text],
    ['quoted', text.replace(/^/gm, '> ')],
    ['quoted twice and wrapped again', rewrap(41).replace(/^/gm, '>> ')],
    ['wrapped everywhere', rewrap(1)],
    ['with CRLF and trailing spaces', text.replace(/\n/g, '  \r\n')],
    ['indented with non-breaking spaces', text.replace(/^/gm, '\u00a0\u00a0\t')],
    ['with invisible characters', rewrap(20).replace(/\n/g, '\u200b\u00ad\ufeff\u2060')],
    ['on one line', text.replace(/\n/g, ' ')],
    ['between other text', `Hi,\nhere they are.\n\n${text}Thanks!\n--\nsent from a phone`],
    ['sent and quoted below', `${text}\n\nOn Monday you wrote:\n${text.replace(/^/gm, '> ')}`],
  ])('works %s', (_, received) => {
    expect(parseAnswerText(received)).toEqual({ ok: true, content });
  });

  it.each([
    'é ü 漢字 🦉 \u202eabc\u202c \u0000 \ud800',
    '> quoted\r\n\t<b>&amp;</b>',
    'a line with condash-answers.1.00000000.AAAA.end in it',
    'condash-answers',
  ])('keeps the answer %j', (answer) => {
    const sent = { ...withAnswers([['why', answer]]), title: `T ${answer}` };
    expect(roundTrip(sent)).toEqual({ ok: true, content: sent });
  });

  it('keeps questions with a name that objects reserve', () => {
    const result = roundTrip(
      withAnswers([
        ['__proto__', 'typed'],
        ['constructor', ['toString']],
      ]),
    );
    expect(result.ok && Object.entries(result.content.answers)).toEqual([
      ['__proto__', 'typed'],
      ['constructor', ['toString']],
    ]);
  });

  it('refuses a text without answers, and one that is too long', () => {
    expect(parseAnswerText('Thanks, all fine!')).toEqual({
      ok: false,
      problem: expect.stringContaining('no answers for condash'),
    });
    expect(parseAnswerText('x'.repeat(2_000_001))).toEqual({
      ok: false,
      problem: expect.stringContaining('too long'),
    });
  });

  it('refuses a block with any character changed, lost or cut off', () => {
    const start = text.indexOf('condash-answers.1.');
    for (let index = start; index < text.trimEnd().length; index += 1) {
      if (text[index] === '\n') continue;
      const other = text[index] === 'A' ? 'B' : 'A';
      const changed = text.slice(0, index) + other + text.slice(index + 1);
      const shorter = text.slice(0, index) + text.slice(index + 1);
      for (const received of [changed, shorter, text.slice(0, index)]) {
        expect(parseAnswerText(received).ok, `at ${index}`).toBe(false);
      }
    }
    expect(parseAnswerText(text.slice(0, -10))).toEqual(damaged);
  });

  it('does not choose between two sets of answers', () => {
    const newer = formatAnswerText(withAnswers([['why', 'newer']]), questions);
    expect(parseAnswerText(`${newer}\n${text}`)).toEqual({
      ok: false,
      problem: expect.stringContaining('several different sets'),
    });
  });

  it.each([
    'not JSON',
    'null',
    '{}',
    '["f","t"]',
    '["f","t",[],1]',
    '[1,"t",[]]',
    '["f",null,[]]',
    '["f","t",{}]',
    '["f","t",[["q"]]]',
    '["f","t",[["q",1]]]',
    '["f","t",[["q",[1]]]]',
    '["f","t",[["q",["a","a"]]]]',
    '["f","t",[[1,"a"]]]',
    '["f","t",[["q","a","b"]]]',
    '["f","t",[["q","a"],["q","b"]]]',
    '['.repeat(100_000),
  ])('refuses content of another shape: %.40s', (json) => {
    expect(parseAnswerText(forge(json))).toEqual(damaged);
  });

  it('refuses bytes that are not UTF-8', () => {
    expect(parseAnswerText(forge('["f","t",[]]'))).toMatchObject({ ok: true });
    expect(parseAnswerText(forge([0x5b, 0x22, 0xe9, 0x22, 0x5d]))).toEqual(damaged);
  });

  it.each([
    'condash-answers',
    'condash-answers.1.',
    'condash-answers.1.00000000.',
    'condash-answers.1.00000000.A.end',
    '> ',
    'A',
  ])('takes linear time on %j repeated', (piece) => {
    const started = performance.now();
    parseAnswerText(piece.repeat(Math.floor(2_000_000 / piece.length)));
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
