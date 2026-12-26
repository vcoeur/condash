import { describe, expect, it } from 'vitest';
import { frontMatterTitle, pageFromMarkdown } from './from-markdown';

describe('pageFromMarkdown', () => {
  it('leaves out front matter, and nothing else between two rules', () => {
    expect(pageFromMarkdown('---\nstatus: now\n---\n\nText\n').markup).not.toContain('status');
    for (const between of ['Kept text.', '- one\n- two', '# Heading', 'a: b: c', '"quoted']) {
      const word = /\w{3,}|b/.exec(between)![0];
      const { markup } = pageFromMarkdown(`---\n\n${between}\n\n---\n\nAfter\n`);
      expect(markup, between).toContain(word);
      expect(markup).toContain('After');
    }
  });

  it('keeps text that reads as YAML, and says when it leaves front matter out', () => {
    for (const eol of ['\n', '\r\n']) {
      for (const lines of [
        ['---', '# T', '', 'Warning: kept', '---'],
        ['---', '# T', 'Warning: kept', '---'],
        ['---', 'Warning: kept', '  ', 'b: c', '---'],
      ]) {
        const { markup, warnings } = pageFromMarkdown(lines.join(eol));
        expect(markup).toContain('Warning: kept');
        expect(warnings).toEqual([]);
      }
      const { markup, warnings } = pageFromMarkdown(['---', 'a: gone', '---', 'Text'].join(eol));
      expect(markup).not.toContain('gone');
      expect(warnings).toEqual(['front matter left out']);
    }
  });

  it('reads the title of front matter only', () => {
    expect(frontMatterTitle('---\ntitle: Plan\n---\n')).toBe('Plan');
    expect(frontMatterTitle('---\ntitle: 3\n---\n')).toBeNull();
    expect(frontMatterTitle('---\nPlan\n---\n')).toBeNull();
    expect(frontMatterTitle('# Plan\n')).toBeNull();
  });

  it('links addresses with a scheme and e-mail addresses, but no file name', () => {
    const { markup } = pageFromMarkdown(
      'README.md run.py build.sh www.x.org //x.org/a https://x.org/b a@x.org [c](README.md)\n',
    );
    const addresses = [...markup.matchAll(/href="([^"]*)"/g)].map(([, address]) => address);
    expect(addresses).toEqual(['https://x.org/b', 'mailto:a@x.org', 'README.md']);
  });
});
