import { createRoot, createSignal } from 'solid-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pickByDottedPath } from '@shared/dotted-path';
import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import { type CatalogSetting, SETTINGS_LINES } from '@shared/settings-catalog';
import {
  type CardMinWidthPrefs,
  DEFAULT_CARD_MIN_WIDTH,
  type ResolvedUiFonts,
  type Theme,
  type TreeEvent,
  UI_FONT_CATEGORIES,
} from '@shared/types';
import type { TextField } from './data';
import { createSettingsDrafts } from './drafts';

const TREE_FILE = '/tree/.condash/settings.json';
const files = { global: '', tree: '' };
let focusWindow: () => void = () => undefined;
/** Holds the writes until it is called. */
let endWrites: (() => void) | null = null;
/** Fails every write. */
let writeError: string | null = null;

const textOf = (config: unknown): string => JSON.stringify(config, null, 2) + '\n';
const lineOf = (key: string) => SETTINGS_LINES.find((line) => line.key === key)!;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

async function write(file: 'global' | 'tree', expected: string, next: string): Promise<string> {
  if (writesAreHeld) await new Promise<void>((resolve) => (endWrites = resolve));
  if (writeError) throw new Error(writeError);
  if (files[file] !== expected) throw new Error(WRITE_DRIFT_MARKER);
  files[file] = next;
  return next;
}
let writesAreHeld = false;

beforeEach(() => {
  files.global = textOf({ theme: 'light', terminal: { shell: '/bin/sh' } });
  files.tree = textOf({ workspace_path: '/src' });
  writesAreHeld = false;
  endWrites = null;
  writeError = null;
  vi.stubGlobal('window', {
    condash: {
      getConceptionConfigPath: async () => TREE_FILE,
      getGlobalSettingsRaw: async () => files.global,
      readNote: async () => {
        if (!files.tree) throw new Error('path does not resolve');
        return files.tree;
      },
      locateInConception: async () => (files.tree ? 'file' : 'missing'),
      writeGlobalSettings: (expected: string, next: string) => write('global', expected, next),
      writeNote: (_path: string, expected: string, next: string) => write('tree', expected, next),
      followOnScreen: async () => false,
      unfollowOnScreen: async () => undefined,
      onWindowFocus: (listener: () => void) => {
        focusWindow = listener;
        return () => undefined;
      },
    },
  });
});

function setUp() {
  return createRoot((dispose) => {
    const [treeEvents, setTreeEvents] = createSignal<TreeEvent[]>([]);
    const [theme, setTheme] = createSignal<Theme>('light');
    const onChangeTheme = vi.fn<(theme: Theme) => void>(setTheme);
    const onChangeCardMinWidth = vi.fn<(widths: Required<CardMinWidthPrefs>) => void>();
    const onChangeUiFonts = vi.fn<(fonts: ResolvedUiFonts) => void>();
    const drafts = createSettingsDrafts({
      conceptionPath: '/tree',
      get treeEvents() {
        return treeEvents();
      },
      get theme() {
        return theme();
      },
      onChangeTheme,
      onChangeCardMinWidth,
      onChangeUiFonts,
      onGlobalSaved: vi.fn(),
    });
    const bindShell = () =>
      drafts.bindText(
        'global.terminal.shell',
        () => drafts.globalParsed().terminal?.shell,
        (shell) => drafts.patchSettings((config) => void (config.terminal = { shell })),
        (field) => (field.value === 'wrong' ? 'Type a shell.' : undefined),
      );
    const type = (value: string): void => {
      const field = { value, validity: { badInput: false } } as TextField;
      shell.onInput({ currentTarget: field } as Parameters<typeof shell.onInput>[0]);
    };
    const shell = bindShell();
    const treeEvent = (event: TreeEvent): void => void setTreeEvents([event]);
    const treeFileChanges = (text: string): void => {
      files.tree = text;
      treeEvent({ kind: 'unknown' });
    };
    return {
      drafts,
      treeEvent,
      shell,
      type,
      treeFileChanges,
      setTheme,
      onChangeTheme,
      onChangeCardMinWidth,
      onChangeUiFonts,
      dispose,
    };
  });
}

describe('createSettingsDrafts', () => {
  it('follows the file of the conception, and the older ones that can be shown instead', async () => {
    const followOnScreen = vi.spyOn(window.condash, 'followOnScreen');
    const readNote = vi.spyOn(window.condash, 'readNote');
    const { drafts, treeEvent, dispose } = setUp();
    await settle();
    for (const name of ['.condash/settings.json', 'condash.json', 'configuration.json']) {
      const path = `/tree/${name}`;
      expect(followOnScreen).toHaveBeenCalledWith(path);
      readNote.mockClear();
      files.tree = textOf({ workspace_path: name });
      treeEvent({ kind: 'config', path });
      await settle();
      expect(drafts.parsed().workspace_path).toBe(name);
      expect(readNote).toHaveBeenCalledTimes(1);
    }
    dispose();
  });

  it('stages nothing in a file that is not read yet', async () => {
    const { drafts, dispose } = setUp();
    await drafts.patchSettings((config) => void (config.theme = 'dark'));
    expect(drafts.isDirty()).toBe(false);
    await settle();
    expect(drafts.globalParsed().theme).toBe('light');
    dispose();
  });

  it('saves each edit in its own file', async () => {
    const { drafts, onChangeTheme, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    void drafts.patchConfig((config) => void (config.worktrees_path = '/worktrees'));
    expect(drafts.isDirty()).toBe(true);
    expect(await drafts.flushDrafts()).toBe(true);
    expect(drafts.isDirty()).toBe(false);
    expect(JSON.parse(files.global)).toEqual({ theme: 'dark', terminal: { shell: '/bin/sh' } });
    expect(JSON.parse(files.tree)).toEqual({
      workspace_path: '/src',
      worktrees_path: '/worktrees',
    });
    expect(onChangeTheme).toHaveBeenCalledWith('dark');
    dispose();
  });

  it('saves a text whose field was not left', async () => {
    const { drafts, type, dispose } = setUp();
    await settle();
    type('/bin/zsh');
    expect(drafts.isDirty()).toBe(true);
    await drafts.flushDrafts();
    expect(JSON.parse(files.global).terminal.shell).toBe('/bin/zsh');
    dispose();
  });

  it('writes nothing while a text is wrong', async () => {
    const { drafts, type, dispose } = setUp();
    await settle();
    const before = { ...files };
    void drafts.patchConfig((config) => void (config.worktrees_path = '/worktrees'));
    type('wrong');
    expect(await drafts.flushDrafts()).toBe(false);
    expect(files).toEqual(before);
    expect(drafts.heldBackMessage()).toContain('Type a shell.');
    type('/bin/zsh');
    expect(drafts.heldBackMessage()).toBeNull();
    expect(await drafts.flushDrafts()).toBe(true);
    dispose();
  });

  it('keeps an edit made during a write for the next save', async () => {
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    writesAreHeld = true;
    const saving = drafts.flushDrafts();
    void drafts.patchSettings((config) => void (config.agents = []));
    writesAreHeld = false;
    endWrites?.();
    await saving;
    expect(JSON.parse(files.global)).not.toHaveProperty('agents');
    expect(drafts.isDirty()).toBe(true);
    await drafts.flushDrafts();
    expect(JSON.parse(files.global)).toMatchObject({ theme: 'dark', agents: [] });
    dispose();
  });

  it('keeps an edit made during a write of the conception file, in a row too', async () => {
    files.tree = textOf({ workspace_path: '/src', repositories: [{ name: 'app', run: 'old' }] });
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchConfig((config) => void (config.worktrees_path = '/worktrees'));
    writesAreHeld = true;
    const saving = drafts.flushDrafts();
    void drafts.patchConfig((config) => {
      config.workspace_path = '/new';
      (config.repositories![0] as { run: string }).run = 'new';
    });
    writesAreHeld = false;
    endWrites?.();
    await saving;
    expect(JSON.parse(files.tree)).toMatchObject({
      workspace_path: '/src',
      repositories: [{ run: 'old' }],
    });
    expect(drafts.isDirty()).toBe(true);
    await drafts.flushDrafts();
    expect(JSON.parse(files.tree)).toEqual({
      workspace_path: '/new',
      worktrees_path: '/worktrees',
      repositories: [{ name: 'app', run: 'new' }],
    });
    dispose();
  });

  it('follows an outside change while nothing is edited', async () => {
    const { drafts, treeFileChanges, onChangeTheme, dispose } = setUp();
    await settle();
    treeFileChanges(textOf({ workspace_path: '/other' }));
    files.global = textOf({ theme: 'dark' });
    focusWindow();
    await settle();
    expect(drafts.parsed().workspace_path).toBe('/other');
    expect(drafts.globalParsed().theme).toBe('dark');
    expect(onChangeTheme).toHaveBeenCalledWith('dark');
    dispose();
  });

  it('shows no outside change over an edit, and keeps both at the save', async () => {
    const { drafts, treeFileChanges, dispose } = setUp();
    await settle();
    void drafts.patchConfig((config) => void (config.worktrees_path = '/worktrees'));
    treeFileChanges(textOf({ workspace_path: '/other' }));
    await settle();
    expect(drafts.parsed()).toEqual({ workspace_path: '/src', worktrees_path: '/worktrees' });
    await drafts.flushDrafts();
    expect(JSON.parse(files.tree)).toEqual({
      workspace_path: '/other',
      worktrees_path: '/worktrees',
    });
    dispose();
  });

  it('drops the answer of a read that an edit came before', async () => {
    const { drafts, onChangeTheme, dispose } = setUp();
    await settle();
    files.global = textOf({ theme: 'dark', terminal: { shell: '/bin/sh' } });
    focusWindow();
    void drafts.patchSettings((config) => void (config.agents = []));
    await settle();
    expect(drafts.globalParsed()).toMatchObject({ theme: 'light', agents: [] });
    expect(onChangeTheme).not.toHaveBeenCalled();
    await drafts.flushDrafts();
    expect(JSON.parse(files.global)).toMatchObject({ theme: 'dark', agents: [] });
    dispose();
  });

  it('keeps the last settings of a file that is broken by now', async () => {
    const { drafts, treeFileChanges, dispose } = setUp();
    await settle();
    treeFileChanges('{ oops');
    await settle();
    expect(drafts.refreshErrors().conception).toBeDefined();
    expect(drafts.parsed().workspace_path).toBe('/src');
    void drafts.patchConfig((config) => void (config.workspace_path = '/new'));
    expect(await drafts.flushDrafts()).toBe(false);
    expect(files.tree).toBe('{ oops');
    dispose();
  });

  it('drops every edit on Discard', async () => {
    const { drafts, shell, type, dispose } = setUp();
    await settle();
    void drafts.patchConfig((config) => void (config.workspace_path = '/new'));
    type('/bin/zsh');
    shell.onBlur();
    type('wrong');
    drafts.discardDrafts();
    expect(drafts.isDirty()).toBe(false);
    expect(drafts.parsed().workspace_path).toBe('/src');
    expect(drafts.globalParsed().terminal?.shell).toBe('/bin/sh');
    dispose();
  });

  it('lists what is not saved, a wrong text included, and undoes one change', async () => {
    const { drafts, type, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    void drafts.patchConfig((config) => void (config.workspace_path = '/new'));
    type('wrong');
    const [theme, shell, workspace] = drafts.unsavedChanges();
    expect(drafts.unsavedChanges()).toHaveLength(3);
    expect(shell.values).toMatchObject([{ after: 'wrong', problem: 'Type a shell.' }]);

    drafts.undoChange(shell);
    drafts.undoChange(workspace);
    expect(drafts.unsavedChanges()).toEqual([theme]);
    expect(drafts.parsed()).toEqual({ workspace_path: '/src' });
    expect(await drafts.flushDrafts()).toBe(true);
    expect(JSON.parse(files.global)).toEqual({ theme: 'dark', terminal: { shell: '/bin/sh' } });
    dispose();
  });

  it('has nothing left to save once the last change is undone', async () => {
    const { drafts, shell, type, dispose } = setUp();
    await settle();
    type('/bin/zsh');
    shell.onBlur();
    type('wrong');
    drafts.undoChange(drafts.unsavedChanges()[0]);
    expect(drafts.isDirty()).toBe(false);
    expect(drafts.globalParsed().terminal?.shell).toBe('/bin/sh');
    dispose();
  });

  it('shows the saved text again in a field whose text is undone', async () => {
    const { drafts, shell, dispose } = setUp();
    await settle();
    const field = { value: '', validity: { badInput: true } } as TextField;
    field.value = 'wrong';
    shell.onInput({ currentTarget: field } as Parameters<typeof shell.onInput>[0]);
    drafts.undoChange(drafts.unsavedChanges()[0]);
    expect(field.value).toBe('/bin/sh');
    expect(drafts.isDirty()).toBe(false);
    dispose();
  });

  it('keeps an undo made during the write for the next save', async () => {
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    writesAreHeld = true;
    const saving = drafts.flushDrafts();
    drafts.undoChange(drafts.unsavedChanges()[0]);
    writesAreHeld = false;
    endWrites?.();
    await saving;
    expect(JSON.parse(files.global).theme).toBe('dark');
    await drafts.flushDrafts();
    expect(JSON.parse(files.global).theme).toBe('light');
    dispose();
  });

  it('has nothing left to save once a value is put back by hand', async () => {
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    void drafts.patchSettings((config) => void (config.theme = 'light'));
    expect(drafts.isDirty()).toBe(false);
    dispose();
  });

  it('has nothing left to save when a change is undone during a write that fails', async () => {
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    writesAreHeld = true;
    const saving = drafts.flushDrafts();
    drafts.undoChange(drafts.unsavedChanges()[0]);
    writeError = 'disk full';
    endWrites?.();
    expect(await saving).toBe(false);
    expect(drafts.unsavedChanges()).toEqual([]);
    expect(drafts.isDirty()).toBe(false);
    dispose();
  });

  it('follows a file again when its change is undone while the other is written', async () => {
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchConfig((config) => void (config.workspace_path = '/new'));
    writesAreHeld = true;
    const saving = drafts.flushDrafts();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    drafts.undoChange(drafts.unsavedChanges().find(({ line }) => line.key === 'theme')!);
    endWrites?.();
    expect(await saving).toBe(true);
    expect(drafts.isDirty()).toBe(false);
    files.global = textOf({ theme: 'dark' });
    focusWindow();
    await settle();
    expect(drafts.globalParsed().theme).toBe('dark');
    dispose();
  });

  it('keeps an edit made during a write that fails', async () => {
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    writesAreHeld = true;
    const saving = drafts.flushDrafts();
    drafts.undoChange(drafts.unsavedChanges()[0]);
    void drafts.patchSettings((config) => void (config.cardMinWidth = { code: 500 }));
    writeError = 'disk full';
    endWrites?.();
    await saving;
    expect(drafts.unsavedChanges().map(({ line }) => line.key)).toEqual(['cardMinWidth.code']);
    expect(drafts.globalParsed().cardMinWidth).toEqual({ code: 500 });
    dispose();
  });

  it.each([[], undefined])(
    'has nothing left to save once a row is added and removed (list %j in the file)',
    async (agents) => {
      files.global = textOf({ theme: 'light', agents });
      const { drafts, dispose } = setUp();
      await settle();
      const launchers = lineOf('agents').settings[0];
      drafts.changeValue(launchers, [{ id: '', label: '', command: '' }]);
      expect(drafts.isDirty()).toBe(true);
      drafts.changeValue(launchers, []);
      expect(drafts.isDirty()).toBe(false);
      dispose();
    },
  );

  describe('a save in a file that another program changed', () => {
    const [one, two] = ['one', 'two'].map((id) => ({ id, label: id, command: id }));
    const [shell, size, launchers] = ['terminal.shell', 'terminal.xterm.font_size', 'agents'].map(
      (key) => lineOf(key).settings[0],
    );
    type Drafts = ReturnType<typeof createSettingsDrafts>;

    /** Edit what `before` holds, save once the file holds `outside`, and give its content. */
    async function saveOver(
      file: 'global' | 'tree',
      before: object,
      edit: (drafts: Drafts) => void,
      outside: object,
    ): Promise<unknown> {
      files[file] = textOf(before);
      const { drafts, dispose } = setUp();
      await settle();
      edit(drafts);
      files[file] = textOf(outside);
      expect(await drafts.flushDrafts()).toBe(true);
      expect(drafts.unsavedChanges()).toEqual([]);
      dispose();
      return JSON.parse(files[file]);
    }

    const recording = { perf: { enabled: true } };

    it.each<[string, object, CatalogSetting, unknown, object, object]>([
      [
        'terminal',
        {},
        shell,
        '/bin/zsh',
        { terminal: recording },
        { terminal: { shell: '/bin/zsh', ...recording } },
      ],
      [
        'terminal.xterm',
        { terminal: { shell: '/bin/sh' } },
        size,
        16,
        { terminal: { shell: '/bin/sh', xterm: { ligatures: false } } },
        { terminal: { shell: '/bin/sh', xterm: { font_size: 16, ligatures: false } } },
      ],
    ])(
      'keeps what the other one wrote in %s, which was not there',
      async (_block, before, setting, value, outside, saved) => {
        const edit = (drafts: Drafts) => drafts.changeValue(setting, value);
        expect(await saveOver('global', before, edit, outside)).toEqual(saved);
      },
    );

    it.each<[string, string, object, object, object]>([
      [
        'terminal',
        'terminal.shell',
        { terminal: { shell: '/bin/sh' } },
        { terminal: { shell: '/bin/sh', ...recording } },
        { terminal: recording },
      ],
      [
        'terminal.xterm',
        'terminal.xterm.font_size',
        { terminal: { xterm: { font_size: 16 } } },
        { terminal: { xterm: { font_size: 16, ligatures: false } } },
        { terminal: { xterm: { ligatures: false } } },
      ],
    ])(
      'keeps what the other one wrote in %s, which "Use default" empties',
      async (_block, key, before, outside, saved) => {
        const edit = (drafts: Drafts) => drafts.useDefault(lineOf(key));
        expect(await saveOver('global', before, edit, outside)).toEqual(saved);
      },
    );

    it.each<['global' | 'tree', string, unknown, unknown]>([
      ['global', 'agents', one, two],
      ['tree', 'repositories', 'app', { name: 'site', run: 'make' }],
    ])(
      'in the %s file, keeps the row that the other one added to %s, emptied here',
      async (file, key, removed, added) => {
        const edit = (drafts: Drafts) => drafts.changeValue(lineOf(key).settings[0], []);
        expect(
          await saveOver(file, { [key]: [removed] }, edit, { [key]: [removed, added] }),
        ).toEqual({ [key]: [added] });
      },
    );

    it('leaves no empty block or list behind', async () => {
      const reset = (drafts: Drafts) => drafts.useDefault(lineOf('terminal.shell'));
      const before = { terminal: { shell: '/bin/sh' } };
      expect(await saveOver('global', before, reset, { theme: 'light' })).toEqual({
        theme: 'light',
      });
      const removeAll = (drafts: Drafts) => drafts.changeValue(launchers, []);
      expect(
        await saveOver('global', { agents: [one] }, removeAll, {
          agents: [{ ...one, command: 'new' }],
        }),
      ).toEqual({});
    });

    it('keeps only the edit in a block that the other one deleted', async () => {
      const type = (drafts: Drafts) => drafts.changeValue(shell, '/bin/zsh');
      const before = { terminal: { shell: '/bin/sh', xterm: { font_size: 16 } } };
      expect(await saveOver('global', before, type, {})).toEqual({
        terminal: { shell: '/bin/zsh' },
      });
    });

    it('never leaves the name of a program without its command', async () => {
      const program = { command: 'idea', label: 'Idea' };
      const before = { open_with: { main_ide: program } };
      const name = lineOf('open_with.main_ide').settings[1];
      const rename = (drafts: Drafts) => drafts.changeValue(name, 'Editor');
      expect(await saveOver('global', before, rename, {})).toEqual({
        open_with: { main_ide: { ...program, label: 'Editor' } },
      });
      const reset = (drafts: Drafts) => drafts.useDefault(lineOf('open_with.main_ide'));
      expect(
        await saveOver('global', { open_with: { main_ide: { command: 'idea' } } }, reset, before),
      ).toEqual({});
    });
  });

  it.each<[string, unknown, string, unknown]>([
    [
      'agents',
      { id: '', label: 'Mine', command: 'run' },
      'Launchers: “Mine” — an id is required.',
      { id: 'mine', label: 'Mine', command: 'run' },
    ],
    [
      'repositories',
      { name: '', handle: 'shop' },
      'Repositories: “#shop” — a name or path is required.',
      { name: 'shop', handle: 'shop' },
    ],
    [
      'repositories',
      { section: '' },
      'Repositories: item 1 — a heading needs a text.',
      { section: 'Sites' },
    ],
  ])('writes nothing while an item of %s is wrong: %j', async (key, wrong, message, good) => {
    const { drafts, dispose } = setUp();
    await settle();
    const before = { ...files };
    const [setting] = lineOf(key).settings;
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    drafts.changeValue(setting, [wrong]);
    expect(await drafts.flushDrafts()).toBe(false);
    expect(files).toEqual(before);
    expect(drafts.heldBackMessage()).toBe(`Nothing saved yet. ${message}`);
    drafts.changeValue(setting, [good]);
    expect(drafts.heldBackMessage()).toBeNull();
    expect(await drafts.flushDrafts()).toBe(true);
    dispose();
  });

  it('is not held back by a wrong item that was in the file, while its list is not edited', async () => {
    files.global = textOf({ agents: [{ id: '', label: 'Old', command: 'old' }] });
    const { drafts, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => void (config.theme = 'dark'));
    expect(await drafts.flushDrafts()).toBe(true);
    dispose();
  });

  it('knows a field as typed until it is left with a text that is right', async () => {
    const { drafts, shell, type, dispose } = setUp();
    await settle();
    const isTyped = (): boolean => drafts.bindText.isTyped('global.terminal.shell');
    expect(isTyped()).toBe(false);
    type('wrong');
    shell.onBlur();
    expect(isTyped()).toBe(true);
    // Back to the saved text, where the next key may still come.
    type('/bin/sh');
    expect(isTyped()).toBe(true);
    shell.onBlur();
    expect(isTyped()).toBe(false);
    // As Enter does, which stages the text and leaves the focus in the field.
    type('/bin/zsh');
    shell.onChange();
    expect(drafts.globalParsed().terminal?.shell).toBe('/bin/zsh');
    expect(isTyped()).toBe(true);
    shell.onBlur();
    expect(isTyped()).toBe(false);
    dispose();
  });

  describe('a null in a file', () => {
    const nulls = { terminal: null, agents: null, open_with: { main_ide: null } };
    const treeNulls = { repositories: null, long_lived_branches: null };

    it('is no edit, and goes with the save of another setting', async () => {
      files.global = textOf({ theme: 'light', ...nulls });
      files.tree = textOf({ workspace_path: '/src', ...treeNulls });
      const before = { ...files };
      const { drafts, dispose } = setUp();
      await settle();
      expect(drafts.hasUnsaved()).toBe(false);
      expect(files).toEqual(before);
      void drafts.patchSettings((config) => void (config.theme = 'dark'));
      void drafts.patchConfig((config) => void (config.workspace_path = '/new'));
      expect(await drafts.flushDrafts()).toBe(true);
      expect(JSON.parse(files.global)).toEqual({ theme: 'dark' });
      expect(JSON.parse(files.tree)).toEqual({ workspace_path: '/new' });
      dispose();
    });

    it('is a deletion when another program writes it during an edit', async () => {
      files.tree = textOf({ workspace_path: '/src', repositories: ['app'] });
      const { drafts, treeFileChanges, dispose } = setUp();
      await settle();
      void drafts.patchConfig((config) => void (config.workspace_path = '/new'));
      treeFileChanges(textOf({ workspace_path: '/src', ...treeNulls }));
      await settle();
      expect(drafts.unsavedChanges()).toHaveLength(1);
      expect(await drafts.flushDrafts()).toBe(true);
      expect(JSON.parse(files.tree)).toEqual({ workspace_path: '/new' });
      dispose();
    });
  });

  it('keeps the last settings of a file whose list is by now something else', async () => {
    const { drafts, treeFileChanges, dispose } = setUp();
    await settle();
    const wrong = textOf({ repositories: {} });
    treeFileChanges(wrong);
    await settle();
    expect(drafts.refreshErrors().conception).toBe('“repositories” must be a list');
    expect(drafts.parsed()).toEqual({ workspace_path: '/src' });
    expect(drafts.hasUnsaved()).toBe(false);
    void drafts.patchConfig((config) => void (config.workspace_path = '/new'));
    expect(await drafts.flushDrafts()).toBe(false);
    expect(files.tree).toBe(wrong);
    dispose();
  });

  describe('Use default', () => {
    const lookKeys = ['theme', 'uiFonts', 'cardMinWidth'];
    const lookLines = SETTINGS_LINES.filter(({ key }) => lookKeys.includes(key.split('.')[0]));

    it.each(lookLines.map(({ key }) => key))(
      'on %s reaches the running app once saved',
      async (key) => {
        files.global = textOf({
          theme: 'dark',
          uiFonts: Object.fromEntries(
            UI_FONT_CATEGORIES.map((category) => [
              category,
              { family: 'serif', weight: 'bold', size: 'xl' },
            ]),
          ),
          cardMinWidth: {
            code: 900,
            knowledge: 900,
            resources: 900,
            skills: 900,
            deliverables: 900,
          },
        });
        const { drafts, onChangeTheme, onChangeCardMinWidth, onChangeUiFonts, dispose } = setUp();
        await settle();
        drafts.useDefault(lineOf(key));
        expect(await drafts.flushDrafts()).toBe(true);
        expect(pickByDottedPath(JSON.parse(files.global), key)).toBeUndefined();
        const [group, name] = key.split('.');
        if (group === 'theme') expect(onChangeTheme).toHaveBeenLastCalledWith('system');
        if (group === 'uiFonts') {
          expect(onChangeUiFonts.mock.lastCall?.[0]).toMatchObject({
            [name]: { family: 'default', weight: 'default', size: 'default' },
          });
        }
        if (group === 'cardMinWidth') {
          const pane = name as keyof CardMinWidthPrefs;
          expect(onChangeCardMinWidth.mock.lastCall?.[0][pane]).toBe(DEFAULT_CARD_MIN_WIDTH[pane]);
        }
        dispose();
      },
    );

    it('drops the wrong text of its field', async () => {
      const { drafts, type, dispose } = setUp();
      await settle();
      type('wrong');
      drafts.useDefault(lineOf('terminal.shell'));
      expect(drafts.unsavedChanges()).toMatchObject([
        { values: [{ before: '/bin/sh', after: undefined, problem: undefined }] },
      ]);
      await drafts.flushDrafts();
      expect(JSON.parse(files.global)).toEqual({ theme: 'light' });
      dispose();
    });
  });

  it('shows the theme chosen in the top bar during an edit, and keeps it at the save', async () => {
    const { drafts, setTheme, dispose } = setUp();
    await settle();
    void drafts.patchSettings((config) => {
      config.theme = 'dark';
      config.cardMinWidth = { code: 500 };
    });
    files.global = textOf({ theme: 'catppuccin-mocha', terminal: { shell: '/bin/sh' } });
    setTheme('catppuccin-mocha');
    expect(drafts.globalParsed().theme).toBe('catppuccin-mocha');
    expect(drafts.unsavedChanges().map(({ line }) => line.key)).toEqual(['cardMinWidth.code']);
    await drafts.flushDrafts();
    expect(JSON.parse(files.global)).toMatchObject({
      theme: 'catppuccin-mocha',
      cardMinWidth: { code: 500 },
    });
    dispose();
  });

  it('says that a file is deleted until it is back, during an edit too', async () => {
    const { drafts, treeFileChanges, dispose } = setUp();
    await settle();
    const text = files.tree;
    void drafts.patchConfig((config) => void (config.worktrees_path = '/worktrees'));
    files.tree = '';
    expect(await drafts.flushDrafts()).toBe(false);
    expect(drafts.error()).toContain('.condash/settings.json was deleted');
    drafts.discardDrafts();
    treeFileChanges('');
    await settle();
    expect(drafts.refreshErrors().conception).toBe('the file was deleted');
    void drafts.patchConfig((config) => void (config.worktrees_path = '/worktrees'));
    treeFileChanges(text);
    await settle();
    expect(drafts.refreshErrors().conception).toBeUndefined();
    expect(drafts.parsed().worktrees_path).toBe('/worktrees');
    dispose();
  });
});
