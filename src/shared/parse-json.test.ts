import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parseJson } from './parse-json';

const errorOf = (text: string, file?: string): Error => {
  try {
    parseJson(text, file);
  } catch (err) {
    return err as Error;
  }
  throw new Error('no error');
};

describe('parseJson', () => {
  it('parses', () => {
    expect(parseJson('{"a":[1]}')).toEqual({ a: [1] });
  });

  it('gives the place of a mistake, and the file', () => {
    expect(errorOf('{\n  "a": 1\n  "b": 2\n}').message).toBe('invalid JSON, line 3 column 3');
    expect(errorOf('{ oops', 'some.json').message).toBe('some.json: invalid JSON, line 1 column 3');
  });

  it('says that a file starts with a byte order mark', () => {
    const { message } = errorOf('\uFEFF{"key": "sk-fake"}', 'some.json');
    expect(message).toBe('some.json: invalid JSON (the file starts with a byte order mark)');
  });

  it.each(['{"key": sk-fake}', '{"key": "sk-fake', '{"key": "sk-fake" "b": 1}', 'sk-fake'])(
    'quotes nothing of %s',
    (text) => {
      expect(inspect(errorOf(text), { showHidden: true })).not.toMatch(/sk-|fake/);
    },
  );
});
