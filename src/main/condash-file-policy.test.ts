import { describe, expect, it } from 'vitest';
import { contentPolicyFor, guardAnswer } from './condash-file-policy';

const PAGE = 'condash-file://home/user/tree/report/page.html';

function directivesFor(address: string): Map<string, string[]> {
  return new Map(
    contentPolicyFor(address)
      .split('; ')
      .map((directive) => {
        const [name, ...values] = directive.split(' ');
        return [name, values] as const;
      }),
  );
}

describe('contentPolicyFor', () => {
  const directives = directivesFor(PAGE);

  it('runs scripts in an opaque origin and denies everything not listed', () => {
    expect(directives.get('sandbox')).toEqual(['allow-scripts']);
    expect(directives.get('default-src')).toEqual(["'none'"]);
  });

  it('denies what does not fall back to default-src', () => {
    for (const name of ['worker-src', 'base-uri', 'form-action']) {
      expect(directives.get(name)).toEqual(["'none'"]);
    }
  });

  it('opens no directive for connections, frames or objects', () => {
    for (const name of ['connect-src', 'frame-src', 'child-src', 'object-src']) {
      expect(directives.has(name)).toBe(false);
    }
  });

  it('loads files only from the folder of the page', () => {
    for (const name of ['script-src', 'style-src', 'img-src', 'font-src', 'media-src']) {
      const files = directives.get(name)?.filter((source) => source.startsWith('condash-file:'));
      expect(files).toEqual(['condash-file://home/user/tree/report/']);
    }
  });

  it('names no remote source and no eval', () => {
    const sources = [...directives.values()].flat();
    expect(sources.filter((source) => /https?:|wss?:|\*|eval/.test(source))).toEqual([]);
  });

  it('keeps a folder name with special characters in one source', () => {
    const folder = `100% a;b, c'd "é"\nscript-src *`;
    const address = `condash-file://home/${encodeURIComponent(folder)}/page.html?a=/b/#/c/`;
    const special = directivesFor(address);
    expect([...special.keys()]).toEqual([...directives.keys()]);
    const [source] = special.get('script-src') ?? [];
    expect(source).toMatch(/^condash-file:\/\/home\/[^\s;,"]+\/$/);
    expect(decodeURIComponent(source)).toBe(`condash-file://home/${folder}/`);
  });

  it('escapes the separators that an address may hold as they are', () => {
    const [source] = directivesFor('condash-file://home/a;b,c/page.html').get('script-src') ?? [];
    expect(source).toBe('condash-file://home/a%3Bb%2Cc/');
  });
});

describe('guardAnswer', () => {
  it('keeps the status, content type and body', async () => {
    const guarded = guardAnswer(
      new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } }),
      PAGE,
    );
    expect(guarded.status).toBe(200);
    expect(guarded.headers.get('content-type')).toBe('image/svg+xml');
    expect(guarded.headers.get('x-content-type-options')).toBe('nosniff');
    expect(guarded.headers.get('content-security-policy')).toBe(contentPolicyFor(PAGE));
    expect(await guarded.text()).toBe('<svg/>');
  });

  it('guards refusals and replaces an upstream policy', () => {
    const guarded = guardAnswer(
      new Response('forbidden', {
        status: 403,
        headers: { 'Content-Security-Policy': 'default-src *' },
      }),
      PAGE,
    );
    expect(guarded.status).toBe(403);
    expect(guarded.headers.get('content-security-policy')).toBe(contentPolicyFor(PAGE));
  });
});
