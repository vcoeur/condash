import { describe, expect, it } from 'vitest';
import { withLineEndsOf } from './line-ends';

describe('the line ends of a saved text', () => {
  it('stay those of the file', () => {
    expect(withLineEndsOf('one\r\ntwo\r\n', 'one\nnew\ntwo\nlast')).toBe(
      'one\r\nnew\r\ntwo\r\nlast',
    );
    expect(withLineEndsOf('one\ntwo\r\nsix\r\n', 'one\nTWO\nsix\n')).toBe('one\nTWO\r\nsix\r\n');
    expect(withLineEndsOf('one\ntwo\n', 'one\n2\n')).toBe('one\n2\n');
  });
});
