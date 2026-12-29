import { describe, expect, it } from 'vitest';
import { SETTINGS_LINES } from '@shared/settings-catalog';
import type { RawConfig } from './data';
import { countBySection, findLines, splitMatches } from './find-lines';
import { findUnsavedChanges } from './unsaved-changes';

type Files = { global?: RawConfig; conception?: RawConfig };
const treesOf = (files: Files) => ({ global: {}, conception: {}, ...files });

const find = (filter: Partial<Parameters<typeof findLines>[0]>, files: Files = {}): string[] =>
  findLines({ query: '', ...filter }, treesOf(files), []).map(({ key }) => key);

describe('findLines, by search', () => {
  it('gives every line, in order, for an empty search', () => {
    expect(find({ query: '  ' })).toEqual(SETTINGS_LINES.map(({ key }) => key));
  });

  it.each([
    ['name', 'cursor STYLE', 'terminal.xterm.cursor_style'],
    ['description', 'right-click menu', 'terminal.projectActions'],
    ['key', 'swapMax', 'terminal.memory.swapMax'],
    ['key of a value on a shared line', 'bright_cyan', 'terminal.xterm.colors'],
    ['search words', 'sweeper', 'autoSync.enabled'],
    ['group', 'card sizes', 'cardMinWidth.code'],
    ['section', 'folders and branches', 'worktrees_path'],
    ['longer text', 'full-screen', 'terminal.autoRefreshOnTabSwitch'],
    ['choice', 'mocha', 'theme'],
    ['default value', '5000', 'terminal.xterm.scrollback'],
  ])('finds by %s', (_part, query, key) => {
    expect(find({ query })).toContain(key);
  });

  it('finds by value, in a list too, but not by the names of its fields', () => {
    const files: Files = {
      global: { terminal: { shell: '/usr/bin/fish' } },
      conception: { repositories: [{ name: 'webshop', pinned_branch: 'stable' }] },
    };
    expect(find({ query: 'fish' }, files)).toEqual(['terminal.shell']);
    expect(find({ query: 'webshop' }, files)).toEqual(['repositories']);
    expect(find({ query: 'pinned_branch' }, files)).toEqual([]);
  });

  it('wants every word, and takes special characters as they are', () => {
    expect(find({ query: 'cursor blink' })).toEqual(['terminal.xterm.cursor_blink']);
    expect(find({ query: 'cursor sweeper' })).toEqual([]);
    expect(find({ query: '.*' })).toEqual([]);
  });

  it('finds without the accents, in the search or in the settings', () => {
    const files: Files = { conception: { repositories: [{ name: 'Éditeur' }] } };
    expect(find({ query: 'editeur' }, files)).toEqual(['repositories']);
    expect(find({ query: 'éditeur' }, files)).toEqual(['repositories']);
    expect(find({ query: 'frappe' })).toEqual(find({ query: 'Frappé' }));
    expect(find({ query: 'frappe' })).toContain('theme');
  });

  it('puts a name that starts with the search before one that has its words', () => {
    const found = find({ query: 'terminal' });
    const [startsWith, hasWord, elsewhere] = [
      'terminal.xterm.colors',
      'terminal.shortcut',
      'terminal.shell',
    ].map((key) => found.indexOf(key));
    expect(startsWith).toBeLessThan(hasWord);
    expect(SETTINGS_LINES.findIndex(({ key }) => key === 'terminal.shortcut')).toBeLessThan(
      SETTINGS_LINES.findIndex(({ key }) => key === 'terminal.xterm.colors'),
    );
    expect(hasWord).toBeLessThan(elsewhere);
  });

  it('puts a name that has every word, in any order, before the other lines', () => {
    const files: Files = { global: { terminal: { shell: '/opt/width code card' } } };
    const found = find({ query: 'width code' }, files);
    expect(found).toEqual(['cardMinWidth.code', 'terminal.shell']);
  });

  it('puts the closest names first', () => {
    const found = find({ query: 'tab' });
    const [previous, soft, shell] = [
      'terminal.move_tab_left_shortcut',
      'terminal.memory.appScope.enabled',
      'agents',
    ].map((key) => found.indexOf(key));
    expect(previous).toBeLessThan(soft);
    expect(previous).toBeLessThan(shell);
    expect(find({ query: 'font' }).slice(0, 2)).toEqual([
      'terminal.xterm.font_family',
      'terminal.xterm.font_size',
    ]);
  });

  it('finds a setting whose feature is off, and a read-only one', () => {
    const files: Files = {
      global: { autoSync: { enabled: false } },
      conception: { retired_apps: [{ handle: 'old-shop' }] } as RawConfig,
    };
    expect(find({ query: 'commit interval' }, files)).toEqual(['autoSync.intervalMinutes']);
    expect(find({ query: 'old-shop' }, files)).toEqual(['retired_apps']);
  });
});

describe('findLines, by filter', () => {
  it('keeps the settings of one file', () => {
    expect(find({ scope: 'conception' })).toEqual([
      'workspace_path',
      'worktrees_path',
      'long_lived_branches',
      'repositories',
      'retired_apps',
    ]);
    const all = [...find({ scope: 'global' }), ...find({ scope: 'conception' })];
    expect(all).toHaveLength(SETTINGS_LINES.length);
  });

  it('keeps what is changed from its default, with the other filters', () => {
    const files: Files = {
      global: { theme: 'dark', cardMinWidth: { code: 650 } },
      conception: { workspace_path: '/src' },
    };
    expect(find({ isChangedOnly: true }, files)).toEqual(['theme', 'workspace_path']);
    expect(find({ isChangedOnly: true, scope: 'global' }, files)).toEqual(['theme']);
    expect(find({ isChangedOnly: true, query: 'path' }, files)).toEqual(['workspace_path']);
  });

  it('keeps a line that goes back to its default and is not saved', () => {
    const [saved, drafts] = [treesOf({ global: { theme: 'dark' } }), treesOf({})];
    const unsaved = findUnsavedChanges(saved, drafts, {});
    const found = findLines({ query: '', isChangedOnly: true }, drafts, unsaved);
    expect(found.map(({ key }) => key)).toEqual(['theme']);
  });
});

describe('countBySection', () => {
  it('counts the lines, not their values', () => {
    const lines = findLines({ query: 'font' }, treesOf({}), []);
    expect(countBySection(lines)).toEqual({ appearance: 5, terminal: 7 });
  });
});

describe('splitMatches', () => {
  const marked = (text: string, query: string): string =>
    splitMatches(text, query)
      .map((part) => (part.isMatch ? `[${part.text}]` : part.text))
      .join('');

  it('cuts at each match, whatever its case', () => {
    expect(marked('Font size of the font', 'font')).toBe('[Font] size of the [font]');
    expect(marked('Font size', 'size font')).toBe('[Font] [size]');
  });

  it('takes the longest word, and special characters as they are', () => {
    expect(marked('scrollback', 'scroll scrollback')).toBe('[scrollback]');
    expect(marked('Font size (px)', '(px)')).toBe('Font size [(px)]');
  });

  it('cuts the text as it is written, accents included', () => {
    expect(marked('Un Éditeur', 'editeur')).toBe('Un [Éditeur]');
    const decomposed = 'Frappé sombre'.normalize('NFD');
    expect(marked(decomposed, 'frappe')).toBe(`[${'Frappé'.normalize('NFD')}] sombre`);
    expect(marked('🎨 Éditeur', 'diteur')).toBe('🎨 É[diteur]');
  });

  it('leaves a text without a match, or without a search', () => {
    expect(splitMatches('Theme', '')).toEqual([{ text: 'Theme', isMatch: false }]);
    expect(splitMatches('Theme', 'font')).toEqual([{ text: 'Theme', isMatch: false }]);
  });
});
