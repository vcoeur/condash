/** The two calls of a note that saves itself: what they answer, and what they refuse. */
import { mkdtempSync, promises as fs, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: () => '/tmp/electron-app' },
}));

/** Minimal event shape accepted by `requireMainWindowSender`. */
const trustedEvent = {
  sender: { getType: () => 'window' },
  senderFrame: { url: 'file:///app/dist/index.html', parent: null },
};

let folder: string;
let conception: string;
let note: string;
let handlers: Record<string, (...args: any[]) => Promise<unknown>>;
const call = (channel: string, ...args: unknown[]): Promise<unknown> =>
  handlers[channel](trustedEvent, ...args);

beforeEach(async () => {
  vi.resetModules();
  folder = mkdtempSync(join(tmpdir(), 'condash-note-save-'));
  conception = join(folder, 'conception');
  note = join(conception, 'notes', '01-plan.md');
  await fs.mkdir(join(conception, 'notes'), { recursive: true });
  await fs.writeFile(note, 'one');
  vi.doMock('../user-data-dir', () => ({ userDataDir: () => folder }));
  await fs.writeFile(
    join(folder, 'settings.json'),
    JSON.stringify({ lastConceptionPath: conception, recentConceptionPaths: [] }),
  );
  handlers = {};
  const { ipcMain } = await import('electron');
  (ipcMain.handle as any).mockImplementation(
    (channel: string, handler: (...args: any[]) => Promise<unknown>) => {
      handlers[channel] = handler;
    },
  );
  const { registerProjectsIpc } = await import('./projects');
  registerProjectsIpc();
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

describe('saveNote', () => {
  it('writes over the text it expects, and nothing else', async () => {
    expect(await call('saveNote', note, 'one', 'two')).toBe('saved');
    expect(await fs.readFile(note, 'utf8')).toBe('two');
    expect(await call('saveNote', note, 'one', 'three')).toBe('changed');
    expect(await fs.readFile(note, 'utf8')).toBe('two');
  });

  /** Run something once the new text is on disk beside the note, before it takes its place. */
  const beforeRename = (run: () => Promise<unknown>): void => {
    const { open } = fs;
    vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const file = await open(...args);
      if (String(args[0]).endsWith('.tmp')) {
        const { close } = file;
        file.close = async () => {
          await close.call(file);
          await run();
        };
      }
      return file;
    });
  };

  it('leaves the note to a program that writes it during the save', async () => {
    beforeRename(() => fs.writeFile(note, 'theirs'));
    expect(await call('saveNote', note, 'one', 'two')).toBe('changed');
    expect(await fs.readFile(note, 'utf8')).toBe('theirs');
    expect(await fs.readdir(join(conception, 'notes'))).toEqual(['01-plan.md']);
  });

  it('does not land once it was given up', async () => {
    beforeRename(() => call('giveUpNoteSave', note));
    await expect(call('saveNote', note, 'one', 'two')).rejects.toThrow('given up');
    expect(await fs.readFile(note, 'utf8')).toBe('one');
  });

  it('gives way to a newer text, and not to the same one asked again', async () => {
    let next = 'two';
    const later: Promise<unknown>[] = [];
    beforeRename(async () => {
      if (later.length === 0) later.push(call('saveNote', note, 'one', next));
    });
    expect(await call('saveNote', note, 'one', 'two')).toBe('saved');
    expect(await later[0]).toBe('changed');

    later.length = 0;
    next = 'three';
    await fs.writeFile(note, 'one');
    await expect(call('saveNote', note, 'one', 'two')).rejects.toThrow('given up');
    expect(await later[0]).toBe('saved');
    expect(await fs.readFile(note, 'utf8')).toBe('three');
  });

  it('writes to the target of a symbolic link, and keeps the permissions', async () => {
    const link = join(conception, 'notes', 'link.md');
    await fs.symlink('01-plan.md', link);
    await fs.chmod(note, 0o640);
    expect(await call('saveNote', link, 'one', 'two')).toBe('saved');
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(note, 'utf8')).toBe('two');
    expect((await fs.stat(note)).mode & 0o777).toBe(0o640);

    const outside = join(folder, 'outside.md');
    await fs.writeFile(outside, 'one');
    await fs.symlink(outside, join(conception, 'notes', 'out.md'));
    const refused = call('saveNote', join(conception, 'notes', 'out.md'), 'one', 'two');
    await expect(refused).rejects.toThrow();
    expect(await fs.readFile(outside, 'utf8')).toBe('one');
  });

  it('says that the file is gone, and does not write it again', async () => {
    await fs.rm(note);
    expect(await call('saveNote', note, 'one', 'two')).toBe('missing');
    await fs.rm(join(conception, 'notes'), { recursive: true });
    expect(await call('saveNote', note, 'one', 'two')).toBe('missing');
    await expect(fs.stat(note)).rejects.toThrow('ENOENT');
  });

  it('refuses a file outside the conception, and arguments that are no text', async () => {
    const outside = join(folder, 'outside.md');
    await fs.writeFile(outside, 'one');
    await expect(call('saveNote', outside, 'one', 'two')).rejects.toThrow();
    expect(await fs.readFile(outside, 'utf8')).toBe('one');
    await expect(call('saveNote', note, 'one', 2)).rejects.toThrow();
    await expect(call('saveNote', '', 'one', 'two')).rejects.toThrow();
  });
});

describe('createConflictCopy', () => {
  it('writes beside a note that is gone', async () => {
    await fs.rm(note);
    const copy = (await call('createConflictCopy', note, 'mine')) as string;
    expect(copy).toMatch(/\/notes\/01-plan-conflict-\d{4}-\d\d-\d\d-\d{4}\.md$/);
    expect(await fs.readFile(copy, 'utf8')).toBe('mine');
  });

  it('refuses a folder outside the conception, also through a link', async () => {
    await fs.symlink(folder, join(conception, 'out'));
    for (const path of [join(folder, '01-plan.md'), join(conception, 'out', '01-plan.md')]) {
      await expect(call('createConflictCopy', path, 'mine')).rejects.toThrow();
    }
    expect((await fs.readdir(folder)).sort()).toEqual(['conception', 'settings.json']);
    await expect(call('createConflictCopy', note, null)).rejects.toThrow();
  });
});

describe('keepReplacedText', () => {
  it('writes in the data folder and nothing beside the note, which may be gone', async () => {
    await fs.rm(note);
    const path = (await call('keepReplacedText', note, 'mine')) as string;
    expect(path).toContain(join(folder, 'replaced-notes', '01-plan-'));
    expect(await fs.readFile(path, 'utf8')).toBe('mine');
    expect(await fs.readdir(join(conception, 'notes'))).toEqual([]);
  });

  it('refuses what is no text, and a name that leads elsewhere stays in the folder', async () => {
    await expect(call('keepReplacedText', note, null)).rejects.toThrow();
    await expect(call('keepReplacedText', '', 'mine')).rejects.toThrow();
    const path = (await call('keepReplacedText', '/notes/../..', 'mine')) as string;
    expect(join(path, '..')).toBe(join(folder, 'replaced-notes'));
  });
});
