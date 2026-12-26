import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNote } from './check';
import {
  applyAnswers,
  extractQuestions,
  hasReplacementCharacter,
  type NoteAnswer,
} from './questions';

const SAMPLE = readFileSync(
  resolve(__dirname, '../../../tests/fixtures/html-notes/sample.note.html'),
  'utf8',
);

const NOTE = `<!doctype html>
<title>é 🎨 T</title>
<fieldset class="question" name="colour">
  <legend>Which <em>colour</em>?</legend>
  <label><input type="radio" name="colour" value="red" checked> Red</label>
  <label><input type=radio name=colour value=blue/> Blue</label>
  <input type="radio" name="colour" value="green" id="g"><label for="g">Green &amp; co</label>
</fieldset>
<fieldset class="question" name="sizes">
  <label><input type="checkbox" value="s"> S</label>
  <label><input
    type='checkbox'   value = "m"
    CHECKED = "x"
  > M</label>
  <label><input type="checkbox" value="l"  checked/> L</label>
</fieldset>
<fieldset class="question" name="comments"><legend>Comments</legend>
<textarea rows="4">
old &lt;b&gt; text</textarea>
</fieldset>
`;

function save(source: string, answers: Record<string, NoteAnswer>): string {
  const result = applyAnswers(source, answers);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.source;
}

function answersOf(source: string): Record<string, NoteAnswer> {
  return Object.fromEntries(extractQuestions(source).map(({ name, answer }) => [name, answer]));
}

describe('extractQuestions', () => {
  it('reads the three modes with their options and answers', () => {
    expect(extractQuestions(NOTE)).toEqual([
      {
        name: 'colour',
        legend: 'Which colour?',
        mode: 'single',
        options: [
          { value: 'red', label: 'Red' },
          { value: 'blue/', label: 'Blue' },
          { value: 'green', label: 'Green & co' },
        ],
        answer: ['red'],
      },
      {
        name: 'sizes',
        legend: '',
        mode: 'multiple',
        options: [
          { value: 's', label: 'S' },
          { value: 'm', label: 'M' },
          { value: 'l', label: 'L' },
        ],
        answer: ['m', 'l'],
      },
      { name: 'comments', legend: 'Comments', mode: 'text', options: [], answer: 'old <b> text' },
    ]);
  });

  it('keeps the inputs of a nested question out of the outer one', () => {
    const inner =
      '<fieldset class="question" name="inner"><input type="checkbox" value="b"></fieldset>';
    const outer = `<fieldset class="question" name="outer"><input type="checkbox" value="a">${inner}</fieldset>`;
    const values = extractQuestions(outer).map(({ name, options }) => [
      name,
      ...options.map(({ value }) => value),
    ]);
    expect(values).toEqual([
      ['outer', 'a'],
      ['inner', 'b'],
    ]);
  });

  it('takes the last checked radio, as a browser does', () => {
    const option = (value: string): string =>
      `<input type="radio" name="q" value="${value}" checked>`;
    const source = `<fieldset class="question" name="q">${option('a')}${option('b')}</fieldset>`;
    expect(answersOf(source)).toEqual({ q: ['b'] });
  });

  it('reads the type of an input as the checker does', () => {
    const source = (type: string): string =>
      `<fieldset class="question" name="q"><input type="${type}" value="a"></fieldset>`;
    expect(extractQuestions(source('CHECKBOX'))).toHaveLength(1);
    expect(extractQuestions(source('chec\u212abox'))).toEqual([]);
  });

  it('finds the label of each of many options in linear time', () => {
    const question = (content: string): string =>
      `<fieldset class="question" name="q">${content}</fieldset>`;
    const readingTime = (count: number): number => {
      const inputs = Array.from(
        { length: count },
        (_, i) => `<input type="checkbox" value="${i}" id="i${i}">`,
      );
      const labels = Array.from({ length: count }, (_, i) => `<label for="i${i}">L${i}</label>`);
      const apartSource = question(inputs.join('') + labels.join(''));
      const sharedSource = question(`<label>${inputs.join('x')}</label>`);
      const started = performance.now();
      const [apart] = extractQuestions(apartSource);
      const [shared] = extractQuestions(sharedSource);
      const elapsed = performance.now() - started;
      expect(apart.options.at(-1)).toEqual({ value: `${count - 1}`, label: `L${count - 1}` });
      expect(shared.options.at(-1)?.label).toHaveLength(count - 1);
      return elapsed;
    };

    // The same number of options on both sides, so a busy machine slows both alike.
    const measure = (): { fourSmall: number; large: number } => {
      let fourSmall = 0;
      for (let i = 0; i < 4; i += 1) fourSmall += readingTime(2_500);
      return { fourSmall, large: readingTime(10_000) };
    };
    measure(); // Warm-up.
    const rounds = Array.from({ length: 5 }, measure);
    const fourSmall = Math.min(...rounds.map((round) => round.fourSmall));
    const large = Math.min(...rounds.map((round) => round.large));
    // Four times the options take about 4 times as long when linear, 16 when quadratic.
    const growth = large / (fourSmall / 4);
    expect(growth).toBeLessThan(10);
  }, 60_000);

  it('leaves out a question that cannot be saved', () => {
    const twice = '<fieldset class="question" name="q"><textarea></textarea></fieldset>'.repeat(2);
    expect(extractQuestions(twice)).toEqual([]);
  });

  it('refuses an unclosed textarea, whose text would be the rest of the file', () => {
    const source = '<fieldset class="question" name="q"><textarea>a</fieldset><p>rest</p>';
    expect(extractQuestions(source)).toEqual([]);
    expect(checkNote(source).issues.map(({ message }) => message)).toContain(
      'textarea is not closed',
    );
  });
});

describe('applyAnswers', () => {
  it('changes one line of the sample', () => {
    const updated = save(SAMPLE, { where: ['app'] });
    const before = SAMPLE.split('\n');
    const changed = updated.split('\n').filter((line, index) => line !== before[index]);
    expect(changed).toEqual([
      '  <label><input checked type="radio" name="where" value="app"> Inside the app page (recommended)</label>',
    ]);
  });

  it('moves a single choice and leaves every other character alone', () => {
    expect(save(NOTE, { colour: ['blue/'] })).toBe(
      NOTE.replace('value="red" checked>', 'value="red">').replace(
        '<input type=radio',
        '<input checked type=radio',
      ),
    );
  });

  it('removes a checked attribute however it is written', () => {
    expect(save(NOTE, { sizes: [] })).toBe(
      NOTE.replace('"m"\n    CHECKED = "x"\n', '"m"\n').replace('  checked/>', '  />'),
    );
    const question = (input: string): string =>
      `<fieldset class="question" name="q">${input}</fieldset>`;
    const cases = [
      ['<input value=a type=checkbox checked/>', '<input value=a type=checkbox />'],
      ['<input type="checkbox" checked="x"value="a">', '<input type="checkbox" value="a">'],
      ['<input/checked/type=checkbox value=a>', '<input//type=checkbox value=a>'],
      ['<input checked type=checkbox value=a>', '<input type=checkbox value=a>'],
      [
        '<input type=checkbox checked value=a CHECKED="x" checked>',
        '<input type=checkbox value=a>',
      ],
      // A no-break space is part of a name in HTML, not a separator.
      ['<input type=checkbox value=a checked="x"\u00a0b>', '<input type=checkbox value=a \u00a0b>'],
    ];
    for (const [before, after] of cases) {
      expect(save(question(before), { q: [] })).toBe(question(after));
    }
  });

  it('gives the original back when an answer is added then removed', () => {
    expect(save(save(SAMPLE, { where: ['view'] }), { where: [] })).toBe(SAMPLE);
  });

  it('changes nothing when the same answers are saved again', () => {
    const answers = { colour: ['green'], sizes: ['l', 's'], comments: '\n a & b\n' };
    const once = save(NOTE, answers);
    expect(save(once, answers)).toBe(once);
    expect(answersOf(once)).toEqual({ ...answers, sizes: ['s', 'l'] });
    expect(save(NOTE, answersOf(NOTE))).toBe(NOTE);
  });

  it('keeps hostile text inside the textarea', () => {
    const texts = [
      '</textarea><script>globalThis.pwned = 1</script>',
      '&lt;/textarea&gt; &amp;amp; <!-- &#60;',
      '\n\nleading and trailing\n\n',
      '</TEXTAREA\n>',
      '',
      '$& $1 🎨',
    ];
    for (const comments of texts) {
      const updated = save(NOTE, { comments });
      expect(answersOf(updated)).toEqual({ ...answersOf(NOTE), comments });
      expect(updated).not.toContain('<script');
      const [head] = NOTE.split('<textarea rows="4">');
      const tail = NOTE.split('</textarea>')[1];
      expect(updated.startsWith(`${head}<textarea rows="4">`)).toBe(true);
      expect(updated.endsWith(`</textarea>${tail}`)).toBe(true);
    }
  });

  it('keeps CRLF line endings and a byte order mark', () => {
    const windows = `\ufeff${NOTE.replace(/\n/g, '\r\n')}`;
    const answers = { colour: ['green'], comments: 'one\ntwo' };
    const updated = save(windows, answers);
    expect(updated).toBe(`\ufeff${save(NOTE, answers).replace(/\n/g, '\r\n')}`);
    expect(save(updated, { comments: 'one\r\ntwo' })).toBe(updated);
  });

  it('keeps its positions in a file longer than the parser buffer', () => {
    const padding = '<p>é 🎨 &amp; text</p>\r\n'.repeat(10_000);
    const answers = { colour: ['green'], comments: 'new' };
    const plain = NOTE.replace(/\n/g, '\r\n');
    expect(save(padding + plain, answers)).toBe(padding + save(plain, answers));
  });

  it('refuses what it does not know, and saves nothing', () => {
    expect(applyAnswers(NOTE, { colour: ['green'], nope: ['a'], sizes: ['xl'] })).toEqual({
      ok: false,
      errors: [
        'question "nope" is not in this note, or has an error',
        'question "sizes": unknown option "xl"',
      ],
    });
    expect(applyAnswers(NOTE, { colour: ['red', 'green'] }).ok).toBe(false);
    expect(applyAnswers(NOTE, { colour: 'red' }).ok).toBe(false);
    expect(applyAnswers(NOTE, { comments: ['red'] }).ok).toBe(false);
  });

  it('refuses to add an answer next to a stray "="', () => {
    const source =
      '<fieldset class="question" name="q"><input =x type=checkbox value=a><input type=checkbox value=b></fieldset>';
    expect(applyAnswers(source, { q: ['a'] })).toEqual({
      ok: false,
      errors: [expect.stringContaining('stray "="')],
    });
    expect(applyAnswers(source, { q: ['b'] }).ok).toBe(true);
  });

  it('refuses to clear an answer next to a stray "="', () => {
    // Without its `checked`, `title =x` would become a title.
    const source =
      '<fieldset class="question" name="q"><input type=checkbox value=a title checked="" =x></fieldset>';
    expect(applyAnswers(source, { q: [] })).toEqual({
      ok: false,
      errors: [expect.stringContaining('stray "="')],
    });
    expect(applyAnswers(source, { q: ['a'] })).toEqual({ ok: true, source });
  });

  it('refuses the character that stands for lost text, which would block later saves', () => {
    for (const comments of ['a\ufffdb', 'a\ud83c', '\udfa8b']) {
      expect(applyAnswers(NOTE, { comments })).toEqual({
        ok: false,
        errors: [expect.stringContaining('stands for lost text')],
      });
    }
    expect(applyAnswers(NOTE, { comments: '\ud83c\udfa8' }).ok).toBe(true);
  });

  it('names the NUL character that a note cannot keep', () => {
    expect(applyAnswers(NOTE, { comments: 'a\0b' })).toEqual({
      ok: false,
      errors: [expect.stringContaining('holds a NUL character')],
    });
  });
});

describe('hasReplacementCharacter', () => {
  it('finds text that was not UTF-8', () => {
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
    expect(hasReplacementCharacter(latin1.toString('utf8'))).toBe(true);
    expect(hasReplacementCharacter(NOTE)).toBe(false);
  });
});
