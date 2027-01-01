import { describe, expect, it } from 'vitest';
import type { NoteAnswer, NoteQuestion, NoteQuestionMode } from '@shared/html-note/questions';
import {
  dropAnswers,
  editAnswer,
  finishPaste,
  finishSave,
  givenAnswers,
  isAnythingToUndo,
  isAnythingUnsaved,
  mergeAnswers,
  noAnswers,
  reviewPaste,
  undoAnswers,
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
/** The state after somebody else changed the file, which leaves a place for every answer. */
function merged(state: AnswerState, saved: ReturnType<typeof file>): AnswerState {
  const result = mergeAnswers(state, saved);
  if (!result) throw new Error('an answer has no place');
  return result;
}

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

describe('a file that somebody else changed', () => {
  const options = ['app', 'view'];

  it('takes the unsaved answers to what it still asks', () => {
    const answers = { parts: options, where: ['view'], why: 'speed' };
    const questions = [
      choice('parts', options),
      question('where', 'single', [], options),
      text('why'),
    ];
    const after = file(text('new', 'theirs'), ...questions);
    const state = merged(answered(questions, answers), after);
    expect(state.drafts).toEqual(answers);
    expect(state.saved).toBe(after);
  });

  it('takes an answer beside the one that somebody else gave to another question', () => {
    const typed = answered([text('why'), text('who')], { why: 'mine' });
    const state = merged(typed, file(text('why'), text('who', 'theirs')));
    expect(unsavedAnswers(state)).toEqual({ why: 'mine' });
    expect(givenAnswers(state)).toEqual({ why: 'mine', who: 'theirs' });
  });

  it('takes a cleared choice', () => {
    const questions = [choice('parts', options, ['app'])];
    const state = merged(answered(questions, { parts: [] }), file(...questions));
    expect(unsavedAnswers(state)).toEqual({ parts: [] });
  });

  it.each<[string, NoteQuestion, NoteAnswer, NoteQuestion[]]>([
    ['whose question is gone', text('q'), 'typed', []],
    [
      'one option of which is gone',
      choice('q', ['app', 'old']),
      ['app', 'old'],
      [choice('q', options)],
    ],
    ['to another kind of question', choice('q', ['app']), ['app'], [text('q')]],
    [
      'of several choices to a question that now takes one',
      choice('q', options),
      options,
      [question('q', 'single', [], options)],
    ],
    ['to a question that holds another new answer', text('q'), 'mine', [text('q', 'theirs')]],
    ['to a question whose answer was cleared', text('q', 'old'), 'mine', [text('q')]],
  ])('has no place for an unsaved answer %s', (_, before, answer, after) => {
    const state = answered([before, text('other')], { q: answer, other: 'typed' });
    expect(mergeAnswers(state, file(...after, text('other')))).toBeNull();
  });

  it('has a place for an answer that somebody else gave too', () => {
    const typed = answered([text('why')], { why: 'same' });
    expect(isAnythingUnsaved(merged(typed, file(text('why', 'same'))))).toBe(false);
  });

  it('puts a choice in the order of the changed options, so that a save settles it', () => {
    const before = answered([choice('parts', options)], { parts: options });
    const state = merged(before, file(choice('parts', ['view', 'app'])));
    expect(state.drafts).toEqual({ parts: ['view', 'app'] });
    const saved = finishSave(state, file(choice('parts', ['view', 'app'], ['view', 'app'])));
    expect(isAnythingUnsaved(saved)).toBe(false);
  });

  it('takes an answer to a question with a name that objects reserve', () => {
    const typed = editAnswer(finishSave(noAnswers, file(text('__proto__'))), '__proto__', 'typed');
    const kept = merged(typed, file(text('__proto__')));
    expect(Object.entries(unsavedAnswers(kept))).toEqual([['__proto__', 'typed']]);
    expect(mergeAnswers(typed, file())).toBeNull();
  });

  describe('from a version that a program had read earlier', () => {
    const save = (state: AnswerState, name: string, answer: string) =>
      finishSave(editAnswer(state, name, answer), file(text('why', answer), text('who')));
    const opened = finishSave(noAnswers, file(text('why', 'old'), text('who')));

    it('keeps the answers that it takes back, beside what it changes', () => {
      const twice = save(save(opened, 'why', 'mine'), 'why', 'mine too');
      for (const earlier of ['old', 'mine']) {
        const stale = file(text('why', earlier), text('who', 'theirs'));
        const state = merged(twice, stale);
        expect(unsavedAnswers(state)).toEqual({ why: 'mine too' });
        expect(givenAnswers(state)).toEqual({ why: 'mine too', who: 'theirs' });
        expect(undoAnswers(state).drafts.why).toBe('old');
        // Again, before the answer is back in the file.
        expect(unsavedAnswers(merged(state, stale))).toEqual({ why: 'mine too' });
      }
    });

    it('keeps one typed since, and one that the reader cleared', () => {
      const typing = editAnswer(save(opened, 'why', 'mine'), 'why', 'more');
      expect(unsavedAnswers(merged(typing, file(text('why', 'old'))))).toEqual({ why: 'more' });
      const cleared = save(opened, 'why', '');
      expect(unsavedAnswers(merged(cleared, file(text('why', 'old'))))).toEqual({ why: '' });
    });

    it('lets a new answer win, and what it replaced come back from the program', () => {
      const state = merged(save(opened, 'why', 'mine'), file(text('why', 'theirs')));
      expect(isAnythingUnsaved(merged(state, file(text('why', 'old'))))).toBe(false);
    });

    it('takes the file as it is when the question cannot hold the answer any more', () => {
      const asked = finishSave(noAnswers, file(choice('parts', options)));
      const saved = finishSave(asked, file(choice('parts', options, ['view'])));
      expect(merged(saved, file(choice('parts', ['app']))).drafts).toEqual({});
    });

    it('takes the file as it is once the reader has given the answers up', () => {
      const state = dropAnswers(save(opened, 'why', 'mine'));
      expect(isAnythingUnsaved(merged(state, file(text('why', 'old'))))).toBe(false);
    });
  });

  it('wins over an answer that was saved', () => {
    const saved = finishSave(answered([text('why')], { why: 'mine' }), file(text('why', 'mine')));
    const state = merged(saved, file(text('why', 'theirs')));
    expect(state.drafts).toEqual({});
    expect(isAnythingUnsaved(state)).toBe(false);
  });
});

describe('undo', () => {
  const questions = [choice('where', ['app', 'view'], ['app']), text('why', 'speed'), text('who')];
  const file1 = file(...questions);

  it('is offered only after a change, and not once the reader has put it back', () => {
    const state = answered(questions, {});
    expect(isAnythingToUndo(state)).toBe(false);
    const changed = editAnswer(state, 'why', 'size');
    expect(isAnythingToUndo(changed)).toBe(true);
    expect(isAnythingToUndo(editAnswer(changed, 'why', 'speed'))).toBe(false);
  });

  it('puts every answer back, and leaves nothing unsaved', () => {
    const state = answered(questions, { where: ['view'], why: '', who: 'me' });
    const undone = undoAnswers(state);
    expect(undone.drafts).toEqual({ where: ['app'], why: 'speed', who: '' });
    expect(isAnythingUnsaved(undone)).toBe(false);
    expect(isAnythingToUndo(undone)).toBe(false);
  });

  it('goes back before a save, which leaves the earlier answer to save', () => {
    const saved = finishSave(
      answered(questions, { why: 'size' }),
      file(questions[0], text('why', 'size'), questions[2]),
    );
    expect(isAnythingUnsaved(saved)).toBe(false);
    expect(isAnythingToUndo(saved)).toBe(true);
    const undone = undoAnswers(saved);
    expect(unsavedAnswers(undone)).toEqual({ why: 'speed' });
    expect(isAnythingToUndo(undone)).toBe(false);
  });

  it('keeps what somebody else has changed on disk since', () => {
    const mine = answered(questions, { why: 'size', who: 'me' });
    const written = file(questions[0], text('why', 'size'), text('who', 'me'));
    const theirs = file(
      choice('where', ['app', 'view'], []),
      text('why', 'theirs'),
      text('who', 'me'),
    );
    const state = merged(finishSave(mine, written), theirs);
    expect(undoAnswers(state).drafts).toEqual({ who: '' });
  });

  /** The file, with this answer to `why` and the reader's to `who`. */
  const holding = (why: string, who = '') => file(questions[0], text('why', why), text('who', who));
  const whyAfterUndo = (state: AnswerState) => givenAnswers(undoAnswers(state)).why;

  it('goes to what somebody else wrote, also once a later answer is saved', () => {
    const theirs = merged(answered(questions, {}), holding('theirs'));
    expect(isAnythingToUndo(theirs)).toBe(false);
    const typed = editAnswer(theirs, 'why', 'mine');
    expect(undoAnswers(typed).drafts).toEqual({ why: 'theirs' });
    expect(isAnythingUnsaved(undoAnswers(typed))).toBe(false);
    const saved = finishSave(typed, holding('mine'));
    expect(isAnythingToUndo(saved)).toBe(true);
    expect(unsavedAnswers(undoAnswers(saved))).toEqual({ why: 'theirs' });
    expect(whyAfterUndo(editAnswer(saved, 'why', 'more'))).toBe('theirs');
  });

  it('goes to the last answer of somebody else, whatever was saved in between', () => {
    let state = merged(answered(questions, {}), holding('theirs'));
    state = finishSave(editAnswer(state, 'why', 'mine'), holding('mine'));
    state = merged(state, holding('mine', 'them'));
    expect(whyAfterUndo(state)).toBe('theirs');
    state = merged(state, holding('theirs again', 'them'));
    state = finishSave(editAnswer(state, 'why', 'more'), holding('more', 'them'));
    state = finishSave(editAnswer(state, 'why', 'and more'), holding('and more', 'them'));
    expect(whyAfterUndo(state)).toBe('theirs again');
  });

  it.each([
    ['the answer saved here', 'mine', 'speed'],
    ['another answer', 'theirs', 'theirs'],
  ])('after a question left the note and came back with %s', (_, inFile, undoTo) => {
    const mine = finishSave(answered(questions, { why: 'mine' }), holding('mine'));
    const gone = merged(mine, file(questions[0], questions[2]));
    expect(isAnythingToUndo(gone)).toBe(false);
    const back = merged(gone, holding(inFile));
    expect(whyAfterUndo(back)).toBe(undoTo);
    const saved = finishSave(editAnswer(back, 'why', 'more'), holding('more'));
    expect(whyAfterUndo(saved)).toBe(undoTo);
  });

  it('goes back to the opening when only the order of the choices changed', () => {
    const typed = answered([choice('where', ['app', 'view'])], { where: ['app', 'view'] });
    const saved = finishSave(typed, file(choice('where', ['app', 'view'], ['app', 'view'])));
    const state = merged(saved, file(choice('where', ['view', 'app'], ['view', 'app'])));
    expect(isAnythingUnsaved(state)).toBe(false);
    expect(unsavedAnswers(undoAnswers(state))).toEqual({ where: [] });
  });

  it('goes back to the opening after a reload that brought another change', () => {
    const saved = file(questions[0], text('why', 'size'), questions[2]);
    const mine = finishSave(answered(questions, { why: 'size' }), saved);
    const theirs = file(questions[0], text('why', 'size'), text('who', 'them'));
    const undone = undoAnswers(merged(editAnswer(mine, 'why', 'more'), theirs));
    expect(unsavedAnswers(undone)).toEqual({ why: 'speed' });
  });

  it('puts pasted answers back too', () => {
    const state = answered(questions, {});
    const review = reviewPaste(
      { file: 'n', title: 'n', saved: file1 },
      { file: 'n', title: 'n', answers: { why: 'pasted' } },
    );
    const written = file(questions[0], text('why', 'pasted'), questions[2]);
    const pasted = finishPaste(state, file1, review.ok ? review.pasted : [], written);
    expect(unsavedAnswers(undoAnswers(pasted))).toEqual({ why: 'speed' });
  });

  it('works for a question with a name that objects reserve', () => {
    const state = editAnswer(finishSave(noAnswers, file(text('__proto__'))), '__proto__', 'typed');
    expect(isAnythingToUndo(state)).toBe(true);
    expect(isAnythingUnsaved(undoAnswers(state))).toBe(false);
  });
});

describe('the answers to copy', () => {
  it('are those given, saved or not, without the empty ones', () => {
    const questions = [
      choice('where', ['app'], ['app']),
      text('why', 'speed'),
      text('who'),
      text('blank'),
      choice('when', ['now'], ['now']),
    ];
    const state = answered(questions, { why: 'size', blank: '  ', when: [] });
    expect(givenAnswers(state)).toEqual({ where: ['app'], why: 'size' });
    expect(givenAnswers(noAnswers)).toEqual({});
  });
});

describe('pasted answers', () => {
  const questions = [
    question('where', 'single', ['app'], ['app', 'view']),
    choice('parts', ['a', 'b', 'c'], ['a']),
    text('why', 'speed'),
  ];
  const paste = (answers: Record<string, NoteAnswer>) =>
    reviewPaste(
      { file: 'n.note.html', title: 'A  note', saved: file(...questions) },
      { file: 'n.note.html', title: 'A note', answers },
    );

  it('stand next to the saved answer they replace', () => {
    const review = paste({ where: ['view'], parts: ['c', 'b'], why: 'one\r\ntwo' });
    expect(review).toEqual({
      ok: true,
      pasted: [
        { question: questions[0], answer: ['view'] },
        { question: questions[1], answer: ['b', 'c'] },
        { question: questions[2], answer: 'one\ntwo' },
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
    const review = (name: string, title: string) =>
      reviewPaste(note, { file: name, title, answers: { why: 'x' } });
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
    const review = paste({ why: 'pasted' });
    const read = file(...questions);
    const written = file(questions[0], questions[1], text('why', 'pasted'));
    const after = finishPaste(state, read, review.ok ? review.pasted : [], written);
    expect(after.drafts.why).toBe('pasted');
    expect(unsavedAnswers(after)).toEqual({ parts: ['b'] });
  });

  it('go into a file that changed', () => {
    const state = answered(questions, {});
    const changed = {
      source: 'changed',
      questions: [...questions.slice(0, 2), text('why', 'theirs')],
    };
    const review = reviewPaste(
      { file: 'n', title: 'n', saved: changed },
      { file: 'n', title: 'n', answers: { parts: ['c'] } },
    );
    const written = {
      source: 'written',
      questions: [questions[0], choice('parts', ['a', 'b', 'c'], ['c']), text('why', 'theirs')],
    };
    const after = finishPaste(state, changed, review.ok ? review.pasted : [], written);
    expect(unsavedAnswers(after)).toEqual({});
    expect(givenAnswers(after)).toEqual({ where: ['app'], parts: ['c'], why: 'theirs' });
  });

  it('work for a question with a name that objects reserve', () => {
    const asked = file(text('__proto__'));
    const state = finishSave(noAnswers, asked);
    const review = reviewPaste(
      { file: 'n', title: 'n', saved: asked },
      { file: 'n', title: 'n', answers: Object.fromEntries([['__proto__', 'x']]) },
    );
    expect(review).toMatchObject({ ok: true, pasted: [{ answer: 'x' }] });
    const after = finishPaste(state, asked, review.ok ? review.pasted : [], asked);
    expect(Object.entries(after.drafts)).toEqual([['__proto__', 'x']]);
  });
});
