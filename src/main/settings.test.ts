/**
 * Unit tests for the settings.json read/write layer: the session-only
 * `CONDASH_CONCEPTION_PATH` override and the conception of the running app
 * (neither must ever persist to disk),
 * the read-path legacy migration, and what a broken file does to reads and writes.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

let tmp: string;
let settingsFile: string;
let savedEnvOverride: string | undefined;

async function loadSettingsModule(): Promise<typeof import('./settings')> {
  return import('./settings');
}

beforeEach(() => {
  vi.resetModules();
  tmp = mkdtempSync(join(tmpdir(), 'condash-settings-'));
  settingsFile = join(tmp, 'settings.json');
  const isolatedTmp = tmp;
  vi.doMock('./user-data-dir', () => ({ userDataDir: () => isolatedTmp }));
  savedEnvOverride = process.env.CONDASH_CONCEPTION_PATH;
  delete process.env.CONDASH_CONCEPTION_PATH;
});

afterEach(async () => {
  const { drainSettingsQueue } = await loadSettingsModule();
  await drainSettingsQueue();
  if (savedEnvOverride === undefined) delete process.env.CONDASH_CONCEPTION_PATH;
  else process.env.CONDASH_CONCEPTION_PATH = savedEnvOverride;
  rmSync(tmp, { recursive: true, force: true });
  vi.doUnmock('./user-data-dir');
});

describe('CONDASH_CONCEPTION_PATH override', () => {
  it('overlays lastConceptionPath on read', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ lastConceptionPath: '/real/tree' }));
    process.env.CONDASH_CONCEPTION_PATH = '/scratch/tree';
    const { readSettings } = await loadSettingsModule();
    expect((await readSettings()).lastConceptionPath).toBe('/scratch/tree');
  });

  it('is never persisted by a settings mutation', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ lastConceptionPath: '/real/tree' }));
    process.env.CONDASH_CONCEPTION_PATH = '/scratch/tree';
    const { updateSettings } = await loadSettingsModule();
    await updateSettings((cur) => ({ ...cur, theme: 'dark' }));
    const onDisk = JSON.parse(await fs.readFile(settingsFile, 'utf8')) as Record<string, unknown>;
    expect(onDisk.theme).toBe('dark');
    expect(onDisk.lastConceptionPath).toBe('/real/tree');
  });

  it('an explicit mutation of lastConceptionPath still persists', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ lastConceptionPath: '/real/tree' }));
    process.env.CONDASH_CONCEPTION_PATH = '/scratch/tree';
    const { updateSettings } = await loadSettingsModule();
    await updateSettings((cur) => ({ ...cur, lastConceptionPath: '/picked/tree' }));
    const onDisk = JSON.parse(await fs.readFile(settingsFile, 'utf8')) as Record<string, unknown>;
    expect(onDisk.lastConceptionPath).toBe('/picked/tree');
  });
});

describe('the conception of the session', () => {
  const lastOnDisk = async (): Promise<unknown> =>
    JSON.parse(await fs.readFile(settingsFile, 'utf8')).lastConceptionPath;
  const writeLast = (path: string): Promise<void> =>
    fs.writeFile(settingsFile, JSON.stringify({ lastConceptionPath: path, theme: 'dark' }));

  it('is what is read, whatever the variable and the file say', async () => {
    await writeLast('/file/tree');
    process.env.CONDASH_CONCEPTION_PATH = '/scratch/tree';
    const { readSettings, setSessionConception } = await loadSettingsModule();
    setSessionConception('/session/tree');
    expect((await readSettings()).lastConceptionPath).toBe('/session/tree');
    await writeLast('/edited/other-tree');
    expect(await readSettings()).toMatchObject({
      lastConceptionPath: '/session/tree',
      theme: 'dark',
    });
    await fs.rm(settingsFile);
    expect((await readSettings()).lastConceptionPath).toBe('/session/tree');
  });

  it('can be none, and the file does not bring one in', async () => {
    const { readSettings, setSessionConception } = await loadSettingsModule();
    setSessionConception(null);
    await writeLast('/edited/tree');
    expect((await readSettings()).lastConceptionPath).toBeNull();
  });

  it('is never written by a mutation, which keeps a hand edit of the file', async () => {
    await writeLast('/file/tree');
    process.env.CONDASH_CONCEPTION_PATH = '/scratch/tree';
    const { mutateSettingsJson, readSettings, setSessionConception, updateSettings } =
      await loadSettingsModule();
    setSessionConception('/scratch/tree');
    await readSettings();
    await writeLast('/edited/other-tree');
    await updateSettings((cur) => ({ ...cur, theme: 'light' }));
    expect(await lastOnDisk()).toBe('/edited/other-tree');
    await mutateSettingsJson((current) => {
      current.theme = 'dark';
    });
    expect(await lastOnDisk()).toBe('/edited/other-tree');
  });
});

describe('read-path legacy migration', () => {
  it('re-maps a prototype-era layout to the rail navigation defaults', async () => {
    await fs.writeFile(
      settingsFile,
      JSON.stringify({
        layout: {
          projects: false,
          leftView: 'projects',
          working: null,
          terminal: true,
          projectsSplit: 0.32,
        },
      }),
    );
    const { readSettings } = await loadSettingsModule();
    const settings = await readSettings();
    expect(settings.layout?.projects).toBe(false);
    expect(settings.layout?.working).toBe('code');
  });

  it.each(['knowledge', 'resources', 'skills', 'diagnostics'])(
    'keeps working: %s persisted (the rail re-map widened the union)',
    async (leftView) => {
      await fs.writeFile(
        settingsFile,
        JSON.stringify({
          layout: {
            projects: true,
            working: leftView,
            terminal: true,
            projectsSplit: 0.32,
          },
        }),
      );
      const { readSettings } = await loadSettingsModule();
      expect((await readSettings()).layout?.working).toBe(leftView);
    },
  );
});

describe('a settings.json with the removed `dashboard` block', () => {
  it('loads without it, and the next save removes it from the file', async () => {
    await fs.writeFile(
      settingsFile,
      JSON.stringify({ theme: 'dark', dashboard: { enabled: true, apiKey: 'sk-fixture' } }),
    );
    const { readSettings, updateSettings } = await loadSettingsModule();
    const settings = await readSettings();
    expect(settings.theme).toBe('dark');
    expect('dashboard' in settings).toBe(false);

    await updateSettings((cur) => ({ ...cur, welcome: { dismissed: true } }));
    const onDisk = await fs.readFile(settingsFile, 'utf8');
    expect(JSON.parse(onDisk)).toMatchObject({ theme: 'dark', welcome: { dismissed: true } });
    expect(onDisk).not.toContain('dashboard');
    expect(onDisk).not.toContain('sk-fixture');
  });
});

describe('a settings.json with the removed `voice` block', () => {
  const voice = {
    enabled: true,
    openrouterApiKey: 'sk-or-fixture',
    mistralApiKey: 'mistral-fixture',
    sttModel: 'mistralai/voxtral-mini-transcribe',
    ttsModel: 'mistralai/voxtral-mini-tts-2603',
    ttsVoice: 'en_paul_neutral',
    mistralVoiceId: 'saved-fixture',
    streaming: false,
    contextBias: ['condash', 'worktree'],
    pptShortcut: 'Ctrl+Shift+D',
  };
  const others = { theme: 'dark', terminal: { shell: '/bin/zsh' }, pdf_viewer: ['viewer'] };

  it('loads without it, and any save removes it and its keys, and nothing else', async () => {
    const { readSettings, updateSettings } = await loadSettingsModule();
    const { writeNote } = await import('./write-config');
    const before = JSON.stringify({ ...others, voice });
    for (const save of [
      () => updateSettings((cur) => ({ ...cur, welcome: { dismissed: true } })),
      // The Settings window sends back the block it read.
      () => writeNote(settingsFile, before, JSON.stringify({ ...others, voice, welcome: {} })),
    ]) {
      await fs.writeFile(settingsFile, before);
      const settings = await readSettings();
      expect(settings).toMatchObject(others);
      expect('voice' in settings).toBe(false);

      await save();
      const onDisk = await fs.readFile(settingsFile, 'utf8');
      expect(JSON.parse(onDisk)).toMatchObject(others);
      expect(onDisk).not.toMatch(/voice|fixture/);
    }
  });

  it('names no key when another setting refuses the save', async () => {
    await loadSettingsModule();
    const { writeNote } = await import('./write-config');
    const before = JSON.stringify({ voice });
    await fs.writeFile(settingsFile, before);
    const error = await writeNote(
      settingsFile,
      before,
      JSON.stringify({ voice, theme: 'none' }),
    ).catch((err: unknown) => err);
    expect(String(error)).toContain('theme');
    expect(inspect(error, { showHidden: true })).not.toContain('fixture');
  });
});

describe('a settings.json from a version with the Automations pane', () => {
  it('loads on the default pane, and the next save removes only the Automations keys', async () => {
    const layout = { projects: true, working: 'automations', terminal: false, projectsSplit: 0.45 };
    await fs.writeFile(
      settingsFile,
      JSON.stringify({
        theme: 'dark',
        layout,
        cardMinWidth: { tasks: 400, code: 420 },
        taskConfig: { review: { schedule: '5m' } },
      }),
    );
    const { readSettings, updateSettings } = await loadSettingsModule();
    const settings = await readSettings();
    expect(settings.layout).toEqual({ ...layout, working: 'code' });
    expect(settings.cardMinWidth).toEqual({ code: 420 });
    expect('taskConfig' in settings).toBe(false);

    await updateSettings((cur) => ({ ...cur, welcome: { dismissed: true } }));
    expect(JSON.parse(await fs.readFile(settingsFile, 'utf8'))).toMatchObject({
      theme: 'dark',
      layout: { ...layout, working: 'code' },
      cardMinWidth: { code: 420 },
      welcome: { dismissed: true },
    });
    expect(await fs.readFile(settingsFile, 'utf8')).not.toMatch(/taskConfig|tasks|automations/);
  });
});

describe('a settings.json from a version with the Logs pane', () => {
  const layout = { projects: true, working: 'logs', terminal: true, projectsSplit: 0.45 };
  const logging = {
    enabled: true,
    retentionDays: 30,
    maxDirMb: 2000,
    scrollback: 10000,
    markerIntervalSec: 60,
  };
  const others = { theme: 'dark', pdf_viewer: ['viewer'] };

  it('loads on the default pane, and any save removes only the Logs keys', async () => {
    const { readSettings, updateSettings } = await loadSettingsModule();
    const { writeNote } = await import('./write-config');
    const old = {
      ...others,
      layout,
      cardMinWidth: { logs: 420, code: 700 },
      terminal: { shell: '/bin/zsh', logging },
    };
    const before = JSON.stringify(old);
    const kept = {
      ...others,
      layout: { ...layout, working: 'code' },
      cardMinWidth: { code: 700 },
      terminal: { shell: '/bin/zsh' },
    };
    for (const save of [
      () => updateSettings((cur) => ({ ...cur, welcome: { dismissed: true } })),
      // The Settings window sends back the block it read.
      () => writeNote(settingsFile, before, JSON.stringify({ ...old, welcome: {} })),
    ]) {
      await fs.writeFile(settingsFile, before);
      expect(await readSettings()).toMatchObject(kept);

      await save();
      const onDisk = await fs.readFile(settingsFile, 'utf8');
      expect(JSON.parse(onDisk)).toMatchObject(kept);
      expect(onDisk).not.toMatch(/logs|logging/);
    }
  });

  it('loads and saves when the recording was the only terminal setting', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ ...others, terminal: { logging } }));
    const { readSettings, updateSettings } = await loadSettingsModule();
    expect((await readSettings()).terminal).toEqual({});

    await updateSettings((cur) => ({ ...cur, welcome: { dismissed: true } }));
    const onDisk = await fs.readFile(settingsFile, 'utf8');
    expect(JSON.parse(onDisk)).toMatchObject({ ...others, welcome: { dismissed: true } });
    expect(onDisk).not.toContain('logging');
  });
});

describe('a broken settings.json', () => {
  const BROKEN = [
    ['with a JSON mistake', '{ "theme": "dark", '],
    ['empty, as an editor leaves it before it writes', ''],
    ['whose root is null', 'null'],
    ['whose root is a number', '5'],
    ['whose root is an array', '[]'],
  ];
  let stderr: MockInstance<typeof process.stderr.write>;
  const reports = (): string[] =>
    stderr.mock.calls.map(([line]) => String(line)).filter((line) => /broken/.test(line));
  const expectOnly = async (content: string): Promise<void> => {
    expect(await fs.readdir(tmp)).toEqual(['settings.json']);
    expect(await fs.readFile(settingsFile, 'utf8')).toBe(content);
  };

  beforeEach(() => {
    stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  });
  afterEach(() => stderr.mockRestore());

  describe.each(BROKEN)('%s', (_name, broken) => {
    it('is left as it is by reads, which give the defaults when none went well', async () => {
      await fs.writeFile(settingsFile, broken);
      const { readSettings, DEFAULT_LAYOUT } = await loadSettingsModule();
      for (let i = 0; i < 2; i++) {
        expect(await readSettings()).toMatchObject({
          lastConceptionPath: null,
          recentConceptionPaths: [],
          theme: 'system',
          layout: DEFAULT_LAYOUT,
        });
      }
      await expectOnly(broken);
    });

    it('gives the last settings read well, and its own once repaired', async () => {
      await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark' }));
      const { readSettings } = await loadSettingsModule();
      const { getEffectiveConceptionConfig } = await import('./effective-config');
      await readSettings();
      await fs.writeFile(settingsFile, broken);
      expect((await readSettings()).theme).toBe('dark');
      expect((await getEffectiveConceptionConfig(join(tmp, 'tree'))).theme).toBe('dark');
      await expectOnly(broken);
      await fs.writeFile(settingsFile, JSON.stringify({ theme: 'light' }));
      expect((await readSettings()).theme).toBe('light');
      expect((await getEffectiveConceptionConfig(join(tmp, 'tree'))).theme).toBe('light');
    });

    it('refuses every write, naming the file, and accepts them once repaired', async () => {
      await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark' }));
      const { mutateSettingsJson, readSettings, updateSettings } = await loadSettingsModule();
      const { writeNote } = await import('./write-config');
      const { partitionSettingsScopes } = await import('./scope-partition-migrate');
      await readSettings();
      await fs.writeFile(settingsFile, broken);
      // The memo now holds the last settings read well: no write may start from it.
      await readSettings();
      const mutator = vi.fn((cur) => cur);
      for (const write of [
        () => updateSettings(mutator),
        () => mutateSettingsJson(mutator),
        () => writeNote(settingsFile, broken, '{}'),
        () => partitionSettingsScopes(join(tmp, 'tree')),
      ]) {
        await expect(write()).rejects.toThrow(settingsFile);
      }
      expect(mutator).not.toHaveBeenCalled();
      await expectOnly(broken);

      await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark', pdf_viewer: ['viewer'] }));
      await updateSettings((cur) => ({ ...cur, theme: 'light' }));
      expect(JSON.parse(await fs.readFile(settingsFile, 'utf8'))).toMatchObject({
        theme: 'light',
        pdf_viewer: ['viewer'],
      });
    });

    it('is set aside at the start of the app, which can then save', async () => {
      await fs.writeFile(settingsFile, broken);
      const { readSettings, setBrokenSettingsAside, updateSettings } = await loadSettingsModule();
      await setBrokenSettingsAside();
      const [aside, ...others] = await fs.readdir(tmp);
      expect(others).toEqual([]);
      expect(aside).toMatch(/^settings\.json\.corrupt-\d+$/);
      expect(await fs.readFile(join(tmp, aside), 'utf8')).toBe(broken);
      expect((await readSettings()).theme).toBe('system');
      await updateSettings((cur) => ({ ...cur, theme: 'light' }));
      expect(JSON.parse(await fs.readFile(settingsFile, 'utf8')).theme).toBe('light');
    });
  });

  it.each([
    ['far from the mistake', '{ "voice": { "openrouterApiKey": "sk-fake" }, oops'],
    ['at the mistake', '{ "voice": { "openrouterApiKey": sk-fake } }'],
  ])('shows no key it holds, %s', async (_name, broken) => {
    const { mutateSettingsJson, readSettings, updateSettings } = await loadSettingsModule();
    const { writeNote } = await import('./write-config');
    await fs.writeFile(settingsFile, broken);
    await readSettings();
    for (const write of [
      () => updateSettings((cur) => cur),
      () => mutateSettingsJson(() => undefined),
      () => writeNote(settingsFile, broken, '{}'),
    ]) {
      const error = await write().catch((err: unknown) => err);
      expect(String(error)).toContain(settingsFile);
      expect(inspect(error, { showHidden: true })).not.toMatch(/sk-|fake/);
    }
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).not.toMatch(/sk-|fake/);
  });

  it('gives the settings that condash wrote last', async () => {
    const { mutateSettingsJson, readSettings, updateSettings } = await loadSettingsModule();
    const { writeNote } = await import('./write-config');
    const { partitionSettingsScopes } = await import('./scope-partition-migrate');
    const good = '{"theme":"light"}';
    for (const write of [
      () => updateSettings((cur) => ({ ...cur, theme: 'dark' })),
      () => mutateSettingsJson((cur) => void (cur.theme = 'dark')),
      () => writeNote(settingsFile, good, '{"theme":"dark"}'),
    ]) {
      await fs.writeFile(settingsFile, good);
      await readSettings();
      await write();
      await fs.writeFile(settingsFile, '{ oops');
      expect((await readSettings()).theme).toBe('dark');
    }
    // The migrator moves the key of a conception out of the file.
    await fs.writeFile(settingsFile, '{"theme":"light","workspace_path":"/tmp/workspace"}');
    await partitionSettingsScopes(join(tmp, 'tree'));
    await fs.writeFile(settingsFile, '{ oops');
    expect(await readSettings()).not.toHaveProperty('workspace_path');
  });

  it('gives the defaults when the file was deleted before', async () => {
    const { readSettings, readSettingsText } = await loadSettingsModule();
    const { getEffectiveConceptionConfig } = await import('./effective-config');
    for (const read of [
      readSettings,
      readSettingsText,
      () => getEffectiveConceptionConfig(join(tmp, 'tree')),
    ]) {
      await fs.writeFile(settingsFile, '{"theme":"dark"}');
      expect((await readSettings()).theme).toBe('dark');
      await fs.rm(settingsFile);
      await read();
      await fs.writeFile(settingsFile, '{ oops');
      expect((await readSettings()).theme).toBe('system');
    }
  });

  it('gives the defaults when the file was deleted again, already missing for the last config', async () => {
    const { readSettings } = await loadSettingsModule();
    const { getEffectiveConceptionConfig } = await import('./effective-config');
    const readConfig = () => getEffectiveConceptionConfig(join(tmp, 'tree'));
    await readConfig();
    await fs.writeFile(settingsFile, '{"theme":"dark"}');
    expect((await readSettings()).theme).toBe('dark');
    await fs.rm(settingsFile);
    await readConfig();
    await fs.writeFile(settingsFile, '{ oops');
    expect((await readSettings()).theme).toBe('system');
  });

  it('is not replaced when it breaks while a save loads the schema', async () => {
    const good = '{"theme":"light"}';
    await fs.writeFile(settingsFile, good);
    vi.doMock('./config-schema', async () => {
      await fs.writeFile(settingsFile, '{ being edited');
      return vi.importActual('./config-schema');
    });
    const { writeNote } = await import('./write-config');
    await expect(writeNote(settingsFile, good, '{"theme":"dark"}')).rejects.toThrow(settingsFile);
    vi.doUnmock('./config-schema');
    await expectOnly('{ being edited');
  });

  it('is reported once for each broken content', async () => {
    const { readSettings, invalidateSettingsMemo } = await loadSettingsModule();
    for (const broken of ['{ one', '{ one', '{ another']) {
      await fs.writeFile(settingsFile, broken);
      invalidateSettingsMemo();
      await readSettings();
      await readSettings();
    }
    expect(reports()).toHaveLength(2);
    expect(reports()[0]).toContain(settingsFile);
  });

  it('is told from no file by the text that Settings reads', async () => {
    const { readSettingsText } = await loadSettingsModule();
    expect(await readSettingsText()).toBe('');
    await fs.writeFile(settingsFile, '');
    await expect(readSettingsText()).rejects.toThrow('empty');
    await fs.writeFile(settingsFile, '{ oops');
    expect(await readSettingsText()).toBe('{ oops');
  });
});

describe('setBrokenSettingsAside', () => {
  it('leaves a good file alone, and none', async () => {
    const { setBrokenSettingsAside } = await loadSettingsModule();
    await setBrokenSettingsAside();
    expect(await fs.readdir(tmp)).toEqual([]);
    await fs.writeFile(settingsFile, '{}');
    await setBrokenSettingsAside();
    expect(await fs.readdir(tmp)).toEqual(['settings.json']);
  });
});

describe('mutateSettingsJson', () => {
  it('creates a valid file from scratch when settings.json is missing', async () => {
    const { mutateSettingsJson } = await loadSettingsModule();
    await mutateSettingsJson((current) => {
      current.terminal = { shell: '/bin/zsh' };
    });
    const onDisk = JSON.parse(await fs.readFile(settingsFile, 'utf8')) as Record<string, unknown>;
    expect(onDisk.terminal).toEqual({ shell: '/bin/zsh' });
  });
});

describe('settings.json read memo', () => {
  // `dark` and `lite` are both 4-char sentinels: writing one over the other
  // keeps the JSON byte length (hence the stat `size`) identical, so these tests
  // can isolate the `mtime` half of the (mtimeMs, size) memo key. (`lite` is not
  // a real Theme — the zod-free read path doesn't validate, it just round-trips.)
  it('caches an unchanged file and returns the same object reference', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark' }));
    const { readSettings } = await loadSettingsModule();
    const first = await readSettings();
    const second = await readSettings();
    // A cache hit returns the memoised object — it did not re-read or re-parse.
    expect(second).toBe(first);
    expect(first.theme).toBe('dark');
  });

  it('re-reads once the file mtime changes (same size)', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark' }));
    const { readSettings } = await loadSettingsModule();
    expect((await readSettings()).theme).toBe('dark');
    // Rewrite with a same-length value and force a strictly-later mtime so only
    // the mtime half of the key can trigger the miss.
    await fs.writeFile(settingsFile, JSON.stringify({ theme: 'lite' }));
    const { mtimeMs } = await fs.stat(settingsFile);
    const later = new Date(mtimeMs + 5000);
    await fs.utimes(settingsFile, later, later);
    expect((await readSettings()).theme).toBe('lite');
  });

  it('a settings write invalidates the memo', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark' }));
    const { readSettings, updateSettings } = await loadSettingsModule();
    expect((await readSettings()).theme).toBe('dark');
    await updateSettings((cur) => ({ ...cur, theme: 'light' }));
    expect((await readSettings()).theme).toBe('light');
  });

  it('serves a stale hit under an unchanged stat, and invalidateSettingsMemo forces a re-read', async () => {
    // Pin a fixed integer-ms mtime so an in-place same-length rewrite keeps the
    // exact (mtimeMs, size) key — proving both the staleness contract and that
    // explicit invalidation (not a stat change) is what forces the re-read.
    const pinned = new Date(1_700_000_000_000);
    await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark' }));
    await fs.utimes(settingsFile, pinned, pinned);
    const { readSettings, invalidateSettingsMemo } = await loadSettingsModule();
    expect((await readSettings()).theme).toBe('dark');
    // Edit externally but restore the identical mtime and byte length: the memo
    // key is unchanged, so the stale parse is still served (accepted contract).
    await fs.writeFile(settingsFile, JSON.stringify({ theme: 'lite' }));
    await fs.utimes(settingsFile, pinned, pinned);
    expect((await readSettings()).theme).toBe('dark');
    // Explicit invalidation drops the memo → the next read re-reads from disk.
    invalidateSettingsMemo();
    expect((await readSettings()).theme).toBe('lite');
  });

  it('falls back to defaults (and drops the memo) when the file is removed', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ theme: 'dark' }));
    const { readSettings, DEFAULT_LAYOUT } = await loadSettingsModule();
    expect((await readSettings()).theme).toBe('dark');
    await fs.rm(settingsFile);
    const afterRemoval = await readSettings();
    expect(afterRemoval.theme).toBe('system');
    expect(afterRemoval.layout).toEqual(DEFAULT_LAYOUT);
  });
});
