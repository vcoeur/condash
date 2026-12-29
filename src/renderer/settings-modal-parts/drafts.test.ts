import { createRoot, createSignal } from 'solid-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import type { Theme, TreeEvent } from '@shared/types';
import type { TextField } from './data';
import { createSettingsDrafts } from './drafts';

const TREE_FILE = '/tree/.condash/settings.json';
const files = { global: '', tree: '' };
let focusWindow: () => void = () => undefined;
/** Holds the writes until it is called. */
let endWrites: (() => void) | null = null;

const textOf = (config: unknown): string => JSON.stringify(config, null, 2) + '\n';
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

async function write(file: 'global' | 'tree', expected: string, next: string): Promise<string> {
  if (writesAreHeld) await new Promise<void>((resolve) => (endWrites = resolve));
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
  vi.stubGlobal('window', {
    condash: {
      getConceptionConfigPath: async () => TREE_FILE,
      getGlobalSettingsRaw: async () => files.global,
      readNote: async () => files.tree,
      writeGlobalSettings: (expected: string, next: string) => write('global', expected, next),
      writeNote: (_path: string, expected: string, next: string) => write('tree', expected, next),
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
    const onChangeTheme = vi.fn<(theme: Theme) => void>();
    const drafts = createSettingsDrafts({
      conceptionPath: '/tree',
      get treeEvents() {
        return treeEvents();
      },
      theme: 'light',
      onChangeTheme,
      onChangeCardMinWidth: vi.fn(),
      onChangeUiFonts: vi.fn(),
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
    const treeFileChanges = (text: string): void => {
      files.tree = text;
      setTreeEvents([{ kind: 'unknown' }]);
    };
    return { drafts, shell, type, treeFileChanges, onChangeTheme, dispose };
  });
}

describe('createSettingsDrafts', () => {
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
});
