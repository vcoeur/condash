import { describe, expect, it, vi } from 'vitest';
import {
  createExternalAddressGate,
  describeAddress,
  parseOpenableAddress,
} from './external-address';

describe('parseOpenableAddress', () => {
  it('accepts http, https and mailto', () => {
    expect(parseOpenableAddress('http://example.com/a')).toBe('http://example.com/a');
    expect(parseOpenableAddress('HTTPS://Example.com')).toBe('https://example.com/');
    expect(parseOpenableAddress('mailto:a@example.com')).toBe('mailto:a@example.com');
  });

  it('refuses a web address with a user name or password', () => {
    for (const address of [
      'https://accounts.example.com@evil.example/',
      `https://accounts.example.com:${'a'.repeat(1500)}@evil.example/`,
      'http://:secret@evil.example/',
    ]) {
      expect(parseOpenableAddress(address)).toBeNull();
    }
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

describe('describeAddress', () => {
  /** The destination and address blocks, without their labels. */
  const blocks = (address: string): string[] =>
    describeAddress(address)
      .split('\n\n')
      .map((block) => block.slice(block.indexOf('\n') + 1));

  it('shows the host in ASCII form, then the address', () => {
    expect(describeAddress('https://\u0430pple.example:8080/a?b=c')).toBe(
      'Site:\nxn--pple-43d.example:8080\n\nFull address:\nhttps://\u0430pple.example:8080/a?b=c',
    );
  });

  it('shows every recipient of a mail', () => {
    const [recipients] = blocks(
      'mailto:a@example.com?subject=to=x&CC=b@example.com&%62cc=c@example.com&to=d@example.com',
    );
    expect(recipients.replace('\n', '')).toBe(
      'a@example.com, CC=b@example.com, %62cc=c@example.com, to=d@example.com',
    );
    expect(blocks('mailto:?body=x')[0]).toBe('(none)');
  });

  it('breaks long texts into lines without losing a character', () => {
    const host = `${'a'.repeat(400)}.example`;
    const address = `https://${host}/${'b'.repeat(700)}END`;
    const [shownHost, shownAddress] = blocks(address);
    for (const block of [shownHost, shownAddress]) {
      expect(block.split('\n').every((line) => line.length <= 60)).toBe(true);
    }
    expect(shownHost.replaceAll('\n', '')).toBe(host);
    expect(shownAddress.replaceAll('\n', '')).toBe(address);
  });

  it('says how much of a very long text is missing and keeps both ends', () => {
    const host = `accounts.example.${'a'.repeat(5_000)}.evil.example`;
    const address = `https://${host}/${'b'.repeat(50_000)}END`;
    const shown = blocks(address);
    expect(shown[0].startsWith('accounts.example.')).toBe(true);
    expect(shown[0].endsWith('.evil.example')).toBe(true);
    expect(shown[1].startsWith('https://accounts.example.')).toBe(true);
    expect(shown[1].endsWith('END')).toBe(true);
    for (const [index, full] of [host, address].entries()) {
      const hidden = Number(/(\d+) characters not shown/.exec(shown[index])?.[1]);
      const visible = shown[index].replace(/\[…[^\]]*\]/, '').replaceAll('\n', '');
      expect(visible.length + hidden).toBe(full.length);
    }
    expect(describeAddress(address).split('\n').length).toBeLessThan(36);
  });
});

describe('createExternalAddressGate', () => {
  const preview = { name: 'preview' };

  function setUp() {
    const answers: ((answer: { accepted: boolean; block: boolean }) => void)[] = [];
    const goneAskers = new Set<object>();
    const confirm = vi.fn(
      (_address: string, _asker: object) =>
        new Promise<{ accepted: boolean; block: boolean }>((resolve) => answers.push(resolve)),
    );
    const open = vi.fn(async () => undefined);
    const isGone = (asker: object): boolean => goneAskers.has(asker);
    const request = createExternalAddressGate({ confirm, isGone, open });
    return { answers, confirm, goneAskers, open, request };
  }

  it('opens the address only after the user accepts', async () => {
    const { answers, confirm, open, request } = setUp();
    const handled = request('https://example.com', preview);
    expect(confirm).toHaveBeenCalledWith('https://example.com/', preview);
    expect(open).not.toHaveBeenCalled();
    answers[0]({ accepted: true, block: false });
    await handled;
    expect(open).toHaveBeenCalledWith('https://example.com/');
  });

  it('opens nothing when the user refuses', async () => {
    const { answers, open, request } = setUp();
    const handled = request('https://example.com', preview);
    answers[0]({ accepted: false, block: false });
    await handled;
    expect(open).not.toHaveBeenCalled();
  });

  it('never asks about an address that may not be opened', async () => {
    const { confirm, open, request } = setUp();
    await request('file:///etc/passwd', preview);
    expect(confirm).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('drops requests made while a question is open, then asks again', async () => {
    const { answers, confirm, open, request } = setUp();
    const first = request('https://example.com/1', preview);
    await request('https://example.com/2', preview);
    expect(confirm).toHaveBeenCalledTimes(1);
    answers[0]({ accepted: false, block: false });
    await first;
    const third = request('https://example.com/3', preview);
    expect(confirm).toHaveBeenCalledTimes(2);
    answers[1]({ accepted: true, block: false });
    await third;
    expect(open.mock.calls).toEqual([['https://example.com/3']]);
  });

  it.each([true, false])(
    'drops later requests of a blocked asker only (opened: %s)',
    async (accepted) => {
      const { answers, confirm, open, request } = setUp();
      const first = request('https://example.com/1', preview);
      answers[0]({ accepted, block: true });
      await first;
      expect(open).toHaveBeenCalledTimes(accepted ? 1 : 0);
      await request('https://example.com/2', preview);
      expect(confirm).toHaveBeenCalledTimes(1);
      void request('https://example.com/3', { name: 'other preview' });
      expect(confirm).toHaveBeenCalledTimes(2);
    },
  );

  it('opens nothing for an asker closed before the answer', async () => {
    const { answers, goneAskers, open, request } = setUp();
    const handled = request('https://example.com', preview);
    goneAskers.add(preview);
    answers[0]({ accepted: true, block: false });
    await handled;
    expect(open).not.toHaveBeenCalled();
  });

  it('asks again after a question or an opening failed', async () => {
    const confirm = vi
      .fn(async () => ({ accepted: true, block: false }))
      .mockRejectedValueOnce(new Error('no window'));
    const open = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('no browser'));
    const request = createExternalAddressGate({ confirm, isGone: () => false, open });
    await expect(request('https://example.com', preview)).rejects.toThrow('no window');
    await expect(request('https://example.com', preview)).rejects.toThrow('no browser');
    await request('https://example.com', preview);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
