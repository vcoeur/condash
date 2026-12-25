import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { default: afterPack } = createRequire(import.meta.url)('../build/after-pack.cjs');

let directory: string;
let appDir: string;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'condash-launcher-')));
  appDir = join(directory, 'app');
  const cliDir = join(appDir, 'resources/app.asar.unpacked/dist-cli');
  await mkdir(cliDir, { recursive: true });
  await writeFile(join(cliDir, 'condash.cjs'), '');
  // Stands in for Electron: prints the mode and arguments the launcher gave it.
  await writeFile(
    join(appDir, 'condash'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "node=${ELECTRON_RUN_AS_NODE:-}" "$@"\n',
    { mode: 0o755 },
  );
  await afterPack({
    appOutDir: appDir,
    electronPlatformName: 'linux',
    packager: { appInfo: { productFilename: 'condash' } },
  });
});

afterEach(() => rm(directory, { recursive: true, force: true }));

function launch(args: string[], appDirVariable?: string, launcher = join(appDir, 'condash')) {
  const result = spawnSync(launcher, args, {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      ...(appDirVariable !== undefined && { APPDIR: appDirVariable }),
    },
  });
  expect(result.status, result.stderr).toBe(0);
  const [mode, ...argv] = result.stdout.trimEnd().split('\n');
  return { cli: mode === 'node=1', argv };
}

// The launcher is a bash script that only Linux packages ship.
describe.skipIf(process.platform !== 'linux')('Linux launcher', () => {
  it('passes `gui` first and keeps the sandbox outside an AppImage', () => {
    expect(launch([])).toEqual({ cli: false, argv: ['gui'] });
    expect(launch([], '')).toEqual({ cli: false, argv: ['gui'] });
    expect(launch(['gui', '--enable-logging', 'a b'])).toEqual({
      cli: false,
      argv: ['gui', '--enable-logging', 'a b'],
    });
  });

  it('drops the sandbox after `gui` inside its own AppImage', () => {
    expect(launch([], appDir)).toEqual({ cli: false, argv: ['gui', '--no-sandbox'] });
    expect(launch(['gui', '--enable-logging', 'a b'], appDir)).toEqual({
      cli: false,
      argv: ['gui', '--no-sandbox', '--enable-logging', 'a b'],
    });
  });

  it('recognises its own AppImage through symlinks and a trailing slash', async () => {
    const link = join(directory, 'link');
    await symlink(appDir, link);
    expect(launch([], `${link}/`, join(link, 'condash')).argv).toEqual(['gui', '--no-sandbox']);
  });

  it('keeps the sandbox when APPDIR belongs to another AppImage', async () => {
    const foreign = join(directory, 'foreign');
    await mkdir(foreign);
    for (const other of [foreign, directory, join(directory, 'missing', 'dir')]) {
      expect(launch([], other)).toEqual({ cli: false, argv: ['gui'] });
    }
  });

  it.each([['--version'], ['--no-sandbox'], ['projects', 'list']])(
    'sends %s to the CLI unchanged, inside an AppImage or not',
    (...args) => {
      const bundle = join(appDir, 'resources/app.asar.unpacked/dist-cli/condash.cjs');
      expect(launch(args)).toEqual({ cli: true, argv: [bundle, ...args] });
      expect(launch(args, appDir)).toEqual({ cli: true, argv: [bundle, ...args] });
    },
  );
});
