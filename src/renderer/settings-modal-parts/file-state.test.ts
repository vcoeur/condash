import { describe, expect, it } from 'vitest';
import { readyFile } from './file-state';

describe('readyFile', () => {
  it('holds the object of the file, empty when there is no file', () => {
    expect(readyFile('{"theme":"dark"}').config).toEqual({ theme: 'dark' });
    expect(readyFile('').config).toEqual({});
  });

  it.each(['null', '5', '"text"', '[]', '{ oops'])('refuses %s', (text) => {
    expect(() => readyFile(text)).toThrow();
  });

  it('quotes no key in its error', () => {
    expect(() => readyFile('{"openrouterApiKey": sk-fake}')).toThrow(/^invalid JSON$/);
  });
});
