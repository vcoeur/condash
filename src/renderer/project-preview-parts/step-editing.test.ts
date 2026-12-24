import { describe, expect, it, vi } from 'vitest';
import {
  closeField,
  createStepEditing,
  endSave,
  NO_STEP_FIELDS,
  openField,
  startSave,
  typeInField,
} from './step-editing';

const PATH = '/projects/alpha/README.md';

describe('step fields', () => {
  const typed = typeInField(openField(NO_STEP_FIELDS, 4, 'Old'), 4, ' New ');

  it('opens on the text of the step, and keeps what was typed when opened again', () => {
    expect(openField(NO_STEP_FIELDS, 4, 'Old').get(4)?.text).toBe('Old');
    expect(openField(typed, 4, 'Old')).toBe(typed);
  });

  it('opens by typing', () => {
    expect(typeInField(NO_STEP_FIELDS, 'new', 'A')).toEqual(
      new Map([['new', { text: 'A', original: '', saving: false }]]),
    );
  });

  it('writes the trimmed text over the one it was opened on, once', () => {
    const first = startSave(typed, 4);
    expect(first.toWrite).toMatchObject({ text: 'New', original: 'Old' });
    expect(startSave(first.fields, 4)).toEqual({ fields: first.fields });
    expect(typeInField(first.fields, 4, 'Late')).toBe(first.fields);
  });

  it('closes instead of saving when nothing changed or nothing is left', () => {
    for (const text of ['Old', ' Old ', '', '  ']) {
      const { fields, toWrite } = startSave(typeInField(typed, 4, text), 4);
      expect(toWrite).toBeUndefined();
      expect(fields.has(4)).toBe(false);
    }
  });

  it('has nothing to save once closed', () => {
    const closed = closeField(typed, 4);
    expect(startSave(closed, 4)).toEqual({ fields: closed });
    expect(endSave(closed, 4, false)).toBe(closed);
  });

  it('keeps a failed text while another step is edited and saved', () => {
    const failed = endSave(startSave(typed, 4).fields, 4, false);
    const other = typeInField(openField(failed, 5, 'Other'), 5, 'Changed');
    const saved = endSave(startSave(other, 5).fields, 5, true);
    expect(saved).toEqual(new Map([[4, { text: ' New ', original: 'Old', saving: false }]]));
    expect(startSave(saved, 4).toWrite?.text).toBe('New');
  });
});

describe('createStepEditing', () => {
  it('writes once when the field is saved again during the save', async () => {
    const editing = createStepEditing(PATH, new Map());
    let finish = (_saved: boolean): void => {};
    const write = vi.fn(
      (_text: string, _original: string) => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    editing.open(4, 'Old');
    editing.type(4, 'New');
    const first = editing.save(4, write);
    await editing.save(4, write);
    expect(write.mock.calls).toEqual([['New', 'Old']]);
    finish(true);
    await first;
    expect(editing.field(4)).toBeUndefined();
  });

  it('keeps the new step as a draft until it is saved', async () => {
    const drafts = new Map<string, string>();
    const editing = createStepEditing(PATH, drafts);
    editing.type('new', 'Half');
    expect(createStepEditing(PATH, drafts).field('new')?.text).toBe('Half');
    await editing.save('new', async () => false);
    expect(drafts.get(PATH)).toBe('Half');
    await editing.save('new', async () => true);
    expect(drafts.size).toBe(0);
  });

  it('does not bring back the draft of a tab closed during the save', async () => {
    const drafts = new Map<string, string>();
    const editing = createStepEditing(PATH, drafts);
    editing.type('new', 'Half');
    await editing.save('new', async () => {
      drafts.delete(PATH);
      return false;
    });
    expect(drafts.size).toBe(0);
  });
});
