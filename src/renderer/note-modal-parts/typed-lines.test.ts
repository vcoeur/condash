import { describe, expect, it } from 'vitest';
import { isTypedLineLost, typedLinesAfterSave, typedLinesIn, type LineCounts } from './typed-lines';

const OPENED = '# Plan\n\n- [ ] buy rope\n- [ ] buy paint\n';

/** A window on a note: what it does at each save, and when a program writes the file. */
function openNote(text = OPENED) {
  let typed: LineCounts = new Map();
  let file = text;
  return {
    save: (next: string): void => {
      typed = typedLinesAfterSave(typed, file, next);
      file = next;
    },
    /** @returns Whether the user's version is kept. */
    program: (next: string): boolean => {
      const isLost = isTypedLineLost(typed, file, next);
      typed = typedLinesIn(typed, next);
      file = next;
      return isLost;
    },
  };
}

describe('the lines that the user typed', () => {
  it.each(['- [ ] call the shpo, and the yard', '- [ ] call the shop', '- [ ] ring Bob'])(
    'are missed in an older version after a program wrote and the line became "%s"',
    (reworked) => {
      const note = openNote();
      note.save(`${OPENED}- [ ] call the shpo\n`);
      expect(note.program(`${OPENED}- [ ] call the shpo\n\nlog: started\n`)).toBe(false);
      note.save(`${OPENED}${reworked}\n\nlog: started\n`);
      expect(note.program(OPENED)).toBe(true);
      expect(note.program(`${OPENED}\nlog: again\n`)).toBe(false);
    },
  );

  it.each([
    ['adds lines', `log: started\n${OPENED}- [ ] call the shop\n- [ ] sweep\n`],
    ['changes and removes other lines', '# The plan\n\n- [x] buy rope\n- [ ] call the shop\n'],
    ['moves them', `- [ ] call the shop\n\n${OPENED}`],
    ['changes spaces and line ends', `${OPENED}\n\n  - [ ] call the shop  `.replace(/\n/g, '\r\n')],
  ])('are not missed when a program %s', (_, next) => {
    const note = openNote();
    note.save(`${OPENED}- [ ] call the shop\n`);
    expect(note.program(next)).toBe(false);
    expect(note.program(OPENED)).toBe(true);
  });

  it('hold a tick, which an older version takes back', () => {
    const note = openNote();
    note.save(OPENED.replace('[ ] buy rope', '[x] buy rope'));
    expect(note.program(`${OPENED}\nlog: started\n`)).toBe(true);
  });

  it('hold a line that a program rewrote, until the user changes it again', () => {
    const note = openNote();
    note.save(`${OPENED}call shop tmrw\n`);
    expect(note.program(`${OPENED}Call the shop tomorrow.\n`)).toBe(true);
    expect(note.program(OPENED)).toBe(false);
    note.save(`${OPENED}Call the shop on Monday.\n`);
    expect(note.program(OPENED)).toBe(true);
  });

  it('are counted when the same line is there twice', () => {
    const twice = `${OPENED}- [ ] buy rope\n`;
    const note = openNote();
    note.save(twice);
    expect(note.program(`${twice}\nlog: started\n`)).toBe(false);
    expect(note.program(OPENED)).toBe(true);
  });

  it('say nothing of what the user deleted, or typed and took out', () => {
    const note = openNote();
    note.save('# Plan\n\n- [ ] buy paint\n');
    expect(note.program(OPENED)).toBe(false);
    note.save(`${OPENED}- [ ] sweep\n`);
    note.save(OPENED);
    expect(note.program('# Plan\n')).toBe(false);
  });
});
