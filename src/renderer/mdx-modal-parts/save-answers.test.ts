import { describe, expect, it } from 'vitest';
import { parsePlanMdx } from '../../shared/plan-blocks/parse-mdx';
import type { PlanBlock, QuestionFormData } from '../../shared/plan-blocks/schemas';
import { applyAllAnswers, collectQuestionForms, seedAnswers, type Answers } from './data';

const read = (source: string) => ({ source, doc: parsePlanMdx(source), parse: parsePlanMdx });
const seedsOf = (form: PlanBlock): Answers =>
  seedAnswers((form.data as unknown as QuestionFormData).questions);

/** Save the answers of the first form, null when that is refused. */
function save(source: string, answers: Answers): string | null {
  const opened = read(source);
  const [form] = collectQuestionForms(opened.doc.blocks);
  return applyAllAnswers(opened, [{ form, answers: { ...seedsOf(form), ...answers } }]);
}

const QUESTION = '{ id: "q", title: "T", mode: "freeform" }';
const ANSWERED = '{ id: "q", title: "T", mode: "freeform", answer: "x" }';
const FORM = `<QuestionForm id="a" questions={[${QUESTION}]} />`;

describe('a save of the answers changes nothing else', () => {
  it.each([
    [
      'text and blocks inside the form',
      `<QuestionForm id="a" questions={[${QUESTION}]}>\n\nImportant prose.\n\n` +
        `<Callout tone="info">\n\nkeep\n\n</Callout>\n\n{/* a note */}\n\n${FORM}\n\n</QuestionForm>\n\nend`,
    ],
    [
      'other attributes and their order',
      `<QuestionForm title='Decisions' data-n={ 1 } questions={[${QUESTION}]} id={"a"} submitLabel="Go"\n/>`,
    ],
    ['a comment', `<QuestionForm id="a" questions={[/* to self, "é" */ ${QUESTION}, // end\n]} />`],
    [
      'a key that needs quotes',
      `<QuestionForm id="a" questions={[${QUESTION}, { "id": 'r', title: \`R\`, mode: "freeform", "data-x": "1", }]} />`,
    ],
    [
      'a question named like something every object has',
      `<QuestionForm id="a" questions={[${QUESTION}, { id: "constructor", title: "C", mode: "freeform" }]} />`,
    ],
  ])('keeps %s', (_, source) => {
    const saved = save(source, { q: 'x' });
    expect(saved).toBe(source.replace(QUESTION, ANSWERED));
    expect(save(saved!, { q: '' })).toBe(source);
  });

  it('adds only the id that is missing', () => {
    expect(save(FORM.replace(' id="a"', ''), { q: 'x' })).toBe(
      FORM.replace('id="a"', 'id="question-form-1"').replace(QUESTION, ANSWERED),
    );
  });

  it('replaces the answers of a file saved in the old layout', () => {
    const old = `<QuestionForm id={"a"} questions={[{ id: "q", title: "T", mode: "multi", options: [], answer: ["x", "y"] }]} submitLabel={"Go"} />`;
    expect(save(old, { q: ['z'] })).toBe(old.replace('["x", "y"]', '["z"]'));
    expect(save(old, { q: [] })).toBe(old.replace(', answer: ["x", "y"]', ''));
  });

  it('keeps the comments around an answer that goes', () => {
    const around = (answer: string) => `<QuestionForm id="a" questions={[{ ${answer} }]} />`;
    const rest = 'id: "q", title: "T", mode: "freeform"';
    expect(save(around(`${rest} /* a, b */, // why\n answer: "x"`), { q: '' })).toBe(
      around(`${rest} /* a, b */ // why\n `),
    );
    expect(save(around(`answer: "x" /* a, b */, ${rest}`), { q: '' })).toBe(
      around(` /* a, b */ ${rest}`),
    );
    expect(save(around(`answer: "x", ${rest}`), { q: '' })).toBe(around(rest));
  });

  it('leaves alone a question that the reader did not change', () => {
    const twice = `<QuestionForm id="a" questions={[${ANSWERED}, ${ANSWERED.replace('"x"', '"y"')}, ${QUESTION.replace('"q"', '"r"')}]} />`;
    expect(save(twice, { r: 'new' })).toBe(
      twice.replace(
        QUESTION.replace('"q"', '"r"'),
        ANSWERED.replace('"q"', '"r"').replace('"x"', '"new"'),
      ),
    );
  });

  it('is refused when the result would not say the same', () => {
    // The first answer would come back once the second is removed.
    const twice = FORM.replace(QUESTION, `{ answer: "one", ${ANSWERED.slice(2)}`);
    expect(save(twice, { q: '' })).toBeNull();
    const opened = read(FORM);
    const pending = [{ form: opened.doc.blocks[0], answers: { q: 'x' } }];
    expect(applyAllAnswers(opened, pending)).not.toBeNull();
    for (const source of [` ${FORM}`, `x${FORM}`, FORM.replace('"T"', '"U"'), '']) {
      expect(applyAllAnswers({ ...opened, source }, pending)).toBeNull();
    }
    const withoutPlace = [{ ...pending[0], form: { ...pending[0].form, place: undefined } }];
    expect(applyAllAnswers(opened, withoutPlace)).toBeNull();
  });
});

/** Numbers from 0 to 1, always the same for one seed. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** A part of a document: the same before and after the save, or not. */
type Part = string | { before: string; after: string };

describe('random documents', () => {
  const random = randomFrom(20261229);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const TEXTS = [
    'plain',
    'é à 🎉',
    'a } ] /> b',
    '</QuestionForm>',
    '{/* x */}',
    '\\n',
    ', answer: 1',
  ];
  const ANSWERS = [
    ...TEXTS,
    'q"u\'o`te ${x}',
    'one\r\ntwo\n',
    '\u2028\uFEFF\u0000',
    '$& $1',
    '---',
  ];
  const COMMENTS = ['', '', '/* a, b */', '/* é 🎉 " */', '// , "\n'];

  const literalOf = (text: string): string =>
    pick([
      JSON.stringify(text),
      `'${text.replace(/[\\']/g, '\\$&')}'`,
      `\`${text.replace(/[\\`$]/g, '\\$&')}\n  é\``,
    ]);

  /** @param draft The new answer, '' to clear it, undefined when the reader left it alone. */
  function question(id: string, draft: string | undefined, isAnswered: boolean): Part[] {
    const comment = pick(COMMENTS);
    const rest =
      `${pick(['id', '"id"'])}: "${id}",${pick([' ', '\n\t', '\n      '])}title: ${literalOf(pick(TEXTS))},` +
      `${pick(COMMENTS)} mode: ${pick(['"freeform"', '("freeform")'])}${pick(['', ', "data-é": null', ', required: true'])}`;
    const end = `${pick(['', ',', ' , '])}${pick(COMMENTS)} }`;
    if (!isAnswered) {
      const after = draft ? `, answer: ${JSON.stringify(draft)}` : '';
      return ['{ ', rest, { before: '', after }, end];
    }
    const old = literalOf('old');
    const [open, close] = pick([
      ['', ''],
      ['(', ')'],
    ]);
    const name = `${pick(['answer', '"answer"', "'answer'"])}: ${open}`;
    const value: Part = { before: old, after: draft ? JSON.stringify(draft) : old };
    const going = (text: string): Part => ({ before: text, after: draft === '' ? '' : text });
    const isGone = draft === '';
    const answer: Part[] = isGone ? [going(`${name}${old}${close}`)] : [name, value, close];
    if (random() < 0.5) {
      if (comment === '') return ['{ ', rest, going(' , '), ...answer, end];
      return ['{ ', rest, ' ', comment, going(','), ' ', comment, ...answer, end];
    }
    if (comment === '') return ['{ ', ...answer, going(',\n '), rest, end];
    return ['{ ', ...answer, ' ', comment, going(','), ' ', rest, end];
  }

  const FAKE = '<QuestionForm id="fake" questions={[{ id: "q", title: "T", mode: "freeform" }]} />';
  const OTHERS = [
    'prose é 🎉',
    '# Title',
    `\`\`\`mdx\n${FAKE}\n\`\`\``,
    `{/* ${FAKE} */}`,
    // The title ends the list, or an indented form after it would be a part of it.
    `- item\n\n  ${FAKE}\n\n# Next`,
    `> ${FAKE}`,
    `<Callout tone="info">\n\n${FAKE}\n\n</Callout>`,
    '<QuestionForm id="form-1" questions={[{ id: 3 }]} />',
    '<TabsBlock tabs={[{ label: "L", blocks: [{ id: "form-1", type: "question-form", data: { questions: [{ id: "q", title: "T", mode: "freeform" }] } }] }]} />',
  ];

  it('keep every character outside the answers', () => {
    let saves = 0;
    for (let round = 0; round < 300; round += 1) {
      const parts: Part[] = [
        pick(['', '\uFEFF']),
        pick(['', `---\ntitle: é ${'🎉'}\n---\n`, '---\ntitle: T\n---\n\uFEFF']),
      ];
      const drafts: (Answers | undefined)[] = [];
      const addForm = (indent: string): void => {
        const answers: Answers = {};
        const questions = ['q', 'constructor', 'é'].slice(0, 1 + Math.floor(random() * 3));
        const list = questions.flatMap((id): Part[] => {
          const isAnswered = random() < 0.5;
          const draft = random() < 0.5 ? pick(isAnswered ? ['', ...ANSWERS] : ANSWERS) : undefined;
          if (draft !== undefined) answers[id] = draft;
          return [pick(COMMENTS), ...question(id, draft, isAnswered), ', '];
        });
        const isChanged = Object.keys(answers).length > 0;
        const number = drafts.push(isChanged ? answers : undefined);
        const id = pick([
          '',
          '',
          ` id="form-${number}"`,
          ` id={ "form-${number}" }`,
          ' id="twice"',
        ]);
        parts.push(
          `${indent}<QuestionForm`,
          { before: '', after: id === '' && isChanged ? `<id ${number}>` : '' },
          `${id}${pick(['', ' title="more"', '\n  data-x={ {"a-b": 1} }'])} questions={[`,
          ...list,
          `]}${pick(['', ' submitLabel="Go"'])}`,
          pick([
            ' />',
            '\n/>',
            '>\n\nthe text of the author, é\n\n</QuestionForm>',
            `>\n\n${FAKE}\n\n{/* x */}\n\n</QuestionForm>`,
          ]),
        );
      };
      for (let block = 0; block < 4; block += 1) {
        const kind = random();
        if (kind < 0.4) addForm(pick(['', '  ', '\t']));
        else if (kind < 0.6) {
          parts.push('<Columns>\n  <Column label="c">\n\n');
          addForm('    ');
          parts.push('\n\n  </Column>\n</Columns>');
        } else parts.push(pick(OTHERS));
        parts.push('\n\n');
      }
      const lineEnd = pick(['\n', '\r\n']);
      const textOf = (side: 'before' | 'after'): string =>
        parts
          .map((part) =>
            typeof part === 'string'
              ? part.replace(/\n/g, lineEnd)
              : part[side].replace(/\n/g, lineEnd),
          )
          .join('');

      const source = textOf('before');
      const opened = read(source);
      const forms = collectQuestionForms(opened.doc.blocks);
      expect(forms.length, source).toBe(drafts.length);
      const pending = forms.flatMap((form, index) =>
        drafts[index] ? [{ form, answers: { ...seedsOf(form), ...drafts[index] } }] : [],
      );
      const expected = textOf('after').replace(
        /<id (\d+)>/g,
        (_, number: string) => ` id="${forms[Number(number) - 1].id}"`,
      );
      const saved = applyAllAnswers(opened, pending);
      expect(saved, source).toBe(expected);
      if (pending.length > 0) saves += 1;
    }
    expect(saves).toBeGreaterThan(200);
  });
});
