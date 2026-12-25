import { describe, expect, it } from 'vitest';
import { CONDASH_FILE_CONTENT_POLICY, withContentPolicy } from './condash-file-policy';

const directives = new Map(
  CONDASH_FILE_CONTENT_POLICY.split('; ').map((directive) => {
    const [name, ...values] = directive.split(' ');
    return [name, values] as const;
  }),
);

describe('CONDASH_FILE_CONTENT_POLICY', () => {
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

  it('names no remote source and no eval', () => {
    const sources = [...directives.values()].flat();
    expect(sources.filter((source) => /https?:|wss?:|\*|eval/.test(source))).toEqual([]);
  });
});

describe('withContentPolicy', () => {
  it('keeps the status, content type and body', async () => {
    const guarded = withContentPolicy(
      new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } }),
    );
    expect(guarded.status).toBe(200);
    expect(guarded.headers.get('content-type')).toBe('image/svg+xml');
    expect(guarded.headers.get('content-security-policy')).toBe(CONDASH_FILE_CONTENT_POLICY);
    expect(await guarded.text()).toBe('<svg/>');
  });

  it('guards refusals and replaces an upstream policy', () => {
    const guarded = withContentPolicy(
      new Response('forbidden', {
        status: 403,
        headers: { 'Content-Security-Policy': 'default-src *' },
      }),
    );
    expect(guarded.status).toBe(403);
    expect(guarded.headers.get('content-security-policy')).toBe(CONDASH_FILE_CONTENT_POLICY);
  });
});
