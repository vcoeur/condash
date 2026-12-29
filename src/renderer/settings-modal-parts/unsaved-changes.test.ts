import { describe, expect, it } from 'vitest';
import { SETTINGS_CATALOG, SETTINGS_LINES } from '@shared/settings-catalog';
import type { RawConfig } from './data';
import {
  changedItemOf,
  fieldIdOf,
  findUnsavedChanges,
  isFieldOf,
  restoreSaved,
} from './unsaved-changes';

const lineOf = (key: string) => SETTINGS_LINES.find((line) => line.key === key)!;

/** The changes in short: the key of the line, its file, then its values. */
const changesOf = (
  saved: { global?: RawConfig; conception?: RawConfig },
  draft: typeof saved,
  typed: Parameters<typeof findUnsavedChanges>[2] = {},
) =>
  findUnsavedChanges(
    { global: {}, conception: {}, ...saved },
    { global: {}, conception: {}, ...draft },
    typed,
  ).map(({ line, scope, values }) => [
    line.key,
    scope,
    ...values.map(({ setting: _setting, ...value }) => value),
  ]);

describe('findUnsavedChanges', () => {
  it('gives the old value, the new one and the file', () => {
    const saved = { global: { theme: 'light' }, conception: { workspace_path: '/src' } } as const;
    const draft = { global: { theme: 'dark' }, conception: { workspace_path: '/new' } } as const;
    expect(changesOf(saved, draft)).toEqual([
      ['theme', 'global', { before: 'light', after: 'dark' }],
      ['workspace_path', 'conception', { before: '/src', after: '/new' }],
    ]);
  });

  it('gives no value for a key that is not in the file', () => {
    const removed = changesOf({ global: { cardMinWidth: { code: 600 } } }, {});
    expect(removed).toEqual([['cardMinWidth.code', 'global', { before: 600, after: undefined }]]);
  });

  it('gives a font as one change, with the values that differ', () => {
    const saved = { global: { uiFonts: { body: { family: 'serif' } } } } as const;
    const draft = { global: { uiFonts: { body: { family: 'serif', size: 'lg' } } } } as const;
    const [change] = findUnsavedChanges(
      { conception: {}, ...saved },
      { conception: {}, ...draft },
      {},
    );
    expect(change.line.key).toBe('uiFonts.body');
    expect(change.values.map(({ setting }) => setting.key)).toEqual(['uiFonts.body.size']);
  });

  it('gives a list as one change', () => {
    const before = ['a', { name: 'b' }];
    const after = [{ name: 'b', run: 'make' }, 'c'];
    const [change, ...others] = changesOf(
      { conception: { repositories: before } },
      { conception: { repositories: after } },
    );
    expect(change).toEqual(['repositories', 'conception', { before: ['a', 'b'], after }]);
    expect(others).toEqual([]);
  });

  it('ignores what Save would write as before', () => {
    const saved = { global: { terminal: {} }, conception: { repositories: ['a'] } };
    const draft = {
      global: { terminal: { shell: '' }, agents: [] },
      conception: { repositories: [{ name: 'a' }], long_lived_branches: [''] },
    };
    expect(changesOf(saved, draft)).toEqual([]);
  });

  it('gives a wrong text, which is not in the draft', () => {
    const files = { global: { autoSync: { intervalMinutes: 5 } } };
    const typed = {
      'global.autoSync.intervalMinutes': { text: '500', problem: 'Type a number from 1 to 120.' },
    };
    expect(changesOf(files, files, typed)).toEqual([
      [
        'autoSync.intervalMinutes',
        'global',
        { before: 5, after: '500', problem: 'Type a number from 1 to 120.' },
      ],
    ]);
  });

  it('does not give the text before for a number that is none', () => {
    const files = { global: { terminal: { xterm: { font_size: 16 } } } };
    const typed = {
      'global.terminal.xterm.font_size': {
        text: '16',
        problem: 'Type a number.',
        isUnreadable: true,
      },
    };
    expect(changesOf(files, files, typed)).toEqual([
      [
        'terminal.xterm.font_size',
        'global',
        { before: 16, after: 'not a number', problem: 'Type a number.' },
      ],
    ]);
  });

  it('gives a text that is still being typed, unless it is the saved one', () => {
    const saved = { global: { autoSync: { intervalMinutes: 5 } } };
    const draft = { global: { autoSync: { intervalMinutes: 10 } } };
    const type = (text: string) =>
      changesOf(saved, draft, { 'global.autoSync.intervalMinutes': { text } });
    expect(type('12')).toEqual([
      ['autoSync.intervalMinutes', 'global', { before: 5, after: '12', problem: undefined }],
    ]);
    expect(type('')).toEqual([
      ['autoSync.intervalMinutes', 'global', { before: 5, after: undefined, problem: undefined }],
    ]);
    expect(type('5')).toEqual([]);
  });

  it('gives a text typed in a row as a change of its list', () => {
    const files = { conception: { repositories: ['a'] } };
    const typed = { 'conception.repositories.7.run': { text: 'make' } };
    expect(changesOf(files, files, typed)).toEqual([
      ['repositories', 'conception', { before: ['a'], after: ['a'], problem: undefined }],
    ]);
  });
});

describe('changedItemOf', () => {
  const [a, b, c] = ['a', 'b', 'c'];
  it.each<[string, RawConfig['repositories'], number | undefined]>([
    ['edited', [a, { name: 'b', run: 'make' }, c], 1],
    ['added', [a, b, c, 'd'], 3],
    ['wrong, before one that is edited', [{ name: 'a', run: 'x' }, b, { handle: 'c' }], 2],
    ['moved', [a, c, b], 1],
    ['after one that is removed', [a, c], 1],
    ['last, once the last is removed', [a, b], 1],
    ['none, once all are removed', [], undefined],
  ])('gives the item that is %s', (_what, repositories, place) => {
    const [change] = findUnsavedChanges(
      { global: {}, conception: { repositories: [a, b, c] } },
      { global: {}, conception: { repositories } },
      {},
    );
    expect(changedItemOf(change)).toBe(place);
  });
});

describe('isFieldOf', () => {
  it('gives each field to its own line', () => {
    for (const setting of SETTINGS_CATALOG) {
      for (const id of [fieldIdOf(setting), `${fieldIdOf(setting)}.3.label`]) {
        const owners = SETTINGS_LINES.filter((line) => isFieldOf(line, id));
        expect(owners, id).toEqual([lineOf(setting.line?.key ?? setting.key)]);
      }
    }
  });
});

describe('restoreSaved', () => {
  it('changes no other setting', () => {
    const saved: RawConfig = { theme: 'light', terminal: { shell: '/bin/sh' } };
    const draft: RawConfig = {
      theme: 'dark',
      terminal: { shell: '/bin/zsh', memory: { max: '4G' } },
    };
    restoreSaved(draft, saved, lineOf('terminal.shell'));
    expect(draft).toEqual({
      theme: 'dark',
      terminal: { shell: '/bin/sh', memory: { max: '4G' } },
    });
    restoreSaved(draft, saved, lineOf('terminal.memory.max'));
    expect(draft).toEqual({ theme: 'dark', terminal: { shell: '/bin/sh' } });
  });

  it('puts back a value that "Use default" removed', () => {
    const saved: RawConfig = { open_with: { main_ide: { label: 'Idea', command: 'idea' } } };
    const draft: RawConfig = {};
    restoreSaved(draft, saved, lineOf('open_with.main_ide'));
    expect(draft).toEqual(saved);
  });

  it('puts back a whole list, as a copy', () => {
    const saved: RawConfig = { repositories: [{ name: 'a' }, 'b'] };
    const draft: RawConfig = { repositories: [{ name: 'a', run: 'make' }] };
    restoreSaved(draft, saved, lineOf('repositories'));
    expect(draft).toEqual(saved);
    expect(draft.repositories?.[0]).not.toBe(saved.repositories?.[0]);
  });
});
