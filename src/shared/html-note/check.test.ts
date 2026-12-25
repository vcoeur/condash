import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNote, type NoteIssue } from './check';
import { renderClassesDoc } from './classes-doc';
import { NOTE_CLASSES } from './vocabulary';

const FIXTURES = resolve(__dirname, '../../../tests/fixtures/html-notes');
const HEAD =
  '<!doctype html><meta charset="utf-8"><meta name="condash-note" content="note"><title>T</title>\n';

function issuesOf(body: string): NoteIssue[] {
  return checkNote(HEAD + body).issues;
}

function errorsOf(body: string): string[] {
  return issuesOf(body)
    .filter(({ severity }) => severity === 'error')
    .map(({ message }) => message);
}

function warningsOf(body: string): string[] {
  return issuesOf(body)
    .filter(({ severity }) => severity === 'warning')
    .map(({ message }) => message);
}

/** File → text that must appear in its errors, once per listed entry. */
const HOSTILE: Record<string, string[]> = {
  base: ['"base"'],
  'body-handler-late': ['"onload"'],
  'css-image-set': ['image-set()', '-webkit-image-set()'],
  'css-import': ['@import', '@import', '@import'],
  'css-url': ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.woff2', 'g.png', 'h.svg', 'i.svg'],
  'custom-element': ['"x-evil"', '"is"', '"contenteditable"', '"autofocus"', '"tabindex"'],
  'data-html-url': ['data:text/html', 'data:image/svg+xml', 'vbscript:', 'file:', 'blob:'],
  'declarative-shadow-root': ['"template"', '"onerror"'],
  'event-handlers': ['"onerror"', '"onclick"', '"onload"', '"onclick"', '"ontoggle"'],
  form: ['"form"', '"button"', 'input type "image"', '"src"'],
  frames: ['"iframe"', '"object"', '"embed"', '"webview"'],
  'javascript-url': Array(5).fill('is not allowed here'),
  link: ['"link"', '"link"'],
  'live-part': ['not supported yet'],
  'meta-refresh': ['"http-equiv"', '"http-equiv"'],
  'mutation-comment': ['"onerror"', '"onerror"'],
  'mutation-foreign-object': ['"foreignObject"', '"onerror"'],
  'mutation-mathml': ['"math"', '"mtext"', '"mglyph"'],
  'mutation-noscript': ['"noscript"'],
  'mutation-svg-style': ['"onerror"', '"<" in a <style>'],
  'protocol-relative': Array(4).fill('evil.invalid'),
  'remote-image': ['a.png', 'b.png', 'c.png'],
  'script-in-body': ['"script"'],
  'script-in-svg': ['"script"', '"script"'],
  'script-in-table': ['"script"'],
  'script-in-template': ['"template"', '"script"'],
  'script-unclosed': ['"script"'],
  srcset: ['"srcset"', '"picture"', '"source"', '"video"'],
  'style-in-svg': ['<style> inside an SVG', '<style> inside an SVG'],
  'style-breakout': ['"onerror"'],
  'style-markup': ['"<" in a <style>'],
  'svg-animate-href': ['"animate"', '"set"', '"animateTransform"', '"animateMotion"'],
  'svg-use-external': ['a.svg#x', 'other.svg#x', 'data:image/svg+xml'],
  'xml-base': ['"xml:base"'],
};

describe('hostile notes', () => {
  it('has an expectation for every fixture', () => {
    const files = readdirSync(join(FIXTURES, 'hostile')).map((file) =>
      file.replace('.note.html', ''),
    );
    expect(files.sort()).toEqual(Object.keys(HOSTILE).sort());
  });

  for (const [name, expected] of Object.entries(HOSTILE)) {
    it(`reports ${name}`, () => {
      const source = readFileSync(join(FIXTURES, 'hostile', `${name}.note.html`), 'utf8');
      const errors = checkNote(source).issues.filter(({ severity }) => severity === 'error');
      for (const text of new Set(expected)) {
        const wanted = expected.filter((entry) => entry === text).length;
        const found = errors.filter(({ message }) => message.includes(text)).length;
        expect(found, `${text} in ${JSON.stringify(errors)}`).toBeGreaterThanOrEqual(wanted);
      }
    });
  }
});

describe('checkNote', () => {
  it('accepts the sample note', () => {
    const source = readFileSync(join(FIXTURES, 'sample.note.html'), 'utf8');
    expect(checkNote(source)).toEqual({
      title: 'Where a visual note renders',
      kind: 'design',
      issues: [],
      localReferences: [],
    });
  });

  it('gives the line of an attribute and of a rule in a style, CRLF included', () => {
    const body =
      '<p>\r\n<svg\r\n viewBox="0 0 1 1"\r\n onload="x"></svg>\r\n<style>\r\n.a { color: red }\r\n</style>';
    expect(issuesOf(body).map(({ line }) => line)).toEqual([5, 7]);
  });

  it('warns about a missing title and metas', () => {
    expect(checkNote('<p>x</p>').issues.map(({ message }) => message)).toEqual([
      'missing <title>',
      expect.stringContaining('condash-note'),
      expect.stringContaining('charset'),
    ]);
  });

  it('reads the head behind a byte order mark', () => {
    expect(checkNote(`\ufeff${HEAD}<p>x</p>`)).toMatchObject({ title: 'T', issues: [] });
  });

  it('accepts ordinary links, and lists local files with their decoded path', () => {
    const body =
      '<a href="https://example.com/?a=1">a</a><a href="mailto:a@example.com">b</a><a href="#c">c</a>\n' +
      '<a href="03-other%20note.md#part">d</a><img src="shots/a.png" alt="">';
    const check = checkNote(HEAD + body);
    expect(check.issues).toEqual([]);
    expect(check.localReferences).toEqual([
      { use: 'link', path: '03-other note.md', line: 3 },
      { use: 'image', path: 'shots/a.png', line: 3 },
    ]);
  });

  it('refuses a local file in CSS and in an SVG reference', () => {
    expect(errorsOf('<style>.a { background: url(a.png) }</style>')).toHaveLength(1);
    expect(errorsOf('<svg><use href="a.svg#b"/><rect fill="url(#g)"/></svg>')).toHaveLength(1);
  });

  it('warns about a class that nothing defines', () => {
    expect(warningsOf('<p class="lead nope">x</p>')).toEqual([
      expect.stringContaining('unknown class "nope"'),
    ]);
    const styled =
      '<p class="nope other">x</p><style>@media print { p:not(.nope), .\\6fther { margin: .5em } }</style>';
    expect(warningsOf(styled)).toEqual([]);
  });

  it('warns about a shared class where it has no effect', () => {
    expect(warningsOf('<div class="box">x</div><p class="pick">x</p>')).toEqual([
      'class "box" has no effect on <div>',
      'class "pick" has no effect on <p>',
    ]);
  });

  it('accepts Mermaid and code blocks', () => {
    const body =
      '<pre class="mermaid">graph TD; A--&gt;B</pre><pre><code class="language-ts">x</code></pre>';
    expect(issuesOf(body)).toEqual([]);
  });

  it('warns about fixed colours, but not about theme colours', () => {
    const fixed =
      '<style>.a { color: #fff; border: 1px solid Red; box-shadow: 0 0 2px rgb(0 0 0 / 10%) }</style>';
    expect(warningsOf(fixed)).toHaveLength(3);
    const themed = `<style>
      #add { color: var(--wf-ink); fill: currentColor; font-family: Tan }
      .red:hover { background: color-mix(in srgb, var(--wf-warn) 10%, transparent) }
      .red { color: rgb(from var(--wf-ink) r g b / 50%) }
    </style>`;
    expect(warningsOf(themed)).toEqual([]);
  });

  it('warns once per SVG with fixed colours, unless it is marked light', () => {
    const shapes = '<rect fill="#fff"/><rect style="stroke: black"/>';
    expect(warningsOf(`<svg>${shapes}</svg><svg>${shapes}</svg>`)).toHaveLength(2);
    expect(warningsOf(`<svg class="light">${shapes}</svg>`)).toEqual([]);
    expect(warningsOf('<svg><rect fill="none" stroke="currentColor"/></svg>')).toEqual([]);
  });

  it('reports broken questions', () => {
    const option = '<input type="radio" name="q" value="a">';
    const question = (attributes: string, content: string): string =>
      `<fieldset class="question" ${attributes}>${content}</fieldset>`;
    expect(errorsOf(question('', option))).toEqual(['question without a name']);
    expect(errorsOf(question('name="q"', option) + question('name="q"', option))).toHaveLength(2);
    expect(errorsOf(question('name="q"', option + option))).toEqual([
      'option value "a" is used twice',
    ]);
    expect(errorsOf(question('name="q"', '<input type="checkbox">'))).toEqual([
      'question option without a value',
    ]);
    expect(errorsOf(question('name="q"', '<input type="radio" value="a">'))).toEqual([
      'radio option needs name="q"',
    ]);
    expect(errorsOf(question('name="q"', '<p>nothing to answer</p>'))).toHaveLength(1);
    expect(errorsOf(question('name="q"', `${option}<textarea></textarea>`))).toHaveLength(1);
  });

  it('warns about an answer field outside a question', () => {
    expect(warningsOf('<textarea></textarea>')).toHaveLength(1);
  });

  it('keeps terminal control characters out of its messages', () => {
    const messages = errorsOf('<p \u001b[31mx="1">x</p><a href="\u009b31m:x">y</a>').join('');
    // eslint-disable-next-line no-control-regex
    expect(messages).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  it('survives very deep nesting', () => {
    expect(errorsOf('<div>'.repeat(20_000) + '<script></script>')).toEqual([
      'element "script" is not allowed',
    ]);
  });
});

describe('renderClassesDoc', () => {
  it('describes every shared class', () => {
    const markdown = renderClassesDoc();
    for (const { description } of NOTE_CLASSES) expect(markdown).toContain(description);
  });

  it('gives examples that pass the check', () => {
    const [head, questions] = [...renderClassesDoc().matchAll(/```html\n([\s\S]*?)```/g)].map(
      (match) => match[1],
    );
    expect(checkNote(head + questions).issues).toEqual([]);
  });
});
