import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNote, type NoteIssue } from './check';
import { renderClassesDoc } from './classes-doc';
import { scanCss } from './css';
import {
  classifyNoteUrl,
  isAllowedAttribute,
  isAllowedCssAtRule,
  isAllowedCssFunction,
  isAllowedInputType,
  MAX_COPIED_ELEMENTS,
  MAX_ELEMENTS,
  MAX_NESTING_DEPTH,
} from './policy';
import { parseNoteWithinLimits, parseShallowNote } from './source';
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
  'absolute-path': Array(4).fill('absolute path'),
  base: ['"base"'],
  'body-handler-late': ['"onload"'],
  'css-attr-type': Array(6).fill('attr() with more than a name'),
  'css-comment-open': ['a.png'],
  'css-false-space': ['a', 'b', 'c', 'd'].flatMap((key) => [`block-${key}`, `inline-${key}`]),
  'css-image-set': ['image-set()', '-webkit-image-set()'],
  'css-import': ['@import', '@import', '@import'],
  'css-url': ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.woff2', 'g.png', 'h.svg', 'i.svg'],
  'custom-element': ['"x-evil"', '"is"', '"contenteditable"', '"autofocus"', '"tabindex"'],
  'data-html-url': ['data:text/html', 'data:image/svg+xml', 'vbscript:', 'file:', 'blob:'],
  'declarative-shadow-root': ['"template"', '"onerror"'],
  'encoded-path': Array(7).fill('is not allowed here'),
  'encoding-declared': ['encoding "iso-2022-jp"', 'must begin with'],
  'encoding-xml': ['must begin with'],
  'event-handlers': ['"onerror"', '"onclick"', '"onload"', '"onclick"', '"ontoggle"'],
  form: ['"form"', '"button"', 'input type "image"', '"src"'],
  frames: ['"iframe"', '"object"', '"embed"', '"webview"'],
  'input-types': ['"password"', '"file"', '"chec\u212abox"', '"text"'],
  'javascript-url': Array(5).fill('is not allowed here'),
  link: ['"link"', '"link"'],
  'live-part': ['not supported yet'],
  'meta-referrer': ['<meta name="referrer">'],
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
  'use-cycle': Array(4).fill('holds another <use>'),
  'use-nested': [...Array(3).fill('holds another <use>'), 'plain "#id"'],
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

  it('wants the encoding declared where every browser reads it', () => {
    const rest = '<meta name="condash-note" content="note"><title>T</title>';
    const encodingErrors = (start: string): string[] =>
      checkNote(start + rest)
        .issues.filter(({ severity }) => severity === 'error')
        .map(({ message }) => message);
    const charset = '<meta charset="utf-8">';
    const accepted = [
      charset,
      '<META charset=UTF-8 />',
      `<!DOCTYPE html>\r\n<html lang="en" class="a b">\r\n<head>\r\n  ${charset}`,
      `${charset}<meta charset="utf-8">`,
      `<html lang=en>${charset}`,
      `<html lang='en' title='say "hi"'>${charset}`,
      `<!doctype html><html lang=en data-v2="1" class='a'><head>${charset}`,
    ];
    for (const start of accepted) expect(encodingErrors(start), start).toEqual([]);

    const missing = ['', '<!-- <meta charset="utf-8"> -->', `<title>${charset}</title>`];
    for (const start of missing) {
      expect(encodingErrors(start), start).toEqual(['missing <meta charset="utf-8">']);
    }
    const misplaced = [
      `<!-- a -->${charset}`,
      `<title>a</title>${charset}`,
      `<?xml version="1.0" encoding="iso-2022-jp"?>${charset}`,
      `<html/lang="a b">${charset}`,
      `${' '.repeat(1024)}${charset}`,
      '<meta charset="&#117;tf-8">',
      ...['"', "'"].flatMap((mark) => [
        `<html title=${mark}a > b${mark}>${charset}`,
        `<html title=${mark}<meta charset=utf-16>${mark}>${charset}`,
        `<html title=${mark}a${mark}lang=en>${charset}`,
        `<html title=${mark}${'a'.repeat(1024)}${mark}>${charset}`,
      ]),
      `<html title=${'a'.repeat(1024)}>${charset}`,
      `<html title=a"b>${charset}`,
      `<html title=a/>${charset}`,
      `<html title=caf\u00e9>${charset}`,
    ];
    for (const start of misplaced) {
      expect(encodingErrors(start), start).toContainEqual(expect.stringContaining('must begin'));
    }
    for (const encoding of ['utf-16', 'iso-2022-jp', 'utf-7', '', 'utf-8 x', 'windows-1252']) {
      expect(encodingErrors(`${charset}<meta charset="${encoding}">`)).toEqual([
        `encoding ${JSON.stringify(encoding)} is not allowed: use utf-8`,
      ]);
    }
  });

  it('refuses a file that a browser takes for UTF-16', () => {
    const wide = (text: string): string => [...text].map((letter) => `${letter}\0`).join('');
    const source = `${wide('<?xml?>')}${HEAD}<p>x</p>${wide('<script src=a.js></script>')}`;
    expect(checkNote(source).issues).toContainEqual({
      severity: 'error',
      message: 'the file holds a NUL character',
    });
    expect(errorsOf('<p>a\0b</p>')).toEqual(['the file holds a NUL character']);
  });

  it('checks every attribute of a <meta>', () => {
    expect(errorsOf('<meta charset="utf-8" name="referrer" content="unsafe-url">')).toEqual([
      '<meta name="referrer"> is not allowed',
    ]);
  });

  it('refuses a remote address in every SVG attribute that takes one', () => {
    const names = ['fill', 'stroke', 'mask', 'clip-path', 'marker-start', 'marker-mid'];
    for (const name of [...names, 'marker-end']) {
      const errorsWith = (address: string): string[] =>
        errorsOf(`<svg><path ${name}="url(${address})"/></svg>`);
      expect(errorsWith('https://evil.invalid/a.svg#b'), name).toEqual([
        expect.stringContaining('remote file'),
      ]);
      expect(errorsWith('#b'), name).toEqual([]);
    }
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

  it('refuses every CSS function that loads a file from a string', () => {
    for (const name of ['image', 'src', 'image-set', '-webkit-image-set']) {
      expect(errorsOf(`<p style='background: ${name}("a.png")'>x</p>`)).toEqual([
        `"${name}()" is not allowed in CSS`,
      ]);
    }
  });

  it('reads url() in any case, with escapes and comments', () => {
    // Each name ends the escape its own way; CRLF after a hex escape is one character.
    const names = [
      'URL',
      'uRl',
      'u\\72l',
      'u\\72 l',
      'u\\72\tl',
      'u\\72\nl',
      'u\\72\fl',
      'u\\72\r\nl',
    ];
    for (const name of [...names, '\\75\\52\\4c', '\\000075rl']) {
      for (const address of ['a.png', '"a.png"', ' "a.png" ']) {
        expect(scanCss(`x: ${name}(${address})`).urls, name).toEqual([
          { text: 'a.png', offset: 3 },
        ]);
      }
    }
    // With two characters after the escape, the second one ends the name.
    expect(scanCss('x: u\\72\n\nl(a.png)').urls).toEqual([]);
  });

  it('reads escaped characters and escaped line breaks inside a string', () => {
    for (const lineBreak of ['\n', '\r', '\f', '\r\n']) {
      expect(scanCss(`x: url("a\\${lineBreak}b.png")`).urls[0].text).toBe('ab.png');
      expect(scanCss(`x: "\\${lineBreak}; y: url(a.png); z: "`).urls).toEqual([]);
    }
    expect(scanCss('x: "\\"; y: url(a.png); z: "').urls).toEqual([]);
    expect(scanCss('x: url("\\61\\"b\\)")').urls[0].text).toBe('a"b)');
  });

  it('takes every character beyond ASCII into a name, as Chromium does', () => {
    const split: string[] = [];
    for (let code = 0x80; code <= 0xffff; code += 1) {
      const { classNames } = scanCss(`.a${String.fromCharCode(code)}b{}`);
      if ([...classNames][0]?.length !== 3) split.push(code.toString(16));
    }
    expect(split).toEqual([]);
    // Read as url(), the first quote would be skipped and the last one hide the address.
    expect(scanCss(`x: \u00d7url(a")'"); y: url(b.png); z: "'"`).urls).toHaveLength(1);
  });

  it('refuses a malformed url()', () => {
    for (const css of ['url(a b)', 'url(a"b)', 'url(var(--x))', 'url("a\n)']) {
      expect(scanCss(`x: ${css}`).forbiddenLoads[0], css).toEqual({
        text: 'malformed url()',
        offset: 3,
      });
    }
  });

  it('gives offsets into the text as written', () => {
    const before = '\r\n\f\0\u00d7\ud83c\udfa8 /* \r\n */ "\\\r\n"';
    expect(scanCss(`${before} url(a.png)`).urls[0].offset).toBe(before.length + 1);
  });

  it('refuses attr() with more than an attribute name', () => {
    const refused = [
      'background: attr(data-u type(*))',
      '--v: attr(data-u type(<image>)); background: var(--v)',
      'width: ATTR(data-u px)',
      'content: at\\74r(data-u, "x")',
      'content: attr(a|data-u)',
      'content: attr(',
    ];
    for (const css of refused) {
      expect(scanCss(css).forbiddenLoads, css).toContainEqual({
        text: 'attr() with more than a name',
        offset: expect.any(Number),
      });
    }
    expect(scanCss('content: attr( /**/ data-u ) "x"').forbiddenLoads).toEqual([]);
  });

  it('refuses a function or an at-rule that is not in the lists', () => {
    expect(errorsOf('<style>.a { background: cross-\\66 ade(red, red) }</style>')).toEqual([
      '"cross-fade()" is not allowed in CSS',
    ]);
    expect(errorsOf('<p style="color: --mine(red)">x</p>')).toEqual([
      '"--mine()" is not allowed in CSS',
    ]);
    for (const rule of ['import "a.css"', 'IMPORT "a.css"', 'namespace "a"', 'unknown x']) {
      const name = rule.split(' ')[0].toLowerCase();
      expect(errorsOf(`<style>@${rule};</style>`)).toEqual([`"@${name}" is not allowed in CSS`]);
    }
    expect(errorsOf('<style>@function --f() { result: 1 }</style>')).toContain(
      '"@function" is not allowed in CSS',
    );
    expect(
      errorsOf('<style>@supports (background: paint(x)) { a { color: red } }</style>'),
    ).toEqual(['"paint()" is not allowed in CSS']);
  });

  it('accepts ordinary CSS functions and at-rules in any case', () => {
    const css = `@property --p { syntax: "*"; inherits: false }
      @layer base { a:not(.x):NTH-CHILD(2n + 1)::before { width: CALC(1px + var(--p)) } }
      @media (width > 1px) { @supports selector(:has(a)) { a { transform: translateX(1px) } } }
      @container style(--p: 1) { a { filter: blur(1px); clip-path: polygon(0 0, 1px 1px) } }
      @keyframes k { to { transition: all 1s cubic-bezier(0, 0, 1, 1) } }
      @property --angle { syntax: "\\3c angle>"; inherits: false; initial-value: 0deg }
      @page { margin: 2cm; @bottom-center { content: counter(page) } @top-left { content: "x" } }
      @scope (.a) to (.b) { p { animation-timeline: view(); padding: env(safe-area-inset-top, 0) } }
      @starting-style { p { opacity: 0; animation-timeline: scroll(root) } }
      @counter-style dots { system: cyclic; symbols: "*"; suffix: " " }`;
    expect(errorsOf(`<style>${css}</style>`)).toEqual([]);
    expect([isAllowedCssFunction('ROTATEx'), isAllowedCssAtRule('Media')]).toEqual([true, true]);
  });

  it('reads the CSS behind a broken string or a comment that looks closed', () => {
    const load = 'background: url(https://evil.invalid/a.png)';
    for (const lineBreak of ['&#10;', '&#13;', '&#12;']) {
      expect(errorsOf(`<p style='content: "${lineBreak}; ${load}; x: "'>x</p>`)).toHaveLength(1);
    }
    // `/*/` opens a comment without closing it, so the quote is inside the comment.
    expect(errorsOf(`<p style='/*/ " */ ${load}; x: "'>x</p>`)).toHaveLength(1);
  });

  it('says how to write a "<" that CSS needs', () => {
    expect(errorsOf('<style>@property --a { syntax: "<angle>"; inherits: false }</style>')).toEqual(
      [expect.stringContaining('syntax: "\\3c angle>"')],
    );
  });

  it('refuses what only fonts and shadow trees need', () => {
    expect(errorsOf('<style>@font-face { font-family: a }</style>')).toHaveLength(1);
    for (const selector of [':host(a)', ':host-context(a)', '::part(a)', '::slotted(a)']) {
      expect(errorsOf(`<style>${selector} { margin: 0 }</style>`), selector).toHaveLength(1);
    }
  });

  it('decides on the decoded path of a local address', () => {
    for (const url of ['a.png', '../../other/b.png', 'caf%C3%A9%20%23.png', 'ab%3Ac.png']) {
      expect(classifyNoteUrl(url), url).toBe('local');
    }
    const refused = ['/a.png', '%2Fa.png', 'a\\b.png', '%5C%5Chost/a', 'c%3Aa.png', '100%.png'];
    for (const url of refused) expect(classifyNoteUrl(url), url).toBe('unsafe');
  });

  it('accepts markup that does nothing in a note', () => {
    const body = `<meta name="viewport" content="width=device-width"><style media="print"></style>
      <nav data-a="1"><a href="#x" target="_blank" rel="noopener">x</a></nav>
      <address>a<wbr>b</address><img src="a.png" alt="" loading="lazy">
      <svg focusable="false" shape-rendering="crispEdges" data-name="x">
      <text font-variant="small-caps">x</text><a href="#x" target="_blank" rel="noopener"></a></svg>`;
    expect(issuesOf(body)).toEqual([]);
    expect(isAllowedAttribute('svg', 'g', 'data-name')).toBe(true);
    expect(errorsOf('<meta name="referrer" content="unsafe-url">')).toHaveLength(1);
  });

  it('allows two input types, in any case', () => {
    const types = ['radio', 'CheckBox', '', 'text', 'password', 'file', 'image', 'chec\u212abox'];
    expect(types.filter(isAllowedInputType)).toEqual(['radio', 'CheckBox']);
  });

  it('warns about markup that is left open and hides the rest', () => {
    expect(issuesOf('<p>x</p>\n<!-- oops <p>rest</p>')).toEqual([
      { severity: 'warning', message: expect.stringContaining('comment is not closed'), line: 3 },
    ]);
    expect(checkNote('<title>T<p>all').issues).toContainEqual({
      severity: 'warning',
      message: expect.stringContaining('<title> is not closed'),
      line: 1,
    });
    expect(issuesOf('<!-- a --><!--><!---><!-- b --!><?c><p>x</p>')).toEqual([]);
  });

  it('reports a Git LFS pointer instead of a note', () => {
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 1\n`;
    expect(checkNote(pointer).issues).toEqual([
      { severity: 'error', message: expect.stringContaining('Git LFS pointer') },
    ]);
  });

  it('gives the line of many colours without counting from the top each time', () => {
    const lines = checkNote(`<style>\n${'.a { color: red }\n'.repeat(20_000)}</style>`)
      .issues.filter(({ message }) => message.includes('fixed colour'))
      .map(({ line }) => line);
    expect(lines).toEqual(Array.from({ length: 20_000 }, (_, index) => index + 2));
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
    expect(warningsOf(`<svg><mask id="m">${shapes}</mask></svg>`)).toEqual([]);
    expect(warningsOf(`<svg><mask id="m">${shapes}</mask>${shapes}</svg>`)).toHaveLength(1);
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

  it('reads an address with many inner spaces in linear time', () => {
    const started = performance.now();
    expect(classifyNoteUrl(`a${' '.repeat(100_000)}b`)).toBe('local');
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(classifyNoteUrl('\u0000 \n#a \u001f')).toBe('fragment');
  });

  it('checks colours and fields under many nested elements in linear time', () => {
    const nest = (open: string, close: string): string =>
      (open.repeat(200) + close.repeat(200)).repeat(25);
    const shapes = nest('<g fill="#fff">', '</g>');
    const started = performance.now();
    expect(warningsOf(`<svg>${shapes}</svg>`)).toHaveLength(1);
    expect(warningsOf(nest('<span><input type="radio">', '</span>'))).toHaveLength(5_000);
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it('limits how deep elements are nested, <html> and <body> included', () => {
    const nested = (count: number): string => '<div>'.repeat(count) + '</div>'.repeat(count);
    expect(errorsOf(nested(MAX_NESTING_DEPTH - 2))).toEqual([]);
    const message = 'more than 256 elements are nested in one another';
    expect(errorsOf(nested(MAX_NESTING_DEPTH - 1))).toEqual([message]);
    const started = performance.now();
    for (const tag of ['<div>', '<span>', '<svg><g>', '<b><div></b>']) {
      expect(errorsOf(tag.repeat(30_000)), tag).toEqual([message]);
    }
    expect(performance.now() - started).toBeLessThan(1_000);
    // What is closed again does not count, in whatever order.
    expect(errorsOf('<b><i>x</b></i><table><tr><td><p>x</table>'.repeat(1_000))).toEqual([]);
  });

  it('limits how many elements are made, those that no tag of their own asks for included', () => {
    const message = expect.stringContaining('makes more than 50000 elements');
    // Each paragraph or row opens the 240 formatting tags again.
    const formats = Array.from({ length: 240 }, (_, i) => `<b id=${i}>`).join('');
    const reopened = [
      `<p>${formats}${'<p>x'.repeat(20_000)}`,
      `<p>${formats}${'<p><table>x</table>'.repeat(5_000)}`,
      `<p>${formats}${'<p><svg><g/></svg>'.repeat(5_000)}`,
      // Moved in front of the table, and closed again by the next row.
      `<p>${formats}<p><table>${'<tr>x'.repeat(5_000)}`,
      // Closed in the wrong order, which copies each <b> and <i>.
      '<b><i><p>x</b></i></p>'.repeat(10_000),
    ];
    const plain = ['<br>', '<svg><g/></svg>'];
    const started = performance.now();
    for (const body of [...reopened, ...plain.map((tag) => tag.repeat(MAX_ELEMENTS))]) {
      expect(errorsOf(body), body.slice(-20)).toEqual([message]);
    }
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('tells which limit was passed, counting <html>, <head> and <body>', () => {
    const drawing = (paths: number): string => `<svg>${'<path/>'.repeat(paths)}</svg>`;
    const most = MAX_ELEMENTS - 4;
    expect(parseShallowNote(drawing(most), MAX_NESTING_DEPTH)).not.toBeNull();
    expect(parseShallowNote(drawing(most + 1), MAX_NESTING_DEPTH)).toBeNull();
    expect(parseNoteWithinLimits(drawing(most + 1), MAX_NESTING_DEPTH)).toBe('elements');
    expect(parseNoteWithinLimits('<div>'.repeat(300), MAX_NESTING_DEPTH)).toBe('depth');
  });

  // Never open these two in a browser: the copies would fill the memory.
  it('refuses copies of copies without making them', () => {
    const levels = Array.from(
      { length: 14 },
      (_, level) => `<g id="a${level + 1}">${`<use href="#a${level}"/>`.repeat(4)}</g>`,
    );
    const bomb = `<svg><defs><g id="a0"><rect/></g>${levels.join('')}</defs></svg>`;
    // Only the four of the first level copy something that holds no <use>.
    expect(errorsOf(bomb)).toEqual(Array(13 * 4).fill(expect.stringContaining('another <use>')));
    const chain = Array.from({ length: 40_000 }, (_, i) => `<use id="a${i}" href="#a${i + 1}"/>`);
    const started = performance.now();
    expect(errorsOf(`<svg>${chain.join('')}</svg>`)).toHaveLength(39_999);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('limits how many elements a note copies', () => {
    const shape = `<g id="a">${'<path/>'.repeat(99)}</g>`;
    const uses = MAX_COPIED_ELEMENTS / 100;
    const drawing = (count: number): string =>
      `<svg>${shape}${'<use href="#a"/>'.repeat(count)}</svg>`;
    expect(errorsOf(drawing(uses))).toEqual([]);
    expect(errorsOf(drawing(uses + 2))).toEqual(
      Array(2).fill('<use> makes too many copies: a note may copy 10000 elements in all'),
    );
  });

  it('reads the target of a <use> in one way only', () => {
    const nested = '<g id="a"><use href="#b"/></g>';
    for (const address of ['#%61', ' #a', '#a%zz', '#a b', '#', '#&#9;a']) {
      expect(errorsOf(`<svg>${nested}<use href="${address}"/></svg>`), address).toEqual([
        expect.stringContaining('plain "#id" address'),
      ]);
    }
    // Either address may be the one a browser follows, and either element the one it finds.
    expect(errorsOf(`<svg>${nested}<use href="#c" xlink:href="#a"/></svg>`)).toHaveLength(1);
    expect(errorsOf(`<svg><g id="a"/>${nested}<use href="#a"/></svg>`)).toHaveLength(1);
    expect(errorsOf('<svg><g id="caf\u00e9"/><use href="#caf\u00e9"/></svg>')).toEqual([]);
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
