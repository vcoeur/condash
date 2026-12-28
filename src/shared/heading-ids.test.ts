import MarkdownIt from 'markdown-it';
import anchor from 'markdown-it-anchor';
import { describe, expect, it } from 'vitest';
import { headingIds } from './heading-ids';
import { createMarkdown } from './markdown-engine';

const REPEATED_HEADINGS = 20_000;
/** It takes well under a second; counting from 1 for each heading takes a minute. */
const TIME_LIMIT_MS = 10_000;

const withPlugin = new MarkdownIt().use(anchor, { permalink: false });
const withOwnRule = new MarkdownIt().use(headingIds);

const idsOf = (markdown: string): (string | null)[] =>
  createMarkdown()
    .parse(markdown, {})
    .filter(({ type }) => type === 'heading_open')
    .map((token) => token.attrGet('id'));

/** The same numbers on each run, from 0 up to `limit`. */
function numbersFrom(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

describe('the ids of headings', () => {
  it('number a repeated heading, past the ids that others have', () => {
    expect(idsOf('# a\n# a\n# a-1\n# a\n# a-1')).toEqual(['a', 'a-1', 'a-1-1', 'a-2', 'a-1-2']);
    expect(idsOf('# a-2\n# a\n# a\n# a')).toEqual(['a-2', 'a', 'a-1', 'a-3']);
  });

  it('are those of markdown-it-anchor for any list of headings', () => {
    const texts = [
      ...['a', 'A', 'a-1', 'a-2', 'a-1-1', 'a-01', 'a-1-2', 'a 1', 'a  1', '1', '-1', '', '-'],
      ...['`a`', '*a*', '[a](b)', '![a](b)', 'é', 'a & b', 'a&amp;b', 'a%2D1', '\\# a', 'a\tb'],
      ...['constructor', 'constructor-1', 'toString', '`__proto__`', '`__proto__-1`', '日本語'],
    ];
    for (let seed = 1; seed <= 3000; seed += 1) {
      const next = numbersFrom(seed);
      // Few different texts make many collisions.
      const pool = Array.from({ length: 1 + next(6) }, () => texts[next(texts.length)]);
      const markdown = Array.from({ length: next(40) }, () => {
        const text = pool[next(pool.length)];
        return next(8) === 0 && text ? `${text}\n===` : `${'#'.repeat(1 + next(6))} ${text}`;
      }).join('\n\n');
      expect(withOwnRule.render(markdown), markdown).toBe(withPlugin.render(markdown));
    }
  });

  it('take linear time when every heading is the same', () => {
    const start = performance.now();
    const ids = idsOf('# a\n'.repeat(REPEATED_HEADINGS));
    expect(performance.now() - start).toBeLessThan(TIME_LIMIT_MS);
    expect(ids.at(-1)).toBe(`a-${REPEATED_HEADINGS - 1}`);
  }, 180_000);
});
