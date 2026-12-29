import { describe, expect, it } from 'vitest';
import { SETTINGS_CATALOG, SETTINGS_LINES } from '@shared/settings-catalog';
import type { RawConfig } from './data';
import {
  describeValue,
  isChangedFromDefault,
  removeValues,
  scopeOf,
  setValue,
  valueInEffect,
} from './setting-values';

const settingOf = (key: string) => SETTINGS_CATALOG.find((setting) => setting.key === key)!;
const lineOf = (key: string) => SETTINGS_LINES.find((line) => line.key === key)!;

describe('scopeOf', () => {
  it('knows the file of every setting', () => {
    expect(scopeOf(settingOf('terminal.xterm.font_size'))).toBe('global');
    expect(scopeOf(settingOf('retired_apps'))).toBe('conception');
    for (const setting of SETTINGS_CATALOG) expect(scopeOf(setting), setting.key).toBeDefined();
  });
});

describe('valueInEffect', () => {
  it('gives the value of the file, else the default', () => {
    const size = settingOf('terminal.xterm.font_size');
    expect(valueInEffect(size, { terminal: { xterm: { font_size: 14 } } })).toBe(14);
    expect(valueInEffect(size, {})).toBe(12);
  });

  it('takes an empty list for none, as condash does', () => {
    const branches = settingOf('long_lived_branches');
    expect(valueInEffect(branches, { long_lived_branches: [] })).toEqual(['main', 'master']);
  });

  it('takes an empty text for none', () => {
    const shortcut = settingOf('terminal.shortcut');
    expect(valueInEffect(shortcut, { terminal: { shortcut: '' } })).toBe(shortcut.default);
  });

  it('gives nothing for a computed default, or none', () => {
    expect(valueInEffect(settingOf('terminal.shell'), {})).toBeUndefined();
    expect(valueInEffect(settingOf('workspace_path'), {})).toBeUndefined();
  });
});

describe('isChangedFromDefault', () => {
  it.each<[string, RawConfig, boolean]>([
    ['cardMinWidth.code', {}, false],
    ['cardMinWidth.code', { cardMinWidth: { code: 650 } }, false],
    ['cardMinWidth.code', { cardMinWidth: { code: 600 } }, true],
    ['terminal.xterm.cursor_blink', { terminal: { xterm: { cursor_blink: false } } }, true],
    ['autoSync.quietPeriodSeconds', { autoSync: { quietPeriodSeconds: 0 } }, true],
    ['terminal.shell', {}, false],
    ['terminal.shell', { terminal: { shell: '/bin/bash' } }, true],
    ['terminal.shell', { terminal: { shell: '' } }, false],
    ['workspace_path', { workspace_path: '/src' }, true],
    ['long_lived_branches', { long_lived_branches: ['main', 'master'] }, false],
    ['repositories', { repositories: ['app'] }, true],
    ['uiFonts.body', { uiFonts: { body: { family: 'default' } } }, false],
    ['uiFonts.body', { uiFonts: { body: { family: 'default', size: 'lg' } } }, true],
  ])('%s with %j', (key, config, isChanged) => {
    expect(isChangedFromDefault(lineOf(key), config)).toBe(isChanged);
  });

  it.each<[string, RawConfig]>([
    ['retired_apps', { retired_apps: [{ handle: 'old-shop' }] } as RawConfig],
    ['terminal.perf.enabled', { terminal: { perf: { enabled: true } } }],
    ['recentConceptionPaths', { recentConceptionPaths: ['/tree'] } as RawConfig],
  ])('never counts %s, which Save does not write', (key, config) => {
    expect(isChangedFromDefault(lineOf(key), config)).toBe(false);
  });
});

describe('describeValue', () => {
  it.each<[string, unknown, string]>([
    ['autoSync.push', false, 'Off'],
    ['autoSync.integration', 'safe-merge', 'Safe merge'],
    ['terminal.xterm.font_size', 14, '14'],
    ['terminal.xterm.font_size', undefined, '12 (default)'],
    ['long_lived_branches', ['main', 'release/*'], 'main, release/*'],
    ['repositories', [{ name: 'app' }], '1 item'],
    ['workspace_path', undefined, 'empty'],
    ['terminal.shell', undefined, 'the default'],
  ])('tells %s with %j as "%s"', (key, value, text) => {
    expect(describeValue(settingOf(key), value)).toBe(text);
  });
});

describe('setValue', () => {
  it('makes the objects that are missing', () => {
    const draft: RawConfig = {};
    setValue(draft, 'terminal.memory.appScope.max', '20G');
    expect(draft).toEqual({ terminal: { memory: { appScope: { max: '20G' } } } });
  });

  it('changes a copy of the objects on the path, and shares the others', () => {
    const terminal = { shell: '/bin/sh', xterm: { font_size: 14 }, perf: { enabled: true } };
    const draft: RawConfig = { terminal };
    setValue(draft, 'terminal.xterm.font_size', 16);
    expect(draft.terminal).toEqual({ ...terminal, xterm: { font_size: 16 } });
    expect(terminal.xterm.font_size).toBe(14);
    expect(draft.terminal?.perf).toBe(terminal.perf);
  });
});

describe('removeValues', () => {
  it('removes the key and writes no default', () => {
    const draft: RawConfig = { theme: 'dark', cardMinWidth: { code: 600, skills: 300 } };
    removeValues(draft, lineOf('cardMinWidth.code'));
    expect(draft).toEqual({ theme: 'dark', cardMinWidth: { skills: 300 } });
  });

  it('removes the objects that it leaves empty, and those only', () => {
    const draft: RawConfig = {
      theme: 'dark',
      terminal: { shell: '/bin/sh', memory: { appScope: { enabled: false } } },
    };
    removeValues(draft, lineOf('terminal.memory.appScope.enabled'));
    expect(draft).toEqual({ theme: 'dark', terminal: { shell: '/bin/sh' } });
    removeValues(draft, lineOf('terminal.shell'));
    expect(draft).toEqual({ theme: 'dark' });
  });

  it('removes every value of a line', () => {
    const draft: RawConfig = {
      uiFonts: { body: { family: 'serif', size: 'lg' }, code: { size: 'sm' } },
      open_with: { main_ide: { label: 'Idea', command: 'idea {path}' } },
    };
    removeValues(draft, lineOf('uiFonts.body'));
    removeValues(draft, lineOf('open_with.main_ide'));
    expect(draft).toEqual({ uiFonts: { code: { size: 'sm' } } });
  });

  it('does nothing to a value that is not there', () => {
    const draft: RawConfig = { theme: 'dark' };
    removeValues(draft, lineOf('terminal.memory.max'));
    expect(draft).toEqual({ theme: 'dark' });
  });
});
