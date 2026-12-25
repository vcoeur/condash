import { describe, expect, it, vi } from 'vitest';
import {
  createExternalAddressGate,
  formatAddressForQuestion,
  parseOpenableAddress,
} from './external-address';

describe('parseOpenableAddress', () => {
  it('accepts http, https and mailto', () => {
    expect(parseOpenableAddress('http://example.com/a')).toBe('http://example.com/a');
    expect(parseOpenableAddress('HTTPS://Example.com')).toBe('https://example.com/');
    expect(parseOpenableAddress('mailto:a@example.com')).toBe('mailto:a@example.com');
  });

  it('refuses every other scheme and malformed addresses', () => {
    for (const address of [
      'file:///etc/passwd',
      'condash-file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,x',
      'vscode://file/x',
      'about:blank',
      'http://',
      '',
    ]) {
      expect(parseOpenableAddress(address)).toBeNull();
    }
  });
});

describe('formatAddressForQuestion', () => {
  it('shows a short address unchanged', () => {
    expect(formatAddressForQuestion('https://example.com/')).toBe('https://example.com/');
  });

  it('breaks a long address into lines without losing a character', () => {
    const address = `https://example.com/${'a'.repeat(1700)}END`;
    const shown = formatAddressForQuestion(address);
    expect(shown.split('\n').every((line) => line.length <= 60)).toBe(true);
    expect(shown.replaceAll('\n', '')).toBe(address);
  });

  it('says how much of a very long address is missing and keeps both ends', () => {
    const address = `https://example.com/${'a'.repeat(50_000)}END`;
    const shown = formatAddressForQuestion(address);
    expect(shown.startsWith('https://example.com/')).toBe(true);
    expect(shown.endsWith('END')).toBe(true);
    const hidden = Number(/(\d+) characters not shown/.exec(shown)?.[1]);
    const visible = shown.replace(/\[…[^\]]*\]/, '').replaceAll('\n', '');
    expect(visible.length + hidden).toBe(address.length);
    expect(shown.split('\n').length).toBeLessThan(30);
  });
});

describe('createExternalAddressGate', () => {
  function setUp() {
    const answers: ((accepted: boolean) => void)[] = [];
    const confirm = vi.fn(() => new Promise<boolean>((resolve) => answers.push(resolve)));
    const open = vi.fn(async () => undefined);
    return { answers, confirm, open, request: createExternalAddressGate({ confirm, open }) };
  }

  it('opens the address only after the user accepts', async () => {
    const { answers, confirm, open, request } = setUp();
    const handled = request('https://example.com', 'preview');
    expect(confirm).toHaveBeenCalledWith('https://example.com/', 'preview');
    expect(open).not.toHaveBeenCalled();
    answers[0](true);
    await handled;
    expect(open).toHaveBeenCalledWith('https://example.com/');
  });

  it('opens nothing when the user refuses', async () => {
    const { answers, open, request } = setUp();
    const handled = request('https://example.com', 'preview');
    answers[0](false);
    await handled;
    expect(open).not.toHaveBeenCalled();
  });

  it('never asks about an address that may not be opened', async () => {
    const { confirm, open, request } = setUp();
    await request('file:///etc/passwd', 'preview');
    expect(confirm).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('drops requests made while a question is open, then asks again', async () => {
    const { answers, confirm, open, request } = setUp();
    const first = request('https://example.com/1', 'preview');
    await request('https://example.com/2', 'preview');
    expect(confirm).toHaveBeenCalledTimes(1);
    answers[0](false);
    await first;
    const third = request('https://example.com/3', 'preview');
    expect(confirm).toHaveBeenCalledTimes(2);
    answers[1](true);
    await third;
    expect(open.mock.calls).toEqual([['https://example.com/3']]);
  });

  it('asks again after a question or an opening failed', async () => {
    const confirm = vi.fn(async () => true).mockRejectedValueOnce(new Error('no window'));
    const open = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('no browser'));
    const request = createExternalAddressGate({ confirm, open });
    await expect(request('https://example.com', 'preview')).rejects.toThrow('no window');
    await expect(request('https://example.com', 'preview')).rejects.toThrow('no browser');
    await request('https://example.com', 'preview');
    expect(open).toHaveBeenCalledTimes(2);
  });
});
