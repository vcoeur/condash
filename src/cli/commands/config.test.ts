/**
 * Handler-level tests for `condash config`: path / list / get / set / migrate.
 *
 * Tests that touch the global settings.json redirect XDG_CONFIG_HOME to a
 * tmp dir so they never mutate the real `~/.config/condash/settings.json`.
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runConfig } from './config';
import {
  captureStdout,
  jsonCtx,
  makeTmpConception,
  parseJsonEnvelope,
  rmConception,
} from './test-helpers';
import { CliError } from '../output';

let conceptionPath: string;
let xdgTmp: string;
let savedXdg: string | undefined;

beforeEach(async () => {
  conceptionPath = await makeTmpConception();
  xdgTmp = await fs.mkdtemp(join(tmpdir(), 'condash-xdg-'));
  savedXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdgTmp;
});

afterEach(async () => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  await rmConception(conceptionPath);
  await fs.rm(xdgTmp, { recursive: true, force: true });
});

describe('config path', () => {
  it('prints both global + conception settings paths', async () => {
    const { stdout, threw } = await captureStdout(() =>
      runConfig(
        'path',
        { noun: 'config', verb: 'path', positional: [], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeUndefined();
    const data = parseJsonEnvelope<{ global: string; conception: string }>(stdout).data!;
    expect(data.global).toContain('condash');
    expect(data.global).toContain('settings.json');
    expect(data.conception).toContain(conceptionPath);
  });
});

describe('config list', () => {
  it('default view reads condash.json from the conception', async () => {
    await fs.writeFile(
      join(conceptionPath, 'condash.json'),
      JSON.stringify({ theme: 'dark', repos: [] }),
      'utf8',
    );
    const { stdout } = await captureStdout(() =>
      runConfig(
        'list',
        { noun: 'config', verb: 'list', positional: [], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const data = parseJsonEnvelope<{ theme: string }>(stdout).data!;
    expect(data.theme).toBe('dark');
  });

  it('--global reads from settings.json', async () => {
    // Pre-seed the redirected global settings file.
    const globalDir = join(xdgTmp, 'condash');
    await fs.mkdir(globalDir, { recursive: true });
    await fs.writeFile(
      join(globalDir, 'settings.json'),
      JSON.stringify({ theme: 'light' }),
      'utf8',
    );
    const { stdout } = await captureStdout(() =>
      runConfig(
        'list',
        { noun: 'config', verb: 'list', positional: [], flags: { global: true } },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const data = parseJsonEnvelope<{ theme: string }>(stdout).data!;
    expect(data.theme).toBe('light');
  });

  it('--effective + --global together throw USAGE', async () => {
    const { threw } = await captureStdout(() =>
      runConfig(
        'list',
        {
          noun: 'config',
          verb: 'list',
          positional: [],
          flags: { effective: true, global: true },
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(2);
  });
});

describe('config get', () => {
  it('reads a top-level key', async () => {
    await fs.writeFile(
      join(conceptionPath, 'condash.json'),
      JSON.stringify({ theme: 'dark' }),
      'utf8',
    );
    const { stdout } = await captureStdout(() =>
      runConfig(
        'get',
        { noun: 'config', verb: 'get', positional: ['theme'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(parseJsonEnvelope<string>(stdout).data).toBe('dark');
  });

  it('reads a dotted path', async () => {
    await fs.writeFile(
      join(conceptionPath, 'condash.json'),
      JSON.stringify({ terminal: { shell: '/bin/zsh' } }),
      'utf8',
    );
    const { stdout } = await captureStdout(() =>
      runConfig(
        'get',
        { noun: 'config', verb: 'get', positional: ['terminal.shell'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(parseJsonEnvelope<string>(stdout).data).toBe('/bin/zsh');
  });

  it('reads an array index via name[i]', async () => {
    await fs.writeFile(
      join(conceptionPath, 'condash.json'),
      JSON.stringify({ repos: [{ path: '/a' }, { path: '/b' }] }),
      'utf8',
    );
    const { stdout } = await captureStdout(() =>
      runConfig(
        'get',
        { noun: 'config', verb: 'get', positional: ['repos[1].path'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(parseJsonEnvelope<string>(stdout).data).toBe('/b');
  });

  it('NOT_FOUND when the key is missing', async () => {
    const { threw } = await captureStdout(() =>
      runConfig(
        'get',
        { noun: 'config', verb: 'get', positional: ['no.such.key'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(4);
  });

  it('USAGE when no key positional is given', async () => {
    const { threw } = await captureStdout(() =>
      runConfig(
        'get',
        { noun: 'config', verb: 'get', positional: [], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(2);
  });
});

describe('config set', () => {
  it('routes a conception-owned key (workspace_path) to .condash/settings.json by default', async () => {
    await captureStdout(() =>
      runConfig(
        'set',
        {
          noun: 'config',
          verb: 'set',
          positional: ['workspace_path', '/home/me/src'],
          flags: {},
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const written = JSON.parse(
      await fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    );
    expect(written.workspace_path).toBe('/home/me/src');
  });

  it('routes a global-owned key (theme) to settings.json without --global', async () => {
    await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['theme', 'dark'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const written = JSON.parse(await fs.readFile(join(xdgTmp, 'condash', 'settings.json'), 'utf8'));
    expect(written.theme).toBe('dark');
    // The conception primary was never created — the key has no home there.
    await expect(
      fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('routes a dotted global key (terminal.memory.max) to settings.json without --global', async () => {
    await captureStdout(() =>
      runConfig(
        'set',
        {
          noun: 'config',
          verb: 'set',
          positional: ['terminal.memory.max', '6G'],
          flags: {},
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const written = JSON.parse(await fs.readFile(join(xdgTmp, 'condash', 'settings.json'), 'utf8'));
    expect(written.terminal.memory.max).toBe('6G');
  });

  it('errors when --global is passed for a conception-owned key', async () => {
    const { threw } = await captureStdout(() =>
      runConfig(
        'set',
        {
          noun: 'config',
          verb: 'set',
          positional: ['workspace_path', '/home/me/src'],
          flags: { global: true },
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(2);
    expect((threw as CliError).message).toMatch(/workspace_path/);
    expect((threw as CliError).message).toMatch(/--global/);
  });

  it('parses JSON values when the input looks like one (unknown key → conception default)', async () => {
    await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['count', '42'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const written = JSON.parse(
      await fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    );
    expect(written.count).toBe(42);
  });

  it('writes to settings.json when --global is set for a global key', async () => {
    await captureStdout(() =>
      runConfig(
        'set',
        {
          noun: 'config',
          verb: 'set',
          positional: ['theme', 'light'],
          flags: { global: true },
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const written = JSON.parse(await fs.readFile(join(xdgTmp, 'condash', 'settings.json'), 'utf8'));
    expect(written.theme).toBe('light');
  });

  it('neither reads nor writes a broken settings.json, and leaves it as it is', async () => {
    const file = join(xdgTmp, 'condash', 'settings.json');
    await fs.mkdir(join(xdgTmp, 'condash'), { recursive: true });
    await fs.writeFile(file, '{ "theme": "dark", ');
    const run = (verb: string, positional: string[], flags: Record<string, boolean>) =>
      captureStdout(() =>
        runConfig(verb, { noun: 'config', verb, positional, flags }, jsonCtx(), conceptionPath),
      );
    for (const { threw } of [
      await run('set', ['theme', 'light'], {}),
      await run('list', [], { global: true }),
      await run('get', ['theme'], { global: true }),
    ]) {
      expect((threw as Error).message).toContain(file);
    }
    expect((await run('list', [], { effective: true })).threw).toBeUndefined();
    expect(await fs.readdir(join(xdgTmp, 'condash'))).toEqual(['settings.json']);
    expect(await fs.readFile(file, 'utf8')).toBe('{ "theme": "dark", ');
  });

  it('USAGE when key or value is missing', async () => {
    const { threw } = await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['only-key'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(2);
  });

  it('warns when the written key is unknown to the schema (non-fatal)', async () => {
    const { stdout, threw } = await captureStdout(() =>
      runConfig(
        'set',
        {
          noun: 'config',
          verb: 'set',
          positional: ['audit.thresholds.binary', '5242880'],
          flags: {},
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeUndefined();
    const envelope = parseJsonEnvelope(stdout);
    expect(envelope.ok).toBe(true);
    expect(envelope.warnings?.some((w) => w.includes('audit'))).toBe(true);
    // The write itself still lands — the warning is advisory.
    const written = JSON.parse(
      await fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    );
    expect(written.audit.thresholds.binary).toBe(5242880);
  });

  it('emits no warning for a schema-valid write', async () => {
    const { stdout } = await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['theme', 'dark'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(parseJsonEnvelope(stdout).warnings).toEqual([]);
  });

  it('checks what it wrote, once the personal keys of a legacy file have moved', async () => {
    await fs.mkdir(join(xdgTmp, 'condash'));
    await fs.writeFile(
      join(conceptionPath, 'condash.json'),
      JSON.stringify({ workspace_path: '/old', theme: 'dark', odd_key: 1 }),
    );
    const { stdout } = await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['workspace_path', '/new'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const { warnings } = parseJsonEnvelope(stdout);
    expect(warnings).toHaveLength(1);
    expect(warnings![0]).toContain('"odd_key"');
    expect(warnings![0]).not.toContain('theme');
    const read = async (path: string) => JSON.parse(await fs.readFile(path, 'utf8'));
    expect(await read(join(conceptionPath, '.condash', 'settings.json'))).toEqual({
      workspace_path: '/new',
      odd_key: 1,
    });
    expect((await read(join(xdgTmp, 'condash', 'settings.json'))).theme).toBe('dark');
  });

  it('warns on an unknown key written with --global too', async () => {
    const { stdout } = await captureStdout(() =>
      runConfig(
        'set',
        {
          noun: 'config',
          verb: 'set',
          positional: ['no_such_key', 'x'],
          flags: { global: true },
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const envelope = parseJsonEnvelope(stdout);
    expect(envelope.warnings?.some((w) => w.includes('no_such_key'))).toBe(true);
  });

  it('rejects array-index keys loudly instead of writing a literal key', async () => {
    const { threw } = await captureStdout(() =>
      runConfig(
        'set',
        {
          noun: 'config',
          verb: 'set',
          positional: ['repositories[0].path', '/home/me/src/foo'],
          flags: {},
        },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeInstanceOf(Error);
    expect((threw as Error).message).toMatch(/array-index/);
    // Nothing was written — the conception primary was never created.
    await expect(
      fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes a real boolean for the bare token true (global key, no warning)', async () => {
    const { stdout, threw } = await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['autoSync.enabled', 'true'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeUndefined();
    const written = JSON.parse(await fs.readFile(join(xdgTmp, 'condash', 'settings.json'), 'utf8'));
    expect(written.autoSync.enabled).toBe(true);
    expect(typeof written.autoSync.enabled).toBe('boolean');
    expect(parseJsonEnvelope(stdout).warnings).toEqual([]);
  });

  it('writes a real null for the bare token null', async () => {
    await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['someKey', 'null'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const written = JSON.parse(
      await fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    );
    expect(written.someKey).toBeNull();
  });

  it('keeps a quoted value as the literal string', async () => {
    await captureStdout(() =>
      runConfig(
        'set',
        { noun: 'config', verb: 'set', positional: ['someKey', '"true"'], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    const written = JSON.parse(
      await fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    );
    expect(written.someKey).toBe('true');
    expect(typeof written.someKey).toBe('string');
  });
});

describe('config migrate', () => {
  it('reports nothing-to-migrate on a tree with no legacy file', async () => {
    // makeTmpConception writes condash.json by default — strip it for this
    // test so the migrator sees a pristine tree.
    await fs.rm(join(conceptionPath, 'condash.json'), { force: true });
    const { stdout, threw } = await captureStdout(() =>
      runConfig(
        'migrate',
        { noun: 'config', verb: 'migrate', positional: [], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeUndefined();
    const data = parseJsonEnvelope<{ migrated: boolean }>(stdout).data!;
    expect(data.migrated).toBe(false);
  });

  it('migrates legacy condash.json → .condash/settings.json', async () => {
    // makeTmpConception already wrote `condash.json` — populate it.
    await fs.writeFile(
      join(conceptionPath, 'condash.json'),
      JSON.stringify({ theme: 'dark' }),
      'utf8',
    );
    const { threw } = await captureStdout(() =>
      runConfig(
        'migrate',
        { noun: 'config', verb: 'migrate', positional: [], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeUndefined();
    const migrated = JSON.parse(
      await fs.readFile(join(conceptionPath, '.condash', 'settings.json'), 'utf8'),
    );
    expect(migrated.theme).toBe('dark');
  });
});

describe('runConfig dispatch', () => {
  it('rejects an unknown verb', async () => {
    const { threw } = await captureStdout(() =>
      runConfig(
        'banana',
        { noun: 'config', verb: 'banana', positional: [], flags: {} },
        jsonCtx(),
        conceptionPath,
      ),
    );
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(2);
  });

  it('--help prints help text', async () => {
    const { stdout, threw } = await captureStdout(() =>
      runConfig(
        'get',
        { noun: 'config', verb: 'get', positional: [], flags: {} },
        jsonCtx(),
        conceptionPath,
        true,
      ),
    );
    expect(threw).toBeUndefined();
    expect(stdout).toMatch(/condash config get/);
  });
});
