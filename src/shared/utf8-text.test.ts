import { expect, it } from 'vitest';
import { requireUtf8Text } from './utf8-text';

it('refuses a text that was not UTF-8', () => {
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
  expect(() => requireUtf8Text(latin1.toString('utf8'))).toThrow('not valid UTF-8');
  expect(() => requireUtf8Text('café')).not.toThrow();
});
