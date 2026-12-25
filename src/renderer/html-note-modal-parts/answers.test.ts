import { describe, expect, it } from 'vitest';
import type { NoteAnswer, NoteQuestion, NoteQuestionMode } from '@shared/html-note/questions';
import {
  dismissLostAnswers,
  editAnswer,
  finishPaste,
  finishSave,
  isAnythingUnsaved,
  noAnswers,
  reloadAnswers,
  reviewPaste,
  unsavedAnswers,
  type AnswerState,
} from './answers';

const question = (
  name: string,
  mode: NoteQuestionMode,
  answer: NoteAnswer,
  options: string[] = [],
): NoteQuestion => ({
  name,
  legend: name,
  mode,
  options: options.map((value) => ({ value, label: value })),
  answer,
});
const text = (name: string, answer = '') => question(name, 'text', answer);
const choice = (name: string, options: string[], answer: string[] = []) =>
  question(name, 'multiple', answer, options);
const file = (...questions: NoteQuestion[]) => ({ source: '', questions });

/** The state after the reader gave these answers to a note with these questions. */
function answered(questions: NoteQuestion[], answers: Record<string, NoteAnswer>): AnswerState {
  return Object.entries(answers).reduce(
    (state, [name, answer]) => editAnswer(state, name, answer),
    finishSave(noAnswers, file(...questions)),
  );
}
const lostParts = ({ lost }: AnswerState) => lost.map(({ name, missing }) => [name, missing]);

describe('unsaved answers', () => {
  it('leave out a draft that went back to the saved answer', () => {
    const questions = [choice('where', ['app'], ['app']), text('why', 'speed')];
    const state = answered(questions, { where: ['app'], why: 'speed' });
    expect(unsavedAnswers(state)).toEqual({});
    expect(isAnythingUnsaved(state)).toBe(false);
  });

  it('hold a changed choice, a cleared one and changed text', () => {
    const questions = [
      choice('where', ['app', 'view'], ['app']),
      choice('when', ['now'], ['now']),
      text('why', 'speed'),
    ];
    const answers = { where: ['app', 'view'], when: [], why: '' };
    const state = answered(questions, answers);
    expect(unsavedAnswers(state)).toEqual(answers);
    expect(isAnythingUnsaved(state)).toBe(true);
  });

  it('hold what was typed while the save was running', () => {
    const typed = answered([text('why')], { why: 'one two' });
    expect(unsavedAnswers(finishSave(typed, file(text('why', 'one'))))).toEqual({ why: 'one two' });
    expect(isAnythingUnsaved(finishSave(typed, file(text('why', 'one two'))))).toBe(false);
  });
});

describe('a reload', () => {
  const options = ['app', 'view'];

  it('keeps what the changed note still asks', () => {
    const answers = { parts: options, where: ['view'], why: 'speed' };
    const questions = [
      choice('parts', options),
      question('where', 'single', [], options),
      text('why'),
    ];
    const state = reloadAnswers(answered(questions, answers), file(...questions));
    expect(state.drafts).toEqual(answers);
    expect(state.lost).toEqual([]);
  });

  it('keeps a cleared choice', () => {
    const questions = [choice('parts', options, ['app'])];
    const state = reloadAnswers(answered(questions, { parts: [] }), file(...questions));
    expect(unsavedAnswers(state)).toEqual({ parts: [] });
  });

  it('lists answers without a question, an option or the same kind of question', () => {
    const before = [
      text('gone'),
      choice('parts', ['app', 'old']),
      choice('where', ['old']),
      choice('why', ['app']),
    ];
    const answers = { gone: 'typed', parts: ['app', 'old'], where: ['old'], why: ['app'] };
    const after = file(
      choice('parts', options),
      question('where', 'single', [], options),
      text('why'),
    );
    const state = reloadAnswers(answered(before, answers), after);
    expect(state.drafts).toEqual({ parts: ['app'] });
    expect(lostParts(state)).toEqual([
      ['gone', 'typed'],
      ['parts', ['old']],
      ['where', ['old']],
      ['why', ['app']],
    ]);
  });

  it('does not choose between several answers for a question that now takes one', () => {
    const state = reloadAnswers(
      answered([choice('where', options)], { where: options }),
      file(question('where', 'single', [], options)),
    );
    expect(state.drafts).toEqual({});
    expect(lostParts(state)).toEqual([['where', options]]);
  });

  it('puts a choice in the order of the changed options, so that a save settles it', () => {
    const before = answered([choice('parts', options)], { parts: options });
    const state = reloadAnswers(before, file(choice('parts', ['view', 'app'])));
    expect(state.drafts).toEqual({ parts: ['view', 'app'] });
    const saved = finishSave(state, file(choice('parts', ['view', 'app'], ['view', 'app'])));
    expect(isAnythingUnsaved(saved)).toBe(false);
  });

  it('keeps an answer to a question with a name that objects reserve', () => {
    const typed = editAnswer(finishSave(noAnswers, file(text('__proto__'))), '__proto__', 'typed');
    const kept = reloadAnswers(typed, file(text('__proto__')));
    expect(Object.entries(unsavedAnswers(kept))).toEqual([['__proto__', 'typed']]);
    const lost = reloadAnswers(typed, file());
    expect(lostParts(lost)).toEqual([['__proto__', 'typed']]);
    const back = reloadAnswers(lost, file(text('__proto__')));
    expect(Object.entries(back.drafts)).toEqual([['__proto__', 'typed']]);
  });

  it('drops an answer that was saved, so that the file wins', () => {
    const saved = finishSave(answered([text('why')], { why: 'mine' }), file(text('why', 'mine')));
    const state = reloadAnswers(saved, file(text('why', 'theirs')));
    expect(state.drafts).toEqual({});
    expect(isAnythingUnsaved(state)).toBe(false);
  });
});

describe('lost answers', () => {
  const first = answered([text('old'), text('why')], { old: 'Long typed answer', why: 'Because' });
  const withoutOld = reloadAnswers(first, file(text('why')));

  it('stay through more reloads, next to newly lost ones', () => {
    const again = reloadAnswers(withoutOld, file(text('why')));
    expect(lostParts(again)).toEqual([['old', 'Long typed answer']]);
    expect(lostParts(reloadAnswers(again, file()))).toEqual([
      ['why', 'Because'],
      ['old', 'Long typed answer'],
    ]);
  });

  it('count as unsaved until they are dismissed', () => {
    const state = finishSave(withoutOld, file(text('why', 'Because')));
    expect(unsavedAnswers(state)).toEqual({});
    expect(isAnythingUnsaved(state)).toBe(true);
    expect(isAnythingUnsaved(dismissLostAnswers(state))).toBe(false);
  });

  it('become a draft again when their question is back', () => {
    const back = reloadAnswers(withoutOld, file(text('old'), text('why')));
    expect(back.lost).toEqual([]);
    expect(unsavedAnswers(back)).toEqual({ old: 'Long typed answer', why: 'Because' });
  });

  it('stay listed when their question is back in another form', () => {
    const back = reloadAnswers(withoutOld, file(choice('old', ['a'])));
    expect(back.drafts).toEqual({});
    expect(lostParts(back)).toContainEqual(['old', 'Long typed answer']);
  });

  it('never replace a newer answer, saved or not', () => {
    const inOtherForm = reloadAnswers(withoutOld, file(choice('old', ['a'])));
    const newer = editAnswer(inOtherForm, 'old', ['a']);
    const asTextAgain = reloadAnswers(newer, file(text('old')));
    expect(asTextAgain.drafts).toEqual({});
    expect(lostParts(asTextAgain)).toContainEqual(['old', 'Long typed answer']);
    expect(lostParts(asTextAgain)).toContainEqual(['old', ['a']]);

    const retyped = editAnswer(asTextAgain, 'old', 'newer');
    const saved = finishSave(retyped, file(text('old', 'newer')));
    expect(reloadAnswers(retyped, file(text('old'))).drafts).toEqual({ old: 'newer' });
    expect(reloadAnswers(saved, file(text('old', 'newer'))).drafts).toEqual({});
    expect(lostParts(reloadAnswers(saved, file(text('old', 'newer'))))).toContainEqual([
      'old',
      'Long typed answer',
    ]);
  });

  it('give a choice back whole when its missing option returns', () => {
    const before = answered([choice('parts', ['app', 'old'])], { parts: ['app', 'old'] });
    const partial = reloadAnswers(before, file(choice('parts', ['app'])));
    expect(partial.drafts).toEqual({ parts: ['app'] });
    expect(lostParts(partial)).toEqual([['parts', ['old']]]);
    const whole = reloadAnswers(partial, file(choice('parts', ['app', 'old'])));
    expect(whole.drafts).toEqual({ parts: ['app', 'old'] });
    expect(whole.lost).toEqual([]);
  });
});

describe('pasted answers', () => {
  const questions = [
    question('where', 'single', ['app'], ['app', 'view']),
    choice('parts', ['a', 'b', 'c'], ['a']),
    text('why', 'speed'),
  ];
  const paste = (answers: Record<string, NoteAnswer>, state = answered(questions, {})) =>
    reviewPaste(
      state,
      { file: 'n.note.html', title: 'A  note', saved: file(...questions) },
      { file: 'n.note.html', title: 'A note', answers },
    );

  it('stand next to the saved answer and the unsaved one they replace', () => {
    const state = answered(questions, { where: ['view'], parts: ['c'], why: 'typed' });
    const review = paste({ where: ['view'], parts: ['c', 'b'], why: 'one\r\ntwo' }, state);
    expect(review).toEqual({
      ok: true,
      pasted: [
        { question: questions[0], answer: ['view'], unsaved: null },
        { question: questions[1], answer: ['b', 'c'], unsaved: ['c'] },
        { question: questions[2], answer: 'one\ntwo', unsaved: 'typed' },
      ],
    });
  });

  it.each<[string, Record<string, NoteAnswer>, string]>([
    ['an unknown question', { why: 'x', gone: 'x' }, 'no question "gone"'],
    ['a name that objects reserve', { constructor: 'x' }, 'no question "constructor"'],
    ['an unknown option', { parts: ['a', 'z'] }, '"parts" does not take "z"'],
    ['two answers for one', { where: ['app', 'view'] }, '"where" does not take "app, view"'],
    ['more answers than options', { where: ['1', '2', '3'] }, 'does not take "1, 2, 3"'],
    ['text for a choice', { where: 'app' }, 'does not take "app"'],
    ['a choice for text', { why: ['app'] }, 'does not take "app"'],
    ['nothing', {}, 'holds no answer'],
  ])('are refused with %s', (_, answers, problem) => {
    expect(paste(answers)).toEqual({ ok: false, problem: expect.stringContaining(problem) });
  });

  it('are refused when they belong to another file or title', () => {
    const note = { file: 'n.note.html', title: null, saved: file(...questions) };
    const state = answered(questions, {});
    const review = (name: string, title: string) =>
      reviewPaste(state, note, { file: name, title, answers: { why: 'x' } });
    expect(review('n.note.html', 'n.note.html').ok).toBe(true);
    expect(review('other.note.html', 'n.note.html')).toMatchObject({
      problem: expect.stringContaining('for the file "other.note.html"'),
    });
    expect(review('n.note.html', 'Other')).toMatchObject({
      problem: expect.stringContaining('titled "Other"'),
    });
  });

  it('are saved without the other unsaved answers', () => {
    const state = answered(questions, { parts: ['b'], why: 'typed' });
    const review = paste({ why: 'pasted' }, state);
    const read = file(...questions);
    const written = file(questions[0], questions[1], text('why', 'pasted'));
    const after = finishPaste(state, read, review.ok ? review.pasted : [], written);
    expect(after.drafts.why).toBe('pasted');
    expect(unsavedAnswers(after)).toEqual({ parts: ['b'] });
  });

  it('go into a file that changed, where the unsaved answers find their place again', () => {
    const state = answered([...questions, text('old')], { old: 'typed', parts: ['b'] });
    const changed = { source: 'changed', questions };
    const review = reviewPaste(
      state,
      { file: 'n', title: 'n', saved: changed },
      { file: 'n', title: 'n', answers: { parts: ['c'] } },
    );
    expect(review).toMatchObject({ pasted: [{ answer: ['c'], unsaved: ['b'] }] });
    const written = { source: 'written', questions: [choice('parts', ['a', 'b', 'c'], ['c'])] };
    const after = finishPaste(state, changed, review.ok ? review.pasted : [], written);
    expect(unsavedAnswers(after)).toEqual({});
    expect(lostParts(after)).toEqual([['old', 'typed']]);
  });

  it('work for a question with a name that objects reserve', () => {
    const asked = file(text('__proto__'));
    const state = finishSave(noAnswers, asked);
    const review = reviewPaste(
      state,
      { file: 'n', title: 'n', saved: asked },
      { file: 'n', title: 'n', answers: Object.fromEntries([['__proto__', 'x']]) },
    );
    expect(review).toMatchObject({ ok: true, pasted: [{ answer: 'x' }] });
    const after = finishPaste(state, asked, review.ok ? review.pasted : [], asked);
    expect(Object.entries(after.drafts)).toEqual([['__proto__', 'x']]);
  });
});
