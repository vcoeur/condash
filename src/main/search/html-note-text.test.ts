import { describe, expect, it } from 'vitest';
import { htmlNoteText } from './html-note-text';

describe('htmlNoteText', () => {
  it('gives each block a line and marks the headings', () => {
    const source = `<!doctype html><title>Page</title>
      <h1>Where <em>notes</em> render</h1>
      <p>One <b>file</b>,
         two places.</p>
      <ul><li>first</li><li>second</li></ul>
      <h2>Next</h2>`;
    expect(htmlNoteText(source)).toBe(
      '# Where notes render\nOne file, two places.\nfirst\nsecond\n## Next',
    );
  });

  it('uses the title when no heading names the note', () => {
    expect(htmlNoteText('<title>Only a title</title><p>Text</p>')).toBe('# Only a title\nText');
  });

  it('takes no line of code for the title', () => {
    const code = '<pre># install\nrun</pre>';
    expect(htmlNoteText(`<title>Deploy plan</title>${code}`)).toBe('# Deploy plan\n# install\nrun');
    expect(htmlNoteText(`<title>Page</title>${code}<h1>Deploy</h1>`)).toBe(
      '# Deploy\n# install\nrun',
    );
  });

  it('takes the title of the page, not the hint of a drawing or a later title', () => {
    expect(htmlNoteText('<svg><title>hint</title></svg><p>Text</p>')).toBe('Text');
    expect(htmlNoteText('<title>First</title><title>Second</title>')).toBe('# First');
  });

  it('splits words at blocks and not at inline tags', () => {
    expect(htmlNoteText('<p>con<b>dash</b> <a href="#x">no</a>te</p>')).toBe('condash note');
    expect(htmlNoteText('<div>one<p>two</p>three</div><td>four<td>five')).toBe(
      'one\ntwo\nthree\nfour\nfive',
    );
  });

  it('keeps a heading or code whole around a drawing', () => {
    expect(htmlNoteText('<h2><svg><path d="M0 0"/></svg>Next</h2><p>Text</p>')).toBe(
      '## Next\nText',
    );
  });

  it('reads a tag to its end, past a quoted `>`', () => {
    expect(htmlNoteText('<p title="a > b" data-x = \'c>d\'>Seen</p>')).toBe('Seen');
    expect(htmlNoteText("<p don't>Seen</p><p>isn't</p>")).toBe("Seen\nisn't");
  });

  it('decodes entities once, and only entities', () => {
    expect(htmlNoteText('<p>a&nbsp;&amp;&#32;b &eacute;&#x2192; &amp;lt; &lt;b&gt;</p>')).toBe(
      'a & b \u00e9\u2192 &lt; <b>',
    );
    expect(htmlNoteText('<p>R&D \\* &unknown; a < b</p>')).toBe('R&D \\* &unknown; a < b');
  });

  it('reads text inside many elements', () => {
    expect(htmlNoteText(`<p>${'<span>x'.repeat(200)}</p>`)).toBe('x'.repeat(200));
  });

  it('leaves out what a reader does not see', () => {
    const source = `<style>.hidden-rule { color: red }</style>
      <template class="live"><p>later</p></template><script>run()</script>
      <!-- remark --><p data-note="attribute">Seen</p>`;
    expect(htmlNoteText(source)).toBe('Seen');
    expect(
      htmlNoteText(
        '<template><template>x</template>y</template><!-->a<!-- > --><STYLE>p</Style >b',
      ),
    ).toBe('ab');
  });

  it('keeps the labels of a drawing apart', () => {
    const source =
      '<svg><title>hint</title><desc>about</desc><text>Check</text><text>Clean <tspan>up</tspan></text></svg>';
    expect(htmlNoteText(source)).toBe('Check\nClean up');
  });

  it('keeps the words around a line break apart, and the lines of code', () => {
    expect(htmlNoteText('<p>one<br>two</p><pre>a = 1\nb = 2</pre>')).toBe('one two\na = 1\nb = 2');
  });

  // An HTML parser takes many seconds on some of these.
  it.each<[string, (index: number) => string]>([
    ['<body> with new attributes', (index) => `<body a${index}>`],
    ['open formatting tags', (index) => `<b id=${index}><p>x`],
    ['nested blocks', () => '<div>x'],
    ['open headings', () => '<h1>x'],
    ['open templates', () => '<template>x'],
    ['open comments', () => '<!-- x '],
    ['misnested comments', () => '<b><!--x--><p></b>'],
    ['a lone <', () => '<'],
    ['open tags', () => '<a '],
    ['open quotes', () => '<a b="'],
    ['quotes of both kinds', () => `<a b="'>`],
    ['open <style>', () => '<style>x'],
    ['closed <style>', () => '<style></style>'],
    ['open <title> with an end tag of another name', () => '<title></titles>'],
    ['a lone &', () => '&'],
    ['entities', () => '&amp;'],
    ['spaces', () => ' '],
  ])('reads a file in time linear in its size: %s', (_name, part) => {
    expectLinearTime((size) => {
      let source = '';
      for (let index = 0; source.length < size; index += 1) source += part(index);
      return source;
    });
  });

  it('reads one tag with very many attributes in linear time', () => {
    expectLinearTime((size) => {
      const attributes = Array.from({ length: size / 10 }, (_, index) => ` a${index}=""`);
      return `<p${attributes.join('')}>x</p>`;
    });
  });
});

/** Four times the size may take about four times as long; quadratic time takes sixteen. */
function expectLinearTime(sourceOfSize: (size: number) => string): void {
  const quarter = shortestTime(sourceOfSize(250_000));
  const whole = shortestTime(sourceOfSize(1_000_000));
  // Under some milliseconds, the clock and the garbage collector decide.
  expect(whole).toBeLessThan(Math.max(quarter, 10) * 10);
}

function shortestTime(source: string): number {
  const times = Array.from({ length: 3 }, () => {
    const start = performance.now();
    htmlNoteText(source);
    return performance.now() - start;
  });
  return Math.min(...times);
}
