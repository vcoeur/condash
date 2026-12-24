import { describe, expect, it, vi } from 'vitest';
import {
  closeField,
  createStepEditing,
  endSave,
  followSteps,
  matchSteps,
  NO_STEPS,
  openField,
  problemOf,
  startSave,
  type StepsState,
  type StepWrite,
  typeInField,
} from './step-editing';

/** Steps on consecutive lines, from line 10. */
const listed = (...texts: string[]) =>
  texts.map((text, index) => ({ lineIndex: 10 + index, text }));
const follow = (state: StepsState, ...texts: string[]) => followSteps(state, listed(...texts));
/** The rows get the ids 1, 2, 3… in order. */
const start = (...texts: string[]) => follow(NO_STEPS, ...texts);
const typeOver = (state: StepsState, id: number, text: string) =>
  typeInField(openField(state, id), id, text);
const texts = (state: StepsState) => state.rows.map((row) => row.text);
const lineOf = (state: StepsState, id: number) => state.rows.find((row) => row.id === id)?.line;

describe('matchSteps', () => {
  const cases: [string, string, string, (number | null)[]][] = [
    ['a line added above', 'AB', 'NAB', [1, 2]],
    ['a removed step', 'ABC', 'AC', [0, null, 1]],
    ['the last step removed', 'ABC', 'AB', [0, 1, null]],
    ['a rewritten step', 'ABC', 'AXC', [0, 1, 2]],
    ['a rewritten step below a new one', 'ABC', 'NAXC', [1, 2, 3]],
    ['a moved step', 'ABC', 'BCA', [2, 0, 1]],
    ['a rewritten step next to a new one', 'ABC', 'ANXC', [0, null, 3]],
    ['the same text twice, a line added above', 'XXB', 'NXXB', [1, 2, 3]],
    ['the same text twice, a line added between', 'XXB', 'XNXB', [0, 2, 3]],
    ['the same text twice, one removed elsewhere', 'AXBX', 'AXB', [0, 1, 2, null]],
    ['the same text twice in a row, one removed', 'XXB', 'XB', [null, null, 1]],
    ['the same text added next to it', 'XB', 'XXB', [null, 2]],
    ['the same text twice, one removed and another step added', 'XX', 'XY', [null, null]],
    ['a step rewritten as the one next to it', 'XB', 'XX', [null, 1]],
  ];
  it.each(cases)('%s', (_name, before, after, places) => {
    expect(matchSteps([...before], [...after])).toEqual(places);
  });
});

describe('fields when the steps change on disk', () => {
  it('keeps a field on its step when a line is added above', () => {
    const state = follow(typeOver(start('A', 'B'), 2, 'B typed'), 'New', 'A', 'B');
    expect(lineOf(state, 2)).toBe(12);
    expect(problemOf(state, 2)).toBeUndefined();
    expect(startSave(state, 2).toWrite).toEqual({ line: 12, text: 'B typed', original: 'B' });
  });

  it('keeps a field on its step among steps with the same text', () => {
    const state = follow(typeOver(start('X', 'X', 'B'), 2, 'typed'), 'New', 'X', 'X', 'B');
    expect(startSave(state, 2).toWrite).toEqual({ line: 12, text: 'typed', original: 'X' });
  });

  it('never guesses between steps with the same text', () => {
    const state = follow(typeOver(start('X', 'X', 'B'), 1, 'typed'), 'X', 'B');
    expect(problemOf(state, 1)).toBe('gone');
    expect(state.rows.find((row) => row.line === 10)?.id).not.toBe(1);
  });

  it('does not write over the twin that is left when another step takes the free place', () => {
    const state = follow(typeOver(start('X', 'X'), 1, 'typed'), 'X', 'Y');
    expect(problemOf(state, 1)).toBe('gone');
    expect(startSave(state, 1)).toEqual({ state });
  });

  it('does not take the twin that is left for the step coming back', () => {
    const gone = follow(typeOver(start('X', 'B', 'X', 'X'), 1, 'typed'), 'Y', 'B', 'X', 'X');
    expect(problemOf(gone, 1)).toBe('gone');
    expect(problemOf(follow(gone, 'Y', 'B', 'X'), 1)).toBe('gone');
  });

  it('can add a removed step again when its text was not changed', () => {
    const state = follow(openField(start('A', 'B', 'C'), 2), 'A', 'C');
    expect(problemOf(state, 2)).toBe('gone');
    // The click on the button first leaves the field.
    expect(startSave(state, 2)).toEqual({ state });
    expect(startSave(state, 2, true).toWrite).toEqual({ line: null, text: 'B', original: 'B' });
  });

  it('keeps the text of a removed step in its place, and can add it as a new step', () => {
    const state = follow(typeOver(start('A', 'B', 'C'), 2, 'B typed'), 'A', 'C');
    expect(texts(state)).toEqual(['A', 'B', 'C']);
    expect(problemOf(state, 2)).toBe('gone');
    expect(startSave(state, 2)).toEqual({ state });
    const { state: saving, toWrite } = startSave(state, 2, true);
    expect(toWrite).toEqual({ line: null, text: 'B typed', original: 'B' });
    expect(problemOf(endSave(saving, 2, false), 2)).toBe('gone');
    expect(texts(endSave(saving, 2, true))).toEqual(['A', 'C']);
    expect(texts(closeField(state, 2))).toEqual(['A', 'C']);
  });

  it('does not put the text of a removed last step over one added later', () => {
    const removed = follow(typeOver(start('A', 'B'), 2, 'B typed'), 'A');
    const state = follow(removed, 'A', 'Other');
    expect(state.rows.map(({ id, line }) => [id, line])).toEqual([
      [1, 10],
      [2, null],
      [3, 11],
    ]);
    // The step itself coming back is another matter.
    expect(problemOf(follow(removed, 'A', 'B'), 2)).toBeUndefined();
  });

  it('asks before saving over a text changed on disk', () => {
    const state = follow(typeOver(start('A', 'B'), 2, 'mine'), 'A', 'theirs');
    expect(problemOf(state, 2)).toBe('changed');
    expect(startSave(state, 2)).toEqual({ state });
    expect(startSave(state, 2, true).toWrite).toEqual({
      line: 11,
      text: 'mine',
      original: 'theirs',
    });
    // Changed again while it was being saved: it asks again.
    const again = follow(startSave(state, 2, true).state, 'A', 'other');
    expect(problemOf(endSave(again, 2, false), 2)).toBe('changed');
  });

  it('has no question when the disk holds what was typed, or the first text again', () => {
    const state = typeOver(start('A', 'B'), 2, 'mine');
    const same = follow(state, 'A', 'mine');
    expect(problemOf(same, 2)).toBeUndefined();
    expect(startSave(same, 2).state.fields.size).toBe(0);
    expect(problemOf(follow(follow(state, 'A', 'theirs'), 'A', 'B'), 2)).toBeUndefined();
  });

  it('shows the new text in a field where nothing was typed', () => {
    const state = follow(openField(start('A', 'B'), 2), 'A', 'theirs');
    expect(state.fields.get(2)).toEqual({ text: 'theirs', original: 'theirs', saving: false });
  });
});

describe('step fields', () => {
  const typed = typeOver(start('Old', 'Other'), 1, ' New ');

  it('opens on the text of the step, and keeps what was typed when opened again', () => {
    expect(openField(start('Old'), 1).fields.get(1)?.text).toBe('Old');
    expect(openField(typed, 1)).toBe(typed);
  });

  it('opens by typing', () => {
    expect(typeInField(NO_STEPS, 'new', 'A').fields).toEqual(
      new Map([['new', { text: 'A', original: '', saving: false }]]),
    );
  });

  it('writes the trimmed text over the one it was opened on, once', () => {
    const first = startSave(typed, 1);
    expect(first.toWrite).toEqual({ line: 10, text: 'New', original: 'Old' });
    expect(startSave(first.state, 1)).toEqual({ state: first.state });
    expect(typeInField(first.state, 1, 'Late')).toBe(first.state);
  });

  it('closes instead of saving when nothing changed or nothing is left', () => {
    for (const text of ['Old', ' Old ', '', '  ']) {
      const { state, toWrite } = startSave(typeInField(typed, 1, text), 1);
      expect(toWrite).toBeUndefined();
      expect(state.fields.has(1)).toBe(false);
    }
  });

  it('has nothing to save once closed', () => {
    const closed = closeField(typed, 1);
    expect(startSave(closed, 1)).toEqual({ state: closed });
    expect(endSave(closed, 1, false)).toBe(closed);
  });

  it('keeps a failed text while another step is edited and saved', () => {
    const failed = endSave(startSave(typed, 1).state, 1, false);
    const saved = endSave(startSave(typeOver(failed, 2, 'Changed'), 2).state, 2, true);
    expect(saved.fields).toEqual(new Map([[1, { text: ' New ', original: 'Old', saving: false }]]));
    expect(startSave(saved, 1).toWrite?.text).toBe('New');
  });

  it('opens on the saved text before the list knows of it, and saves over that', () => {
    const saved = endSave(startSave(typed, 1).state, 1, true);
    expect(texts(saved)).toEqual(['New', 'Other']);
    const again = typeOver(saved, 1, 'New two');
    expect(startSave(again, 1).toWrite).toEqual({ line: 10, text: 'New two', original: 'New' });
    expect(problemOf(follow(again, 'New', 'Other'), 1)).toBeUndefined();
  });
});

describe('createStepEditing', () => {
  it('writes once when the field is saved again during the save', async () => {
    const editing = createStepEditing();
    editing.follow(listed('Old'));
    let finish = (_saved: boolean): void => {};
    const write = vi.fn(
      (_step: StepWrite) => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    editing.open(1);
    editing.type(1, 'New');
    const first = editing.save(1, write);
    await editing.save(1, write);
    expect(write.mock.calls).toEqual([[{ line: 10, text: 'New', original: 'Old' }]]);
    finish(true);
    await first;
    expect(editing.field(1)).toBeUndefined();
    // The same list again does not know of the save yet.
    editing.follow(listed('Old'));
    expect(editing.rows()[0].text).toBe('New');
  });

  it('shows what the disk holds after a refused save, and can then replace it', async () => {
    const editing = createStepEditing();
    editing.follow(listed('Old', 'Two'));
    editing.open(1);
    editing.type(1, 'New');
    await editing.save(1, async () => true);
    // Another program puts the old text back before the list saw the new one.
    editing.follow(listed('Old', 'Two'));
    const write = vi.fn(async ({ original }: StepWrite) => original === 'Old');
    editing.open(1);
    editing.type(1, 'New again');
    await editing.save(1, write);
    expect(editing.rows()[0].text).toBe('Old');
    expect(editing.field(1)?.text).toBe('New again');
    expect(editing.problem(1)).toBe('changed');
    await editing.save(1, write, true);
    expect(write).toHaveBeenLastCalledWith({ line: 10, text: 'New again', original: 'Old' });
    expect(editing.field(1)).toBeUndefined();
  });

  it('keeps the new step until it is saved', async () => {
    const editing = createStepEditing();
    editing.type('new', 'Half');
    await editing.save('new', async () => false);
    expect(editing.field('new')?.text).toBe('Half');
    await editing.save('new', async () => true);
    expect(editing.field('new')).toBeUndefined();
  });
});
