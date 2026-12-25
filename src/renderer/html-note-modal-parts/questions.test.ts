import { describe, expect, it } from 'vitest';
import type { NoteQuestion } from '@shared/html-note/questions';
import { carryOver, unsavedAnswers } from './questions';

const question = (name: string, answer: string[] | string): NoteQuestion => ({
  name,
  legend: name,
  mode: typeof answer === 'string' ? 'text' : 'multiple',
  options: [],
  answer,
});

describe('unsavedAnswers', () => {
  it('leaves out a draft that went back to the saved answer', () => {
    const questions = [question('where', ['app']), question('why', 'speed')];
    expect(unsavedAnswers({ where: ['app'], why: 'speed' }, questions)).toEqual({});
  });

  it('keeps a changed choice, a cleared one and changed text', () => {
    const questions = [
      question('where', ['app']),
      question('when', ['now']),
      question('why', 'speed'),
    ];
    const drafts = { where: ['app', 'view'], when: [], why: '' };
    expect(unsavedAnswers(drafts, questions)).toEqual(drafts);
  });
});

describe('carryOver', () => {
  const options = ['app', 'view'].map((value) => ({ value, label: value }));
  const questions: NoteQuestion[] = [
    { ...question('parts', []), options },
    { ...question('where', []), mode: 'single', options },
    question('why', ''),
  ];

  it('keeps what the changed note still asks', () => {
    const drafts = { parts: ['app', 'view'], where: ['view'], why: 'speed' };
    expect(carryOver(drafts, questions)).toEqual({ kept: drafts, lost: {} });
    expect(carryOver({ parts: [] }, questions)).toEqual({ kept: { parts: [] }, lost: {} });
  });

  it('gives back answers without a question, an option or the same kind of question', () => {
    const drafts = { gone: 'typed', parts: ['app', 'old'], where: ['old'], why: ['app'] };
    expect(carryOver(drafts, questions)).toEqual({
      kept: { parts: ['app'] },
      lost: { gone: 'typed', parts: ['old'], where: ['old'], why: ['app'] },
    });
  });

  it('does not choose between several answers for a question that now takes one', () => {
    const lost = { where: ['app', 'view'] };
    expect(carryOver(lost, questions)).toEqual({ kept: {}, lost });
  });
});
