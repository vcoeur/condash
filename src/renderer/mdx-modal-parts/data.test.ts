import { describe, expect, it } from 'vitest';
import { parsePlanMdx } from '../../shared/plan-blocks/parse-mdx';
import type { PlanBlock, QuestionFormData } from '../../shared/plan-blocks/schemas';
import {
  annotatedLines,
  answersEqual,
  applyAllAnswers,
  mergeAnswers,
  unsavedAsText,
  buildFileTree,
  collectQuestionForms,
  finishSave,
  noAnswers,
  computeSplitRows,
  computeUnifiedRows,
  keyBlocks,
  kitNodesToHtml,
  parseLineRange,
  scopeCss,
  seedAnswers,
  tryParseJson,
} from './data';

describe('parseLineRange / annotatedLines', () => {
  it('parses single lines and ranges', () => {
    expect(parseLineRange('12')).toEqual({ start: 12, end: 12 });
    expect(parseLineRange('12-18')).toEqual({ start: 12, end: 18 });
    expect(parseLineRange('18 - 12')).toEqual({ start: 12, end: 18 });
    expect(parseLineRange('nope')).toBeNull();
  });

  it('collects covered lines per side (default after)', () => {
    const annotations = [
      { lines: '2-3', note: 'a' },
      { lines: '5', note: 'b', side: 'before' as const },
    ];
    expect([...annotatedLines(annotations, 'after')]).toEqual([2, 3]);
    expect([...annotatedLines(annotations, 'before')]).toEqual([5]);
  });
});

describe('diff rows', () => {
  const changes = [
    { value: 'a\n' },
    { value: 'b\n', removed: true },
    { value: 'B\nB2\n', added: true },
    { value: 'c\n' },
  ];

  it('pairs removed/added runs side by side in split view', () => {
    const rows = computeSplitRows(changes);
    expect(rows).toHaveLength(4);
    expect(rows[0].left?.text).toBe('a');
    expect(rows[0].right?.text).toBe('a');
    expect(rows[1]).toEqual({
      left: { num: 2, text: 'b', kind: 'removed' },
      right: { num: 2, text: 'B', kind: 'added' },
    });
    expect(rows[2].left).toBeUndefined();
    expect(rows[2].right?.text).toBe('B2');
    expect(rows[3].left?.num).toBe(3);
    expect(rows[3].right?.num).toBe(4);
  });

  it('flattens to unified rows with per-side numbering', () => {
    const rows = computeUnifiedRows(changes);
    expect(rows.map((r) => r.kind)).toEqual(['context', 'removed', 'added', 'added', 'context']);
    expect(rows[1].numBefore).toBe(2);
    expect(rows[1].numAfter).toBeUndefined();
    expect(rows[4]).toMatchObject({ numBefore: 3, numAfter: 4 });
  });
});

describe('buildFileTree', () => {
  it('folds slash paths into nested nodes and keeps entry metadata', () => {
    const tree = buildFileTree([
      { path: 'src/a.ts', change: 'modified' },
      { path: 'src/deep/b.ts', change: 'added' },
      { path: 'README.md' },
    ]);
    expect(tree.map((n) => n.name)).toEqual(['src', 'README.md']);
    expect(tree[0].children.map((n) => n.name)).toEqual(['a.ts', 'deep']);
    expect(tree[0].children[0].entry?.change).toBe('modified');
    expect(tree[0].children[1].children[0].path).toBe('src/deep/b.ts');
  });
});

describe('kitNodesToHtml', () => {
  it('maps known kit elements and escapes text', () => {
    const html = kitNodesToHtml([
      {
        el: 'Row',
        props: {},
        children: [
          { el: 'Title', props: { text: 'A <b>' }, children: [] },
          { el: 'Btn', props: { label: 'Save', primary: true }, children: [] },
          { el: 'Weird', props: { text: 'x' }, children: [] },
        ],
      },
    ]);
    expect(html).toContain('<h3>A &lt;b&gt;</h3>');
    expect(html).toContain('<button class="primary">Save</button>');
    expect(html).toContain('wf-box');
  });
});

describe('scopeCss', () => {
  it('prefixes selectors, recurses into @media, drops other at-rules', () => {
    const scoped = scopeCss(
      '.a, .b { color: var(--wf-ink); } @media (min-width: 10px) { .c { gap: 2px; } } @import url(x); @font-face { font-family: X; }',
      '#scope',
    );
    expect(scoped).toContain('#scope .a, #scope .b { color: var(--wf-ink); }');
    expect(scoped).toContain('@media (min-width: 10px) { #scope .c { gap: 2px; } }');
    expect(scoped).not.toContain('@import');
    expect(scoped).not.toContain('font-family');
  });
});

describe('tryParseJson', () => {
  it('returns value or error', () => {
    expect(tryParseJson('{"a":1}')).toEqual({ value: { a: 1 } });
    expect(tryParseJson('nope').error).toBeTruthy();
  });
});

const formsOf = (source: string) => collectQuestionForms(parsePlanMdx(source).blocks);
const questionsOf = (form: PlanBlock) => (form.data as unknown as QuestionFormData).questions;
const answersIn = (source: string) =>
  formsOf(source).map((form) => questionsOf(form).map(({ answer }) => answer));

/** Save the answers of the forms, given in the order of the document. */
function save(source: string, answers: (Record<string, string | string[]> | undefined)[]): string {
  const pending = formsOf(source).flatMap((form, index) =>
    answers[index] ? [{ form, answers: answers[index]! }] : [],
  );
  const opened = { source, doc: parsePlanMdx(source), parse: parsePlanMdx };
  const saved = applyAllAnswers(opened, pending);
  if (saved === null) throw new Error('refused');
  return saved;
}

const FORM_OF = (question: string, attributes = '') =>
  `<QuestionForm ${attributes}questions={[{ id: "${question}", title: "${question}?", mode: "freeform" }]} />`;

describe('question-form answers', () => {
  const doc = (form: string): string =>
    ['---', 'kind: plan', '---', '', '### Open Questions', '', form, ''].join('\n');

  const FORM =
    '<QuestionForm id="oq" questions={[' +
    '{ id: "q1", title: "Pick one", mode: "single", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }, ' +
    '{ id: "q2", title: "Pick many", mode: "multi", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] }, ' +
    '{ id: "q3", title: "Say", mode: "freeform" }' +
    ']} submitLabel="Go" />';

  it('writes single/multi/freeform answers back and re-parses them', () => {
    const next = save(doc(FORM), [{ q1: 'b', q2: ['x', 'y'], q3: 'hello' }]);
    // Everything before the block is byte-identical.
    expect(next.startsWith('---\nkind: plan\n---\n\n### Open Questions')).toBe(true);
    expect(parsePlanMdx(next).issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(answersIn(next)).toEqual([['b', ['x', 'y'], 'hello']]);
  });

  it('is idempotent and clears an answer for an empty value', () => {
    const once = save(doc(FORM), [{ q1: 'a' }]);
    expect(save(once, [{ q1: 'a' }])).toBe(once);
    expect(answersIn(save(once, [{ q1: '' }]))).toEqual([[undefined, undefined, undefined]]);
  });

  it('writes every pending form in one pass, and leaves the others as they were', () => {
    const three = doc([FORM_OF('a'), FORM_OF('b'), FORM_OF('c')].join('\n\n### Next\n\n'));
    expect(answersIn(save(three, [{ a: '1' }, { b: '2' }, { c: '3' }]))).toEqual([
      ['1'],
      ['2'],
      ['3'],
    ]);
    const one = save(three, [undefined, { b: 'only me' }]);
    expect(answersIn(one)).toEqual([[undefined], ['only me'], [undefined]]);
    expect(one).toContain(FORM_OF('a'));
    expect(one).toContain(FORM_OF('c'));
  });

  it('never writes over a form that has the id which another one would get', () => {
    const saved = save(doc(FORM_OF('first')), [{ first: 'one' }]);
    expect(saved).toContain('id="question-form-1"');
    const more = saved.replace('### Open Questions', FORM_OF('second'));
    expect(answersIn(save(more, [{ second: 'two' }, undefined]))).toEqual([['two'], ['one']]);
    const twice = doc(`${FORM_OF('a', 'id="x" ')}\n\n${FORM_OF('b', 'id="x" ')}`);
    expect(answersIn(save(twice, [undefined, { b: 'two' }]))).toEqual([[undefined], ['two']]);
  });

  it.each([
    ['quoted in a fence', `\`\`\`mdx\n${FORM_OF('other')}\n\`\`\``],
    ['quoted in a line', `\`${FORM_OF('other')}\``],
    ['that is not valid', '<QuestionForm questions="none" />'],
    [
      'inside tabs',
      '<TabsBlock tabs={[{ label: "T", blocks: [{ id: "question-form-1", type: "question-form", ' +
        'data: { questions: [{ id: "other", title: "O", mode: "freeform" }] } }] }]} />',
    ],
  ])('is not put off by a form %s', (_, other) => {
    const source = doc(`${other}\n\n${FORM_OF('real')}`);
    const next = save(source, [{ real: 'yes' }]);
    expect(answersIn(next)).toEqual([['yes']]);
    expect(next).toContain(other);
  });

  it.each([
    ['an end of tag in a text', FORM.replace('Pick one', 'a /> b')],
    [
      'a closing tag',
      '<QuestionForm questions={[{ id: "q1", title: "Q", mode: "freeform" }]}>\n</QuestionForm>',
    ],
    ['columns around it', `<Columns>\n<Column label="L">\n\n${FORM}\n\n</Column>\n</Columns>`],
  ])('finds a form with %s', (_, form) => {
    const next = save(`${doc(form)}\nafter\n`, [{ q1: 'a' }]);
    expect(answersIn(next)[0][0]).toBe('a');
    expect(next.endsWith('\nafter\n')).toBe(true);
  });

  it('finds its place after a byte order mark and in lines of Windows', () => {
    const source = `\uFEFF${doc(FORM_OF('a')).replace(/\n/g, '\r\n')}`;
    const next = save(source, [{ a: 'yes' }]);
    expect(answersIn(next)).toEqual([['yes']]);
    expect(next.startsWith('\uFEFF---\r\nkind: plan\r\n---\r\n')).toBe(true);
  });

  it('refuses all of it when the place of a form holds something else', () => {
    const source = doc(`${FORM_OF('a')}\n\n${FORM_OF('b')}`);
    const pending = formsOf(source).map((form) => ({ form, answers: { a: '1', b: '2' } }));
    for (const other of [
      source.replace('a?', 'z?'),
      source.replace('### Open Questions', '### Open Questions, moved'),
      '',
    ]) {
      const opened = { source: other, doc: parsePlanMdx(source), parse: parsePlanMdx };
      expect(applyAllAnswers(opened, pending)).toBeNull();
    }
  });

  it('seedAnswers/answersEqual make a saved form read as clean', () => {
    const questions = questionsOf(formsOf(save(doc(FORM_OF('a')), [{ a: 'first' }]))[0]);
    expect(seedAnswers(questions)).toEqual({ a: 'first' });
    // The draft the reader still holds matches what the note now says.
    expect(answersEqual({ a: 'first' }, seedAnswers(questions))).toBe(true);
    expect(answersEqual({ a: 'changed' }, seedAnswers(questions))).toBe(false);
  });

  it('answersEqual treats an absent answer and an empty one as the same', () => {
    expect(answersEqual({}, { q: '' })).toBe(true);
    expect(answersEqual({}, { q: [] })).toBe(true);
    expect(answersEqual({ q: '  ' }, {})).toBe(true);
    expect(answersEqual({ q: ['x'] }, {})).toBe(false);
    expect(answersEqual({ q: ['x', 'y'] }, { q: ['y', 'x'] })).toBe(false);
    expect(answersEqual({ constructor: 'x' } as never, {})).toBe(false);
  });
});

describe('mergeAnswers', () => {
  const textQuestion = (id: string, answer?: string): string =>
    `{ id: "${id}", title: "${id}?", mode: "freeform"${answer ? `, answer: "${answer}"` : ''} }`;
  const form = (questions: string[], attributes = ''): string =>
    `<QuestionForm ${attributes}questions={[${questions.join(', ')}]} />`;
  const file = (...blocks: string[]): string => `---\nkind: plan\n---\n\n${blocks.join('\n\n')}\n`;
  type Typed = (Record<string, string | string[]> | undefined)[];

  /** What is unsaved, and what Undo goes to, once `after` has taken the place of `before`. */
  function merge(before: string, typed: Typed, after: string) {
    const forms = formsOf(before);
    const byId = (answersOf: (place: number) => Record<string, string | string[]>) =>
      new Map(forms.flatMap(({ id }, place) => (typed[place] ? [[id, answersOf(place)]] : [])));
    const reader = {
      ...noAnswers,
      drafts: byId((place) => typed[place]!),
      before: byId((place) => seedAnswers(questionsOf(forms[place]))),
    };
    const freshForms = formsOf(after);
    const merged = mergeAnswers(forms, reader, freshForms);
    return (
      merged && {
        drafts: freshForms.map(({ id }) => merged.drafts.get(id)),
        before: freshForms.map(({ id }) => merged.before.get(id)),
      }
    );
  }

  it('puts an answer beside the one that somebody else gave to another question', () => {
    const before = file(form([textQuestion('a'), textQuestion('b')], 'id="f" '));
    const after = file('# New', form([textQuestion('a'), textQuestion('b', 'theirs')], 'id="f" '));
    expect(merge(before, [{ a: 'mine' }], after)).toEqual({
      drafts: [{ a: 'mine', b: 'theirs' }],
      before: [{ a: '', b: 'theirs' }],
    });
  });

  it('follows a form without an id by its questions', () => {
    const [one, two] = [form([textQuestion('a')]), form([textQuestion('b')])];
    const merged = merge(file(one, two), [undefined, { b: 'mine' }], file(two, '# New', one));
    expect(merged?.drafts).toEqual([{ b: 'mine' }, undefined]);
  });

  it('tells forms that ask the same by their rank, and only while none came or went', () => {
    const same = form([textQuestion('a')]);
    const merged = merge(file(same, same), [undefined, { a: 'mine' }], file('# New', same, same));
    expect(merged?.drafts).toEqual([undefined, { a: 'mine' }]);
    expect(merge(file(same, same), [undefined, { a: 'mine' }], file(same))).toBeNull();
  });

  it.each([
    ['another new answer', [textQuestion('a', 'theirs')]],
    ['no such question', [textQuestion('b')]],
    [
      'another kind of question',
      ['{ id: "a", title: "a?", mode: "single", options: [{ id: "x", label: "X" }] }'],
    ],
  ])('refuses when the form has %s', (_, questions) => {
    const before = file(form([textQuestion('a')], 'id="f" '));
    expect(merge(before, [{ a: 'mine' }], file(form(questions, 'id="f" ')))).toBeNull();
  });

  it('refuses a choice whose option is gone, and accepts the same answer', () => {
    const choice = (options: string[], answer = ''): string =>
      `{ id: "a", title: "a?", mode: "single"${answer}, options: [${options
        .map((id) => `{ id: "${id}", label: "${id}" }`)
        .join(', ')}] }`;
    const before = file(form([choice(['x', 'y'])], 'id="f" '));
    expect(merge(before, [{ a: 'y' }], file(form([choice(['x'])], 'id="f" ')))).toBeNull();
    const same = file(form([choice(['x', 'y'], ', answer: "y"')], 'id="f" '));
    expect(merge(before, [{ a: 'y' }], same)?.drafts).toEqual([{ a: 'y' }]);
  });

  it('lets the file win over an answer that was saved, and Undo go to it', () => {
    const saved = file(form([textQuestion('a', 'mine')], 'id="f" '));
    const theirs = file(form([textQuestion('a', 'theirs')], 'id="f" '));
    expect(merge(saved, [{ a: 'mine' }], theirs)).toEqual({
      drafts: [undefined],
      before: [{ a: 'theirs' }],
    });
  });

  describe('with a version that a program had read earlier', () => {
    const asked = (a?: string, b?: string) =>
      formsOf(file(form([textQuestion('a', a), textQuestion('b', b)], 'id="f" ')));
    /** The reader gave these answers to `a`, each of them saved; the file held `old` before. */
    const answered = (...answers: string[]) =>
      answers.reduce(
        ({ reader, forms }, answer) => {
          const typed = {
            ...reader,
            drafts: new Map([['f', { a: answer, b: '' }]]),
            before: new Map([['f', { a: 'old', b: '' }]]),
          };
          return { reader: finishSave(typed, forms, asked(answer)), forms: asked(answer) };
        },
        { reader: noAnswers, forms: asked('old') },
      );

    it('keeps the answers that it takes back, beside what it changes', () => {
      for (const earlier of ['old', 'mine']) {
        const { reader, forms } = answered('mine', 'mine too');
        const stale = asked(earlier, 'theirs');
        const merged = mergeAnswers(forms, reader, stale)!;
        expect(merged.drafts.get('f')).toEqual({ a: 'mine too', b: 'theirs' });
        expect(merged.before.get('f')).toEqual({ a: 'old', b: 'theirs' });
        // Once more, before the answer is back in the file.
        const again = mergeAnswers(stale, merged, asked(earlier))!;
        expect(again.drafts.get('f')).toEqual({ a: 'mine too' });
      }
    });

    it.each([
      ['took the form out', () => formsOf(file('# Plan'))],
      ['took the question out', () => formsOf(file(form([textQuestion('b')], 'id="f" ')))],
    ])('keeps them after a program %s', (_, without) => {
      const { reader, forms } = answered('mine');
      const merged = mergeAnswers(forms, reader, without())!;
      const back = mergeAnswers(without(), merged, asked('old'))!;
      expect(back.drafts.get('f')).toMatchObject({ a: 'mine' });
      const other = mergeAnswers(without(), merged, asked('theirs'))!;
      expect(other.drafts.size).toBe(0);
    });

    it('gives the answers of a form that is gone to no other form', () => {
      const { reader, forms } = answered('mine');
      const alike = formsOf(file(form([textQuestion('a'), textQuestion('b')])));
      const both = [...forms, ...alike];
      const merged = mergeAnswers(both, reader, alike)!;
      expect(mergeAnswers(alike, merged, alike)!.drafts.size).toBe(0);
    });

    it('keeps an answer that the reader cleared, and takes a new one of the program', () => {
      const cleared = answered('');
      const kept = mergeAnswers(cleared.forms, cleared.reader, asked('old'));
      expect(kept!.drafts.get('f')).toEqual({ a: '' });
      const { reader, forms } = answered('mine');
      expect(mergeAnswers(forms, reader, asked('theirs'))!.drafts.size).toBe(0);
    });
  });

  it('gives the unsaved answers as text, with the labels of the choices', () => {
    const [asked] = formsOf(
      file(
        form([
          textQuestion('a'),
          textQuestion('b', 'old'),
          '{ id: "c", title: "c?", mode: "multi", options: [{ id: "x", label: "The X" }] }',
          textQuestion('d', 'kept'),
        ]),
      ),
    );
    const answers = { a: 'mine', b: '', c: ['x'], d: 'kept' };
    expect(unsavedAsText([{ form: asked, answers }])).toBe(
      'a?\nmine\n\nb?\n(no answer)\n\nc?\nThe X',
    );
  });
});

describe('keyBlocks', () => {
  const block = (text: string, type = 'rich-text') => ({ id: 'by-position', type, data: { text } });
  const first = keyBlocks([], [block('a'), block('b'), block('c')]);
  const keysOf = (blocks: ReturnType<typeof block>[]) =>
    keyBlocks(first, blocks).map(({ key }) => key);

  it('keeps the blocks around one that is added or removed', () => {
    expect(first.map(({ key }) => key)).toEqual([0, 1, 2]);
    expect(keysOf([block('a'), block('new', 'callout'), block('b'), block('c')])).toEqual([
      0, 3, 1, 2,
    ]);
    expect(keysOf([block('a'), block('c')])).toEqual([0, 2]);
    expect(keysOf([])).toEqual([]);
  });

  it('takes a block of the same type at the same place for a changed one', () => {
    expect(keysOf([block('a'), block('changed'), block('c')])).toEqual([0, 1, 2]);
    expect(keysOf([block('a'), block('b', 'callout'), block('c')])).toEqual([0, 3, 2]);
  });

  it('keeps the longest part of a text that another block cuts', () => {
    const parts = [block('cut'), block('new', 'callout'), block('b, longer')];
    expect(keysOf([block('a'), ...parts, block('c')])).toEqual([0, 3, 4, 1, 2]);
  });

  it('keeps what stands between two changes', () => {
    expect(
      keysOf([
        block('new', 'callout'),
        block('a'),
        block('b'),
        block('c'),
        block('end', 'callout'),
      ]),
    ).toEqual([3, 0, 1, 2, 4]);
    expect(keysOf([block('new'), block('a'), block('b'), block('c, changed')])).toEqual([
      3, 0, 1, 2,
    ]);
  });

  it('keeps columns whose blocks only have other ids', () => {
    const columns = (id: string) => ({
      id,
      type: 'columns',
      data: { columns: [{ blocks: [{ ...block('in'), id }] }] },
    });
    const before = keyBlocks([], [columns('one'), block('a')]);
    const after = keyBlocks(before, [columns('two'), block('a')]);
    expect(after.map(({ key }) => key)).toEqual([0, 1]);
    const added = keyBlocks(before, [block('x', 'callout'), columns('two'), block('a')]);
    expect(added.map(({ key }) => key)).toEqual([2, 0, 1]);
  });

  it('never gives one key to two blocks', () => {
    const keys = keysOf([block('a'), block('a'), block('b'), block('b'), block('c'), block('c')]);
    expect(new Set(keys).size).toBe(6);
  });
});
