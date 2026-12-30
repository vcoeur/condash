import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { INSTALLED_MODULES } from '../scripts/shared/externals.mjs';

const root = resolve(__dirname, '..');
const builderRequire = createRequire(join(root, 'node_modules/electron-builder/package.json'));
const { getNodeModuleFileMatcher } = builderRequire('app-builder-lib/out/fileMatcher.js');

it('installs only the packages that the bundles leave out', () => {
  const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  expect(
    Object.keys(dependencies).sort(),
    'electron-builder installs every package of `dependencies`. One that esbuild or Vite copies into a bundle goes in `devDependencies`; one loaded from node_modules goes in INSTALLED_MODULES too.',
  ).toEqual([...INSTALLED_MODULES].sort());
});

describe('files of node-pty in the package', () => {
  const config = parse(readFileSync(join(root, 'electron-builder.yml'), 'utf8'));
  const systems = ['linux-x64', 'darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64'];

  function isPacked(system: string, file: string): boolean {
    const [platform, arch] = system.split('-');
    const expand = (pattern: string) =>
      pattern.replace('${platform}', platform).replace('${arch}', arch);
    const filter = getNodeModuleFileMatcher(
      root,
      '/out',
      expand,
      {},
      {
        config,
        debugLogger: { isEnabled: false },
      },
    ).createFilter();
    return filter(join(root, 'node_modules', file), { isDirectory: () => false });
  }

  it.each(systems)('keeps what %s loads, and nothing of another system', (system) => {
    for (const file of [
      'lib/index.js',
      'lib/worker/conoutSocketWorker.js',
      'build/Release/pty.node',
      'build/Release/spawn-helper',
      'build/Release/conpty/conpty.dll',
      `prebuilds/${system}/pty.node`,
      `prebuilds/${system}/conpty/OpenConsole.exe`,
    ]) {
      expect(isPacked(system, `node-pty/${file}`), file).toBe(true);
    }
    for (const other of systems.filter((name) => name !== system)) {
      expect(isPacked(system, `node-pty/prebuilds/${other}/pty.node`), other).toBe(false);
      expect(isPacked(system, `node-pty/prebuilds/${other}/conpty/conpty.dll`), other).toBe(false);
    }
    expect(isPacked(system, 'node-pty/src/unix/pty.cc')).toBe(false);
    expect(isPacked(system, 'node-pty/node_modules/node-addon-api/napi.h')).toBe(false);
  });
});
