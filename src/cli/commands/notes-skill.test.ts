import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNote } from '../../shared/html-note/check';
import { NOTE_CSS_VARIABLES } from '../../shared/html-note/vocabulary';
import { parsePlanMdx } from '../../shared/plan-blocks/parse-mdx';
import { runMdx } from './mdx';
import { runNotes } from './notes';
import { captureStdout, jsonCtx } from './test-helpers';

const REPO = resolve(__dirname, '..', '..', '..');
const SKILL = join(REPO, 'conception-template', '.agents/skills/notes');
const HUMAN = { ...jsonCtx(), json: false };
const pages = readdirSync(SKILL).filter((name) => name.endsWith('.md'));

function read(name: string): string {
  return readFileSync(join(SKILL, name), 'utf8');
}

function snippets(name: string, language: string): string[] {
  const fence = new RegExp(`^ *\`\`\`${language}\\n(.*?)^ *\`\`\`$`, 'gms');
  return [...read(name).matchAll(fence)].map((match) => match[1]);
}

/** An example of the skill as a note of its own. */
function asNote(snippet: string): string {
  if (snippet.startsWith('<!doctype')) return snippet;
  return `<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<meta name="condash-note" content="note">\n<title>Example</title>\n${snippet}</html>\n`;
}

describe('the shipped /notes skill', () => {
  it('ships the class reference that `condash notes classes` prints', async () => {
    const args = { noun: 'notes', verb: 'classes', positional: [], flags: {} };
    const { stdout } = await captureStdout(() => runNotes('classes', args, HUMAN, '/', false));
    expect(
      read('classes.md'),
      'regenerate: condash notes classes > conception-template/.agents/skills/notes/classes.md',
    ).toBe(stdout);
  });

  it('lists every variable that the viewer defines', () => {
    const tokens = readFileSync(
      join(REPO, 'src/renderer/html-note-modal-parts/note-tokens.css'),
      'utf8',
    );
    const defined = [...tokens.matchAll(/^\s*(--wf-(?!code-)[\w-]+):/gm)].map((match) => match[1]);
    expect(Object.keys(NOTE_CSS_VARIABLES).sort()).toEqual(defined.sort());
    for (const name of defined) expect(read('classes.md')).toContain(`\`${name}\``);
  });

  it('ships an example note without an error or a warning', () => {
    const report = checkNote(read('exemplar.note.html'));
    expect(report.issues).toEqual([]);
    expect(report.kind).toBe('plan');
    expect(report.localReferences).toEqual([]);
  });

  it.each(pages.flatMap((page) => snippets(page, 'html').map((code) => ({ page, code }))))(
    'teaches HTML that passes the check: $page',
    ({ code }) => {
      expect(checkNote(asNote(code)).issues).toEqual([]);
    },
  );

  it('links only to files that it ships, and names no dropped page', () => {
    const shipped = readdirSync(SKILL);
    for (const page of pages) {
      const text = read(page).replace(/^ *```.*?^ *```$/gms, '');
      const links = [...text.matchAll(/\]\(([\w.-]+)\)/g)].map((match) => match[1]);
      expect(shipped, page).toEqual(expect.arrayContaining(links));
      expect(text, page).not.toMatch(/\b(blocks|svg)\.md\b/);
    }
  });

  it('states the choice of the format in the same words as the docs', () => {
    const rule =
      'HTML when the note needs several figures, a figure that Mermaid does not draw well, a mockup of a screen, options side by side, or questions that the reader answers in it.';
    const docs = readFileSync(join(REPO, 'docs/reference/skill.md'), 'utf8');
    for (const text of [read('SKILL.md').replace(/\s+/g, ' '), docs]) {
      expect(text).toContain('Markdown may hold one Mermaid figure.');
      expect(text).toContain(rule);
    }
  });

  it('states where questions go in html.md only', () => {
    const html = read('html.md').replace(/\s+/g, ' ');
    expect(html).toContain('one `question` right below each section whose decision is open');
    expect(html).toContain('Only a question that no single section owns goes at the end');
    const quality = read('document-quality.md').replace(/\s+/g, ' ');
    expect(quality).toContain('The rule for where questions go is in [`html.md`](html.md)');
    for (const page of pages.filter((name) => name !== 'html.md')) {
      expect(read(page).replace(/\s+/g, ' '), page).not.toContain('right below each section');
    }
  });
});

describe('the frozen MDX format', () => {
  it('keeps the vocabulary that old notes are written in', async () => {
    const args = { noun: 'mdx', verb: 'blocks', positional: [], flags: {} };
    const { stdout } = await captureStdout(() => runMdx('blocks', args, HUMAN, '/', false));
    expect(stdout).toBe(readFileSync(join(REPO, 'tests/fixtures/mdx-blocks.md'), 'utf8'));
  });

  it('has a valid example in the skill', () => {
    const [example] = snippets('mdx.md', 'mdx');
    const document = parsePlanMdx(example);
    expect(document.issues).toEqual([]);
    expect(document.blocks.map((block) => block.type)).toContain('callout');
  });
});
