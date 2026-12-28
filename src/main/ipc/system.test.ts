/**
 * System-IPC trust-boundary tests: `openConception` must refuse to re-point
 * the trust root (the conception of the session) at anything that isn't a conception,
 * and the shell-out verbs `openPath` / `showInFolder` must stay bounded to
 * the workspace roots (with the single settings.json exemption). Handlers
 * are captured off a mocked `ipcMain.handle` — same pattern as projects.test.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface TestGlobals {
  __testConception?: string | null;
  __testSettingsPath?: string;
}
const testGlobals = globalThis as TestGlobals;

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  // `syncPerfLogging` (reached through the conception switch) broadcasts the
  // recording state to every window, so the mock has to answer for the window
  // list even though this suite opens none.
  BrowserWindow: { getAllWindows: () => [] },
  app: {
    getPath: () => '/tmp/electron-app',
    getAppPath: () => '/tmp/electron-app',
    getName: () => 'condash',
    getVersion: () => '0.0.0-test',
    quit: vi.fn(),
  },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() },
  shell: {
    openPath: vi.fn(async () => ''),
    openExternal: vi.fn(async () => undefined),
    showItemInFolder: vi.fn(),
  },
}));

vi.mock('../export-pdf', () => ({
  htmlToPdf: vi.fn(async () => Buffer.from('%PDF-fake')),
}));

vi.mock('../settings', () => ({
  readSettings: vi.fn(async () => ({
    lastConceptionPath: testGlobals.__testConception ?? null,
    recentConceptionPaths: [],
  })),
  setSessionConception: vi.fn((path: string | null) => {
    testGlobals.__testConception = path;
  }),
  updateSettings: vi.fn(async () => undefined),
  prependRecent: vi.fn((list: string[] | undefined, path: string) => [path, ...(list ?? [])]),
  removeRecent: vi.fn((list: string[] | undefined) => list ?? []),
  settingsPath: vi.fn(() => testGlobals.__testSettingsPath ?? '/nonexistent/settings.json'),
}));

vi.mock('../effective-config', () => ({
  resolveConceptionConfigPath: vi.fn(async (p: string) => join(p, '.condash', 'settings.json')),
  getEffectiveConceptionConfig: vi.fn(async () => ({})),
}));

vi.mock('../watcher', () => ({ setWatchedConception: vi.fn(async () => undefined) }));
vi.mock('../repo-watchers', () => ({ disposeRepoWatchers: vi.fn(async () => undefined) }));

let handlers: Record<string, (...args: any[]) => Promise<unknown>>;
let onConceptionPicked: ReturnType<typeof vi.fn>;
let tmp: string;
let conception: string;

/** Minimal event shape accepted by `requireMainWindowSender`. */
const trustedEvent = {
  sender: { getType: () => 'window' },
  senderFrame: { url: 'file:///app/dist/index.html', parent: null },
};

const webviewEvent = {
  sender: { getType: () => 'webview' },
  senderFrame: { url: 'file:///some/file.pdf', parent: null },
};

beforeEach(async () => {
  vi.clearAllMocks();
  handlers = {};
  const { ipcMain } = await import('electron');
  (ipcMain.handle as any).mockImplementation(
    (channel: string, fn: (...args: any[]) => Promise<unknown>) => {
      handlers[channel] = fn;
    },
  );

  tmp = mkdtempSync(join(tmpdir(), 'condash-system-ipc-'));
  conception = join(tmp, 'conception');
  mkdirSync(join(conception, 'projects'), { recursive: true });
  mkdirSync(join(conception, '.condash'), { recursive: true });
  writeFileSync(join(conception, '.condash', 'settings.json'), '{}\n');
  writeFileSync(join(conception, 'note.md'), 'inside\n');
  testGlobals.__testConception = conception;
  testGlobals.__testSettingsPath = join(tmp, 'settings.json');
  writeFileSync(testGlobals.__testSettingsPath, '{}\n');

  onConceptionPicked = vi.fn();
  const { registerSystemIpc } = await import('./system');
  registerSystemIpc({ onConceptionPicked });
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  delete testGlobals.__testConception;
  delete testGlobals.__testSettingsPath;
});

describe('openConception', () => {
  it('rejects a filesystem root', async () => {
    await expect(handlers.openConception(trustedEvent, '/')).rejects.toThrow(
      /refusing a filesystem root/,
    );
  });

  it('rejects a non-existent path', async () => {
    await expect(handlers.openConception(trustedEvent, join(tmp, 'nope'))).rejects.toThrow(
      /does not resolve/,
    );
  });

  it('rejects an existing directory without conception markers', async () => {
    const plain = join(tmp, 'plain');
    mkdirSync(plain);
    await expect(handlers.openConception(trustedEvent, plain)).rejects.toThrow(
      /does not look like a conception/,
    );
  });

  it('rejects an empty path', async () => {
    await expect(handlers.openConception(trustedEvent, '')).rejects.toThrow(
      /expected a non-empty string/,
    );
  });

  it('rejects an untrusted (webview) sender before doing any work', async () => {
    await expect(handlers.openConception(webviewEvent, conception)).rejects.toThrow(
      /not an app window/,
    );
    expect(onConceptionPicked).not.toHaveBeenCalled();
  });

  it('accepts a directory carrying the conception markers and switches to it', async () => {
    const { path: picked } = (await handlers.openConception(trustedEvent, conception)) as {
      path: string;
    };
    expect(picked).toBe((await fs.realpath(conception)).split('\\').join('/'));
    const { updateSettings } = await import('../settings');
    expect(updateSettings).toHaveBeenCalled();
    const { setWatchedConception } = await import('../watcher');
    expect(setWatchedConception).toHaveBeenCalledWith(picked, { isAnother: true });
    expect(onConceptionPicked).toHaveBeenCalledWith(picked);
  });

  it('accepts a directory with only a legacy condash.json marker', async () => {
    const legacy = join(tmp, 'legacy');
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'condash.json'), '{}\n');
    await expect(handlers.openConception(trustedEvent, legacy)).resolves.toBeTruthy();
  });
});

describe('the conception already open', () => {
  const pick = async (path: string): Promise<unknown> => {
    const { dialog } = await import('electron');
    (dialog.showOpenDialog as any).mockResolvedValue({ canceled: false, filePaths: [path] });
    return handlers.pickConceptionPath(trustedEvent);
  };
  const open = (path: string): Promise<unknown> => handlers.openConception(trustedEvent, path);
  const isOpen = (path: string): Promise<unknown> => handlers.isConceptionOpen(trustedEvent, path);
  let link: string;
  let other: string;

  beforeEach(async () => {
    link = join(tmp, 'link');
    symlinkSync(conception, link);
    other = join(tmp, 'other');
    mkdirSync(join(other, 'projects'), { recursive: true });
    await open(other);
    expect(await pick(link)).toEqual({ path: link, isAnother: true });
  });

  it('is known by any spelling, and keeps the one it was opened under', async () => {
    const same = { path: link, isAnother: false };
    for (const path of [link, conception, `${link}/`, `${conception}/projects/..`]) {
      expect(await isOpen(path)).toBe(true);
      expect(await open(path)).toEqual(same);
    }
    expect(await pick(conception)).toEqual(same);
    expect(await isOpen(tmp)).toBe(false);
    expect(await isOpen(join(tmp, 'missing'))).toBe(false);
  });

  it('is another one once its link leads elsewhere, under another path', async () => {
    rmSync(link);
    symlinkSync(other, link);
    expect(await isOpen(link)).toBe(false);
    expect(await isOpen(conception)).toBe(false);
    expect(await pick(link)).toEqual({ path: await fs.realpath(other), isAnother: true });
  });

  it('is another one once a folder took the place of its link, under the same path', async () => {
    rmSync(link);
    mkdirSync(join(link, 'projects'), { recursive: true });
    expect(await isOpen(link)).toBe(false);
    expect(await open(link)).toEqual({ path: await fs.realpath(link), isAnother: true });
    expect(await isOpen(link)).toBe(true);
    const { setWatchedConception } = await import('../watcher');
    expect(setWatchedConception).toHaveBeenLastCalledWith(link, { isAnother: true });
  });

  it('stays the one of the session when the settings cannot be written', async () => {
    const { updateSettings } = await import('../settings');
    (updateSettings as any).mockRejectedValueOnce(new Error('disk full'));
    await expect(open(other)).rejects.toThrow('disk full');
    expect(await isOpen(link)).toBe(true);
    expect(await handlers.getConceptionPath(trustedEvent)).toBe(link);
  });

  it('is not told to a webview', () => {
    expect(() => handlers.isConceptionOpen(webviewEvent, link)).toThrow(/not an app window/);
  });
});

describe('a page reloaded while a switch is under way', () => {
  let other: string;
  const inUse = (): Promise<unknown> => handlers.getConceptionPath(trustedEvent);

  beforeEach(async () => {
    other = join(tmp, 'other');
    mkdirSync(join(other, 'projects'), { recursive: true });
    await handlers.openConception(trustedEvent, conception);
    vi.clearAllMocks();
  });

  it('gives up a folder chosen in the picker of the page before', async () => {
    const { startPage } = await import('../open-conception');
    const { dialog } = await import('electron');
    let choose!: (answer: unknown) => void;
    (dialog.showOpenDialog as any).mockReturnValue(new Promise((resolve) => (choose = resolve)));
    const picked = handlers.pickConceptionPath(trustedEvent);
    await startPage();
    choose({ canceled: false, filePaths: [other] });
    expect(await picked).toBeNull();
    expect(await inUse()).toBe(conception);
    expect(onConceptionPicked).not.toHaveBeenCalled();
    await expect(handlers.initConception(trustedEvent, other)).rejects.toThrow();
  });

  it('waits for a switch that has started, and starts on its conception', async () => {
    const { startPage } = await import('../open-conception');
    const { updateSettings } = await import('../settings');
    let write!: () => void;
    (updateSettings as any).mockReturnValueOnce(new Promise<void>((resolve) => (write = resolve)));
    const opened = handlers.openConception(trustedEvent, other);
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalled());
    let seen: unknown;
    const started = startPage().then(async () => (seen = await inUse()));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toBeUndefined();
    write();
    await Promise.all([opened, started]);
    expect(seen).toBe(other);
  });

  it('starts after a switch that fails, and lets the next one go', async () => {
    const { startPage } = await import('../open-conception');
    const { updateSettings } = await import('../settings');
    (updateSettings as any).mockRejectedValueOnce(new Error('disk full'));
    await expect(handlers.openConception(trustedEvent, other)).rejects.toThrow('disk full');
    await startPage();
    expect(await inUse()).toBe(conception);
    await handlers.openConception(trustedEvent, other);
    expect(await inUse()).toBe(other);
  });
});

describe('CONDASH_CONCEPTION_PATH for the processes started later', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('follows a switch when it is set', async () => {
    vi.stubEnv('CONDASH_CONCEPTION_PATH', '/start/tree');
    await handlers.openConception(trustedEvent, conception);
    expect(process.env.CONDASH_CONCEPTION_PATH).toBe(conception);
  });

  it('is not added when it is not set', async () => {
    vi.stubEnv('CONDASH_CONCEPTION_PATH', undefined);
    await handlers.openConception(trustedEvent, conception);
    expect('CONDASH_CONCEPTION_PATH' in process.env).toBe(false);
  });
});

describe('openPath', () => {
  it('rejects URL-shaped targets', async () => {
    await expect(handlers.openPath(trustedEvent, 'https://example.com/x')).rejects.toThrow(
      /must be a path, not a URL/,
    );
  });

  it('takes a Windows drive for a path, not for a URL', async () => {
    await expect(handlers.openPath(trustedEvent, 'C:\\missing\\a.ts')).rejects.not.toThrow(
      /not a URL/,
    );
  });

  it('rejects paths outside the workspace roots', async () => {
    const outside = join(tmp, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    await expect(handlers.openPath(trustedEvent, join(outside, 'secret.txt'))).rejects.toThrow(
      /outside the workspace/,
    );
  });

  it('opens a file under the conception', async () => {
    await handlers.openPath(trustedEvent, join(conception, 'note.md'));
    const { shell } = await import('electron');
    expect(shell.openPath).toHaveBeenCalledWith(await fs.realpath(join(conception, 'note.md')));
  });

  it('allows the per-machine settings.json by exact match', async () => {
    await handlers.openPath(trustedEvent, testGlobals.__testSettingsPath as string);
    const { shell } = await import('electron');
    expect(shell.openPath).toHaveBeenCalledWith(
      await fs.realpath(testGlobals.__testSettingsPath as string),
    );
  });
});

describe('exportNotePdf', () => {
  it('returns null without printing when the save dialog is cancelled', async () => {
    const { dialog } = await import('electron');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: true });
    const result = await handlers.exportNotePdf(trustedEvent, '/c/note.md', '<html></html>');
    expect(result).toBeNull();
    const { htmlToPdf } = await import('../export-pdf');
    expect(htmlToPdf).not.toHaveBeenCalled();
  });

  it('prints and writes the PDF to the picked path', async () => {
    const target = join(tmp, 'out.pdf');
    const { dialog } = await import('electron');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: false, filePath: target });
    const result = await handlers.exportNotePdf(trustedEvent, '/c/note.md', '<html></html>');
    expect(result).toBe(target.split('\\').join('/'));
    expect(await fs.readFile(target, 'utf8')).toBe('%PDF-fake');
    // The dialog defaults to <note-name>.pdf next to the source note.
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: '/c/note.pdf' }),
    );
  });

  it('rejects an oversized document before opening the dialog', async () => {
    const huge = 'x'.repeat(8 * 1024 * 1024 + 1);
    await expect(handlers.exportNotePdf(trustedEvent, '/c/note.md', huge)).rejects.toThrow(
      /size cap/,
    );
    const { dialog } = await import('electron');
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });

  it('rejects empty arguments', async () => {
    await expect(handlers.exportNotePdf(trustedEvent, '', '<html></html>')).rejects.toThrow(
      /expected a non-empty string/,
    );
    await expect(handlers.exportNotePdf(trustedEvent, '/c/note.md', '')).rejects.toThrow(
      /expected a non-empty string/,
    );
  });

  it('rejects an untrusted (webview) sender', async () => {
    await expect(
      handlers.exportNotePdf(webviewEvent, '/c/note.md', '<html></html>'),
    ).rejects.toThrow(/not an app window/);
  });
});

describe('exportNoteHtml', () => {
  const NOTE = '/c/01-a.note.html';

  it('writes the file to the picked path, and reports the missing images', async () => {
    const { dialog } = await import('electron');
    const target = join(tmp, 'a.html');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: false, filePath: target });
    (dialog.showMessageBox as any).mockResolvedValue({ response: 0 });
    const result = await handlers.exportNoteHtml(trustedEvent, NOTE, '<html></html>', ['/c/b.png']);
    expect(result).toBe(target);
    expect(await fs.readFile(target, 'utf8')).toBe('<html></html>');
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: '/c/01-a.html' }),
    );
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.stringContaining('/c/b.png') }),
    );
  });

  it('returns null when the dialog is cancelled', async () => {
    const { dialog } = await import('electron');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: true });
    expect(await handlers.exportNoteHtml(trustedEvent, NOTE, '<html></html>', [])).toBeNull();
  });

  it('never writes over a note, reached by its name or through a link', async () => {
    const { dialog } = await import('electron');
    const note = join(tmp, '01-a.note.html');
    const link = join(tmp, 'link.html');
    await fs.writeFile(note, 'note');
    await fs.symlink(note, link);
    for (const filePath of [note, link]) {
      (dialog.showSaveDialog as any).mockResolvedValue({ canceled: false, filePath });
      await expect(
        handlers.exportNoteHtml(trustedEvent, NOTE, '<html></html>', []),
      ).rejects.toThrow(/cannot replace a note/);
    }
    expect(await fs.readFile(note, 'utf8')).toBe('note');
  });

  it('replaces a hard link to a note, and leaves the note', async () => {
    const { dialog } = await import('electron');
    const note = join(tmp, '01-a.note.html');
    const target = join(tmp, 'a.html');
    await fs.writeFile(note, 'note');
    await fs.link(note, target);
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: false, filePath: target });
    await handlers.exportNoteHtml(trustedEvent, NOTE, '<html></html>', []);
    expect(await fs.readFile(note, 'utf8')).toBe('note');
    expect(await fs.readFile(target, 'utf8')).toBe('<html></html>');
  });

  it('never gives an image that is too large, whatever room the renderer asks for', async () => {
    const image = join(conception, 'large.png');
    await fs.writeFile(image, '');
    await fs.truncate(image, 23_000_000);
    // Should the limit fail, the test must not read all of it.
    const readFile = vi.spyOn(fs, 'readFile').mockResolvedValue('');
    expect(await handlers.readNoteImage(trustedEvent, image, Number.MAX_SAFE_INTEGER)).toEqual({
      problem: 'too-large',
    });
    readFile.mockRestore();
    for (const room of [undefined, NaN, Infinity]) {
      await expect(handlers.readNoteImage(trustedEvent, image, room)).rejects.toThrow('a number');
    }
  });

  it('rejects malformed arguments and an untrusted sender', async () => {
    await expect(handlers.exportNoteHtml(trustedEvent, NOTE, '', [])).rejects.toThrow();
    await expect(handlers.exportNoteHtml(trustedEvent, NOTE, '<p>', 'x')).rejects.toThrow();
    await expect(handlers.exportNoteHtml(webviewEvent, NOTE, '<p>', [])).rejects.toThrow();
    await expect(handlers.readNoteImage(webviewEvent, '/c/a.png')).rejects.toThrow();
  });
});

describe('exportProjectHtml', () => {
  const README = '/c/projects/2026-01/2026-01-02-plan/README.md';

  it('writes the file to the picked path, named after the project', async () => {
    const { dialog } = await import('electron');
    const target = join(tmp, 'plan.html');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: false, filePath: target });
    expect(await handlers.exportProjectHtml(trustedEvent, README, '<html></html>')).toBe(target);
    expect(await fs.readFile(target, 'utf8')).toBe('<html></html>');
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: '/c/projects/2026-01/2026-01-02-plan/2026-01-02-plan.html',
      }),
    );
  });

  it('returns null when the dialog is cancelled, and never writes over a note', async () => {
    const { dialog } = await import('electron');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: true });
    expect(await handlers.exportProjectHtml(trustedEvent, README, '<p>')).toBeNull();
    const note = join(tmp, '01-a.note.html');
    await fs.writeFile(note, 'note');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: false, filePath: note });
    await expect(handlers.exportProjectHtml(trustedEvent, README, '<p>')).rejects.toThrow(
      /cannot replace a note/,
    );
    expect(await fs.readFile(note, 'utf8')).toBe('note');
  });

  it('rejects malformed arguments and an untrusted sender', async () => {
    await expect(handlers.exportProjectHtml(trustedEvent, README, '')).rejects.toThrow();
    await expect(handlers.exportProjectHtml(trustedEvent, '', '<p>')).rejects.toThrow();
    await expect(handlers.exportProjectHtml(webviewEvent, README, '<p>')).rejects.toThrow();
  });
});

describe('saveSvg', () => {
  it('returns null without writing when the save dialog is cancelled', async () => {
    const { dialog } = await import('electron');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: true });
    const result = await handlers.saveSvg(trustedEvent, '/c/note-svg-1.svg', '<svg></svg>');
    expect(result).toBeNull();
  });

  it('writes the markup verbatim to the picked path, seeding the dialog with defaultPath', async () => {
    const target = join(tmp, 'diagram.svg');
    const { dialog } = await import('electron');
    (dialog.showSaveDialog as any).mockResolvedValue({ canceled: false, filePath: target });
    const result = await handlers.saveSvg(trustedEvent, '/c/note-svg-1.svg', '<svg>x</svg>');
    expect(result).toBe(target.split('\\').join('/'));
    expect(await fs.readFile(target, 'utf8')).toBe('<svg>x</svg>');
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: '/c/note-svg-1.svg' }),
    );
  });

  it('rejects an oversized diagram before opening the dialog', async () => {
    const huge = 'x'.repeat(8 * 1024 * 1024 + 1);
    await expect(handlers.saveSvg(trustedEvent, '/c/d.svg', huge)).rejects.toThrow(/size cap/);
    const { dialog } = await import('electron');
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });

  it('rejects empty arguments and an untrusted sender', async () => {
    await expect(handlers.saveSvg(trustedEvent, '', '<svg/>')).rejects.toThrow(
      /expected a non-empty string/,
    );
    await expect(handlers.saveSvg(trustedEvent, '/c/d.svg', '')).rejects.toThrow(
      /expected a non-empty string/,
    );
    await expect(handlers.saveSvg(webviewEvent, '/c/d.svg', '<svg/>')).rejects.toThrow(
      /not an app window/,
    );
  });
});

describe('showInFolder', () => {
  it('rejects paths outside the workspace roots', async () => {
    await expect(handlers.showInFolder(trustedEvent, '/etc/passwd')).rejects.toThrow(
      /outside the workspace/,
    );
  });

  it('reveals a file under the conception', async () => {
    await handlers.showInFolder(trustedEvent, join(conception, 'note.md'));
    const { shell } = await import('electron');
    expect(shell.showItemInFolder).toHaveBeenCalledWith(
      await fs.realpath(join(conception, 'note.md')),
    );
  });
});
