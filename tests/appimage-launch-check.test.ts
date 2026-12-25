import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../scripts/check-appimage-launch.mjs', import.meta.url));

let directory: string;
let bin: string;
let temporary: string;

async function program(name: string, body: string) {
  await writeFile(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'condash-check-'));
  bin = join(directory, 'bin');
  temporary = join(directory, 'tmp');
  await mkdir(bin);
  await mkdir(temporary);
  for (const tool of ['sleep', 'mkdir', 'cat']) {
    const { stdout } = spawnSync('which', [tool], { encoding: 'utf8' });
    await symlink(stdout.trim(), join(bin, tool));
  }
  // A new display number each time, so that a window belongs to one launch.
  await program('Xvfb', 'echo $$ >&3; exec sleep 30');
  await program(
    'xwininfo',
    `[ -e "${directory}/window$2" ] || exit 0
echo '0x1 "Condash"'
echo 'Map State: IsViewable'`,
  );
});

afterEach(() => rm(directory, { recursive: true, force: true }));

/** Run the check on a stand-in AppImage that opens a window for no argument or `gui`. */
async function check(desktopEntry: string | null, variables: Record<string, string> = {}) {
  const { version } = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  );
  if (desktopEntry !== null) await writeFile(join(directory, 'entry'), desktopEntry);
  await program(
    'app',
    `case "\${1:-}" in
  --version) echo 'condash ${version}' ;;
  --appimage-extract)
    [ -e '${directory}/entry' ] || exit 0
    mkdir squashfs-root
    cat '${directory}/entry' > squashfs-root/condash.desktop ;;
  ''|gui)
    echo "launch:$*" >> '${directory}/launches'
    : > "${directory}/window$DISPLAY"
    exec sleep 30 ;;
  *) exit 2 ;;
esac`,
  );
  const result = spawnSync(process.execPath, [script, join(bin, 'app')], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { PATH: bin, TMPDIR: temporary, ...variables },
  });
  expect(await readdir(temporary), 'leftover files').toEqual([]);
  return result;
}

const entry = (exec: string) => `[Desktop Entry]\nName=condash\n${exec}\nType=Application\n`;

describe.skipIf(process.platform !== 'linux')('AppImage launch check', () => {
  it('opens the window without arguments and with those of the desktop entry', async () => {
    const result = await check(entry('Exec=AppRun gui --flag "a b" %U'));
    expect(result.status, result.stderr).toBe(0);
    expect(await readFile(join(directory, 'launches'), 'utf8')).toBe(
      'launch:\nlaunch:gui --flag a b\n',
    );
  });

  it('fails when the desktop entry opens no window', async () => {
    const result = await check(entry('Exec=AppRun --no-sandbox %U'));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Started with `--no-sandbox`, the app exited (2)');
  });

  it.each([
    ['no desktop entry', null, 'has no desktop entry'],
    ['no Exec line', entry('Icon=condash'), 'has no Exec line'],
    ['an empty Exec line', entry('Exec='), 'has no Exec line'],
    [
      'an Exec line of another group only',
      `${entry('Icon=condash')}[Desktop Action new]\nExec=AppRun gui\n`,
      'has no Exec line',
    ],
  ])('fails on %s', async (_case, desktopEntry, message) => {
    const result = await check(desktopEntry);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it('reports a missing Xvfb and one that dies, and cleans up', async () => {
    await program('Xvfb', 'exit 1');
    const dead = await check(entry('Exec=AppRun gui %U'));
    expect(dead.status).toBe(1);
    expect(dead.stderr).toContain('Xvfb did not start: no display reported');
    await rm(join(bin, 'Xvfb'));
    const missing = await check(entry('Exec=AppRun gui %U'));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Xvfb did not start: Error: spawn Xvfb ENOENT');
  });

  it('refuses the placeholder version in CI', async () => {
    const result = await check(entry('Exec=AppRun gui %U'), { CI: 'true' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('placeholder version 0.0.0');
  });
});
