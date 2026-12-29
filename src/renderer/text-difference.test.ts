import { describe, expect, it } from 'vitest';
import { changedSpans, textChanges } from './text-difference';

function applied(current: string, next: string): string {
  return textChanges(current, next).reduceRight(
    (text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to),
    current,
  );
}

const numbered = (count: number, word: string): string[] =>
  Array.from({ length: count }, (_, index) => `${word} ${index}`);

describe('changedSpans', () => {
  it.each([
    ['nothing', 'abc', 'abc', []],
    ['two empty lists', '', '', []],
    ['an addition at both ends', 'abc', 'xabcy', ['0-0 0-1', '3-3 4-5']],
    ['a change and a removal', 'abcde', 'aXcd', ['1-2 1-2', '4-5 4-4']],
    ['neighbours that changed, one by one', 'abcd', 'aXYd', ['1-2 1-2', '2-3 2-3']],
    ['one that became three', 'abc', 'aXYZc', ['1-2 1-4']],
    ['one more of the same', 'aa', 'aaa', ['2-2 2-3']],
    ['everything new', '', 'ab', ['0-0 0-2']],
    ['everything gone', 'ab', '', ['0-2 0-0']],
  ])('gives %s', (_, current, next, expected) => {
    const spans = changedSpans([...current], [...next]);
    expect(spans.map((span) => `${span.from}-${span.to} ${span.nextFrom}-${span.nextTo}`)).toEqual(
      expected,
    );
  });

  it('gives one span past its bound, for items that moved or for single changes', () => {
    const items = numbered(3000, 'item');
    const moved = (count: number): string[] => [
      ...items.slice(count),
      'x',
      ...items.slice(0, count),
    ];
    expect(changedSpans(items, moved(500))).toHaveLength(2);
    expect(changedSpans(items, moved(501))).toEqual([
      { from: 0, to: 3000, nextFrom: 0, nextTo: 3001 },
    ]);
    const marked = (count: number): string[] =>
      items.map((item, index) => (index % 2 === 1 && index < count * 2 ? `${item}!` : item));
    expect(changedSpans(items, marked(1000))).toHaveLength(1000);
    expect(changedSpans(items, marked(1001))).toEqual([
      { from: 1, to: 2002, nextFrom: 1, nextTo: 2002 },
    ]);
  });

  it('is exact for long additions far apart', () => {
    const items = numbered(3000, 'item');
    const next = [...numbered(5000, 'top'), ...items, ...numbered(5000, 'end')];
    expect(changedSpans(items, next)).toEqual([
      { from: 0, to: 0, nextFrom: 0, nextTo: 5000 },
      { from: 3000, to: 3000, nextFrom: 8000, nextTo: 13000 },
    ]);
  });
});

describe('textChanges', () => {
  it.each([
    ['a b c', 'a x c', [{ from: 2, to: 3, insert: 'x' }]],
    ['same', 'same', []],
    ['', 'new', [{ from: 0, to: 0, insert: 'new' }]],
    ['old', '', [{ from: 0, to: 3, insert: '' }]],
    [
      'one\ntwo\nthree\nfour',
      'zero\none\ntwo!\nthree\nfour\nfive',
      [
        { from: 0, to: 0, insert: 'zero\n' },
        { from: 7, to: 7, insert: '!' },
        { from: 18, to: 18, insert: '\nfive' },
      ],
    ],
  ])('from %j to %j', (current, next, changes) => {
    expect(textChanges(current, next)).toEqual(changes);
    expect(applied(current, next)).toBe(next);
  });

  it('always gives the next text', () => {
    let seed = 7;
    const random = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * below);
    };
    const text = (): string =>
      Array.from({ length: random(12) }, () => ['a', 'b', 'ab', '', '\n'][random(5)]).join('\n');
    for (let round = 0; round < 3000; round += 1) {
      const [current, next] = [text(), text()];
      expect(applied(current, next)).toBe(next);
    }
  });

  it.each([
    ['20,000 lines all different', numbered(20_000, 'old'), numbered(20_000, 'new')],
    [
      'a text of 2 MB changed in many places',
      numbered(20_000, 'x'.repeat(100)),
      numbered(20_000, 'x'.repeat(100)).map((line, index) => (index % 25 ? line : `${line}!`)),
    ],
    [
      'a text of 2 MB all different',
      numbered(20_000, 'x'.repeat(100)),
      numbered(20_000, `${'x'.repeat(99)}y`),
    ],
    [
      '20,000 lines the other way round',
      numbered(20_000, 'line'),
      numbered(20_000, 'line').reverse(),
    ],
  ])('is fast for %s', (_, current, next) => {
    const start = performance.now();
    textChanges(current.join('\n'), next.join('\n'));
    // Up to 0.2 s; a loaded machine is several times slower.
    expect(performance.now() - start).toBeLessThan(1500);
  });
});
