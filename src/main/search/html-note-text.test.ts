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

  it('does not spend seconds on a small file made to be slow', () => {
    // Climbing the ancestors of each text took 19 s on the first one.
    for (const tag of ['<span>x', '<div>x']) {
      const start = performance.now();
      expect(htmlNoteText(tag.repeat(20_000))).toBe('');
      expect(performance.now() - start, tag).toBeLessThan(1000);
    }
  });

  it('reads text inside many elements', () => {
    expect(htmlNoteText(`<p>${'<span>x'.repeat(200)}</p>`)).toBe('x'.repeat(200));
  });

  it('leaves out what a reader does not see', () => {
    const source = `<style>.hidden-rule { color: red }</style>
      <template class="live"><p>later</p></template><script>run()</script>
      <!-- remark --><p data-note="attribute">Seen</p>`;
    expect(htmlNoteText(source)).toBe('Seen');
  });

  it('keeps the labels of a drawing apart', () => {
    const source =
      '<svg><title>hint</title><desc>about</desc><text>Check</text><text>Clean <tspan>up</tspan></text></svg>';
    expect(htmlNoteText(source)).toBe('Check\nClean up');
  });

  it('keeps the words around a line break apart, and the lines of code', () => {
    expect(htmlNoteText('<p>one<br>two</p><pre>a = 1\nb = 2</pre>')).toBe('one two\na = 1\nb = 2');
  });
});
