import { describe, expect, it } from 'vitest';
import { parsePlanMdx } from '../../shared/plan-blocks/parse-mdx';
import type { QuestionFormData } from '../../shared/plan-blocks/schemas';
import {
  annotatedLines,
  answersEqual,
  applyAllAnswers,
  applyAnswers,
  buildFileTree,
  collectQuestionForms,
  computeSplitRows,
  computeUnifiedRows,
  findQuestionFormSpan,
  keyBlocks,
  kitNodesToHtml,
  parseLineRange,
  questionFormOrdinal,
  scopeCss,
  seedAnswers,
  serializeLiteral,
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

describe('question-form answers', () => {
  const doc = (form: string): string =>
    ['---', 'kind: plan', '---', '', '### Open Questions', '', form, ''].join('\n');

  const FORM =
    '<QuestionForm id="oq" questions={[' +
    '{ id: "q1", title: "Pick one", mode: "single", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }, ' +
    '{ id: "q2", title: "Pick many", mode: "multi", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] }, ' +
    '{ id: "q3", title: "Say", mode: "freeform" }' +
    ']} submitLabel="Go" />';

  const questions = () => {
    const block = parsePlanMdx(doc(FORM)).blocks.find((b) => b.type === 'question-form');
    return (block!.data as unknown as QuestionFormData).questions;
  };

  it('writes single/multi/freeform answers back and re-parses them', () => {
    const next = applyAnswers(doc(FORM), 'oq', questions(), 'Go', {
      q1: 'b',
      q2: ['x', 'y'],
      q3: 'hello',
    })!;
    // Everything before the block is byte-identical.
    expect(next.startsWith('---\nkind: plan\n---\n\n### Open Questions')).toBe(true);
    const parsed = parsePlanMdx(next);
    expect(parsed.issues.filter((i) => i.severity === 'error')).toEqual([]);
    const qs = (
      parsed.blocks.find((b) => b.type === 'question-form')!.data as unknown as QuestionFormData
    ).questions;
    expect(qs[0].answer).toBe('b');
    expect(qs[1].answer).toEqual(['x', 'y']);
    expect(qs[2].answer).toBe('hello');
  });

  it('is idempotent and clears an answer for an empty value', () => {
    const once = applyAnswers(doc(FORM), 'oq', questions(), 'Go', { q1: 'a' })!;
    expect(applyAnswers(once, 'oq', questions(), 'Go', { q1: 'a' })).toBe(once);
    const cleared = applyAnswers(once, 'oq', questions(), 'Go', { q1: '' })!;
    const qs = (
      parsePlanMdx(cleared).blocks.find((b) => b.type === 'question-form')!
        .data as unknown as QuestionFormData
    ).questions;
    expect(qs[0].answer).toBeUndefined();
  });

  it('returns null when there is no question-form to write', () => {
    expect(applyAnswers('# no form here\n', 'oq', questions(), 'Go', { q1: 'a' })).toBeNull();
  });

  it('falls back to the only form when the block id is not in the source', () => {
    const noId = doc(FORM.replace('id="oq" ', ''));
    const next = applyAnswers(noId, 'question-form-1', questions(), 'Go', { q1: 'a' });
    expect(next).not.toBeNull();
    expect(next).toContain('answer: "a"');
  });

  it('serializeLiteral emits parser-compatible identifier-keyed literals', () => {
    expect(serializeLiteral({ id: 'a', n: 2, ok: true })).toBe('{ id: "a", n: 2, ok: true }');
    expect(serializeLiteral(['x', 'y'])).toBe('["x", "y"]');
  });

  it('findQuestionFormSpan ignores a /> inside a string attribute value', () => {
    const tricky =
      '<QuestionForm id="oq" questions={[{ id: "q", title: "a /> b", mode: "freeform" }]} />';
    const span = findQuestionFormSpan(tricky, 'oq');
    expect(span).not.toBeNull();
    expect(tricky.slice(span!.start, span!.end)).toBe(tricky);
  });

  // Two id-less forms — the reported incident. Pre-fix, findQuestionFormSpan
  // bailed to null on 2+ spans, so neither could be saved.
  const twoForms = [
    '---',
    'kind: plan',
    '---',
    '',
    '### First',
    '<QuestionForm questions={[{ id: "a1", title: "One", mode: "freeform" }]} />',
    '',
    '### Second',
    '<QuestionForm questions={[{ id: "b1", title: "Two", mode: "freeform" }]} />',
    '',
  ].join('\n');

  const formsOf = (source: string) =>
    parsePlanMdx(source).blocks.filter((block) => block.type === 'question-form');

  it('saves the right form when several share no source id (via ordinal)', () => {
    const blocks = parsePlanMdx(twoForms).blocks;
    const forms = blocks.filter((block) => block.type === 'question-form');
    const second = forms[1];
    const ordinal = questionFormOrdinal(blocks, second.id);
    expect(ordinal).toBe(1);

    // Without the ordinal, the old id-only path can't locate either form.
    const questionsB = (second.data as unknown as QuestionFormData).questions;
    expect(applyAnswers(twoForms, second.id, questionsB, undefined, { b1: 'hi' })).toBeNull();

    const next = applyAnswers(twoForms, second.id, questionsB, undefined, { b1: 'hi' }, ordinal)!;
    expect(next).not.toBeNull();
    const saved = formsOf(next);
    expect((saved[1].data as unknown as QuestionFormData).questions[0].answer).toBe('hi');
    // The first form is untouched.
    expect((saved[0].data as unknown as QuestionFormData).questions[0].answer).toBeUndefined();
  });

  it('ignores a <QuestionForm> quoted in a fenced code block', () => {
    const fenced = [
      '---',
      'kind: plan',
      '---',
      '',
      'Example of the block:',
      '',
      '```mdx',
      '<QuestionForm questions={[{ id: "ex", title: "Example", mode: "freeform" }]} />',
      '```',
      '',
      '### Real',
      '<QuestionForm questions={[{ id: "r1", title: "Real", mode: "freeform" }]} />',
      '',
    ].join('\n');
    // Only the real form parses to a block; the fenced one is documentation.
    const forms = formsOf(fenced);
    expect(forms).toHaveLength(1);
    const ordinal = questionFormOrdinal(parsePlanMdx(fenced).blocks, forms[0].id);
    const questions = (forms[0].data as unknown as QuestionFormData).questions;
    const next = applyAnswers(fenced, forms[0].id, questions, undefined, { r1: 'yes' }, ordinal)!;
    expect(next).not.toBeNull();
    // The fenced example is preserved verbatim, and only the real form is answered.
    expect(next).toContain(
      '<QuestionForm questions={[{ id: "ex", title: "Example", mode: "freeform" }]} />',
    );
    expect(formsOf(next)[0].data).toMatchObject({ questions: [{ id: 'r1', answer: 'yes' }] });
  });

  it('questionFormOrdinal counts nested forms in document order', () => {
    const nested = [
      '---',
      'kind: plan',
      '---',
      '',
      '<Columns>',
      '<Column label="L">',
      '',
      '<QuestionForm questions={[{ id: "n1", title: "Nested", mode: "freeform" }]} />',
      '',
      '</Column>',
      '</Columns>',
      '',
      '<QuestionForm questions={[{ id: "t1", title: "Top", mode: "freeform" }]} />',
      '',
    ].join('\n');
    const blocks = parsePlanMdx(nested).blocks;
    const topForm = blocks.find((block) => block.type === 'question-form')!;
    // The nested form precedes the top-level one in source order, so the
    // top-level form is ordinal 1 — matching its <QuestionForm> span index.
    const ordinal = questionFormOrdinal(blocks, topForm.id);
    expect(ordinal).toBe(1);
    const questions = (topForm.data as unknown as QuestionFormData).questions;
    const next = applyAnswers(nested, topForm.id, questions, undefined, { t1: 'ok' }, ordinal)!;
    expect(next).not.toBeNull();
    // The top-level form got the answer; the nested example is untouched.
    expect(formsOf(next)[0].data).toMatchObject({ questions: [{ id: 't1', answer: 'ok' }] });
    expect(next).toContain(
      '<QuestionForm questions={[{ id: "n1", title: "Nested", mode: "freeform" }]} />',
    );
  });
});

describe('whole-document answer save', () => {
  // Three id-less forms — the reported loss: answering in more than one and
  // saving wrote only the form whose own Save button was pressed.
  const threeForms = [
    '---',
    'kind: plan',
    '---',
    '',
    '### First',
    '<QuestionForm questions={[{ id: "a1", title: "One", mode: "freeform" }]} />',
    '',
    '### Second',
    '<QuestionForm questions={[{ id: "b1", title: "Two", mode: "freeform" }]} />',
    '',
    '### Third',
    '<QuestionForm questions={[{ id: "c1", title: "Three", mode: "freeform" }]} />',
    '',
  ].join('\n');

  const formsOf = (source: string) =>
    parsePlanMdx(source).blocks.filter((block) => block.type === 'question-form');

  const pendingFor = (source: string, answers: Record<string, string>[]) =>
    collectQuestionForms(parsePlanMdx(source).blocks)
      .map(({ block, ordinal }) => ({
        blockId: block.id,
        questions: (block.data as unknown as QuestionFormData).questions,
        answers: answers[ordinal],
        ordinal,
      }))
      .filter((form) => form.answers !== undefined);

  it('writes every pending form in one pass', () => {
    const pending = pendingFor(threeForms, [{ a1: 'first' }, { b1: 'second' }, { c1: 'third' }]);
    const applied = applyAllAnswers(threeForms, pending);
    expect(applied.ok).toBe(true);
    const saved = formsOf((applied as { ok: true; source: string }).source);
    expect(
      saved.map((form) => (form.data as unknown as QuestionFormData).questions[0].answer),
    ).toEqual(['first', 'second', 'third']);
  });

  it('leaves the forms that have no pending answers untouched', () => {
    const pending = pendingFor(threeForms, [undefined!, { b1: 'only me' }, undefined!]);
    const applied = applyAllAnswers(threeForms, pending) as { ok: true; source: string };
    expect(applied.ok).toBe(true);
    const saved = formsOf(applied.source);
    expect((saved[0].data as unknown as QuestionFormData).questions[0].answer).toBeUndefined();
    expect((saved[1].data as unknown as QuestionFormData).questions[0].answer).toBe('only me');
    expect((saved[2].data as unknown as QuestionFormData).questions[0].answer).toBeUndefined();
    // Untouched forms keep their exact source text — a save rewrites only what changed.
    expect(applied.source).toContain(
      '<QuestionForm questions={[{ id: "a1", title: "One", mode: "freeform" }]} />',
    );
  });

  it('aborts on the form it cannot locate instead of writing a partial document', () => {
    const pending = [
      ...pendingFor(threeForms, [{ a1: 'first' }]),
      { blockId: 'ghost', questions: [], answers: {}, ordinal: 9 },
    ];
    expect(applyAllAnswers(threeForms, pending)).toEqual({ ok: false, blockId: 'ghost' });
  });

  it('collectQuestionForms numbers forms in source order, nested ones included', () => {
    const nested = [
      '---',
      'kind: plan',
      '---',
      '',
      '<Columns>',
      '<Column label="L">',
      '',
      '<QuestionForm questions={[{ id: "n1", title: "Nested", mode: "freeform" }]} />',
      '',
      '</Column>',
      '</Columns>',
      '',
      '<QuestionForm questions={[{ id: "t1", title: "Top", mode: "freeform" }]} />',
      '',
    ].join('\n');
    const forms = collectQuestionForms(parsePlanMdx(nested).blocks);
    expect(forms.map((form) => form.ordinal)).toEqual([0, 1]);
    expect(
      forms.map((form) => (form.block.data as unknown as QuestionFormData).questions[0].id),
    ).toEqual(['n1', 't1']);
  });

  it('seedAnswers/answersEqual make a saved form read as clean', () => {
    const saved = applyAnswers(
      threeForms,
      formsOf(threeForms)[0].id,
      (formsOf(threeForms)[0].data as unknown as QuestionFormData).questions,
      undefined,
      { a1: 'first' },
      0,
    )!;
    const questions = (formsOf(saved)[0].data as unknown as QuestionFormData).questions;
    expect(seedAnswers(questions)).toEqual({ a1: 'first' });
    // The draft the reader still holds matches what the note now says.
    expect(answersEqual({ a1: 'first' }, seedAnswers(questions))).toBe(true);
    expect(answersEqual({ a1: 'changed' }, seedAnswers(questions))).toBe(false);
  });

  it('answersEqual treats an absent answer and an empty one as the same', () => {
    expect(answersEqual({}, { q: '' })).toBe(true);
    expect(answersEqual({}, { q: [] })).toBe(true);
    expect(answersEqual({ q: '  ' }, {})).toBe(true);
    expect(answersEqual({ q: ['x'] }, {})).toBe(false);
    expect(answersEqual({ q: ['x', 'y'] }, { q: ['y', 'x'] })).toBe(false);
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

  it('never gives one key to two blocks', () => {
    const keys = keysOf([block('a'), block('a'), block('b'), block('b'), block('c'), block('c')]);
    expect(new Set(keys).size).toBe(6);
  });
});
