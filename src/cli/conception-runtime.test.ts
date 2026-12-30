import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { TOP_HELP } from './help';

// Subprocesses never inherit the user's root selectors.
const binary = resolve('dist-cli/condash.cjs');
let root: string;
let fallback: string;
let invalid: string;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  const build = spawnSync(process.execPath, ['scripts/build-cli.mjs'], { encoding: 'utf8' });
  expect(build.status, build.stderr).toBe(0);
  root = await fs.mkdtemp(join(tmpdir(), 'condash-cli-path-'));
  fallback = join(root, 'fallback');
  invalid = join(root, 'invalid');
  await fs.mkdir(join(fallback, '.condash'), { recursive: true });
  await fs.mkdir(join(fallback, 'projects'), { recursive: true });
  await fs.mkdir(invalid);
  await fs.mkdir(join(root, 'xdg', 'condash'), { recursive: true });
  await fs.writeFile(join(fallback, '.condash', 'settings.json'), '{}');
  await fs.writeFile(join(fallback, 'projects', 'index.md'), 'Untouched fallback bytes\n');
  await fs.writeFile(
    join(root, 'xdg', 'condash', 'settings.json'),
    JSON.stringify({ lastConceptionPath: fallback }),
  );
  env = {
    ...process.env,
    HOME: root,
    XDG_CONFIG_HOME: join(root, 'xdg'),
    CONDASH_CONCEPTION_PATH: '',
    CONDASH_CONCEPTION: '',
    CLAUDE_PROJECT_DIR: fallback,
  };
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
function run(args: string[], overrides: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [binary, ...args], {
    cwd: fallback,
    env: { ...env, ...overrides },
    encoding: 'utf8',
  });
}
async function snapshot(path: string): Promise<unknown> {
  const entries = await fs.readdir(path, { withFileTypes: true });
  return Promise.all(
    entries
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(async (entry) => [
        entry.name,
        entry.isDirectory()
          ? await snapshot(join(path, entry.name))
          : (await fs.readFile(join(path, entry.name))).toString('base64'),
      ]),
  );
}
it('rejects read and write commands without changing any fallback bytes', async () => {
  const before = await snapshot(fallback);
  for (const args of [
    ['projects', 'list', '--conception', invalid],
    ['projects', 'index', '--conception', invalid, '--json'],
  ]) {
    const result = run(args, { CONDASH_CONCEPTION_PATH: fallback });
    expect(result.status).toBe(5);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(invalid);
    expect(result.stderr).toContain('no recognised config file');
    if (args.includes('--json')) expect(JSON.parse(result.stderr)).toMatchObject({ ok: false });
    expect(await snapshot(fallback)).toEqual(before);
  }
});
it.each(['CONDASH_CONCEPTION_PATH', 'CONDASH_CONCEPTION'])(
  'rejects invalid %s at runtime',
  (name) => {
    const result = run(['projects', 'list', '--json'], {
      [name]: invalid,
      ...(name === 'CONDASH_CONCEPTION' ? { CONDASH_CONCEPTION_PATH: undefined } : {}),
    });
    expect(result.status).toBe(5);
    expect(result.stderr).toContain(`$${name}=${invalid}`);
    expect(result.stdout).toBe('');
  },
);
it('preserves valid flag precedence and empty flag usage errors', () => {
  expect(
    run(['projects', 'list', '--conception', fallback, '--json'], {
      CONDASH_CONCEPTION_PATH: invalid,
    }).status,
  ).toBe(0);
  expect(run(['projects', 'list', '--conception', '']).status).toBe(2);
});
it('keeps help, version, init and conception-path exemptions', () => {
  for (const args of [
    ['--help'],
    ['--version'],
    ['init', '--help'],
    ['config', 'conception-path', '--help'],
  ]) {
    expect(run(args, { CONDASH_CONCEPTION_PATH: invalid }).status).toBe(0);
  }
});

/** Copies what a package holds of the CLI, far from any node_modules. */
async function installCopy(name: string): Promise<string> {
  const app = join(root, name);
  await fs.cp('dist-cli', join(app, 'dist-cli'), { recursive: true });
  await fs.cp('conception-template', join(app, 'conception-template'), { recursive: true });
  return app;
}
function runCopy(app: string, args: string[]) {
  return spawnSync(process.execPath, [join(app, 'dist-cli', 'condash.cjs'), ...args], {
    cwd: fallback,
    env,
    encoding: 'utf8',
  });
}
it('loads only the pieces of the command it runs', async () => {
  const app = await installCopy('one-command');
  const pieces = await fs.readdir(join(app, 'dist-cli'));
  const ofProjects = pieces.filter((file) => /^projects-[A-Z0-9]+\.mjs$/.test(file));
  expect(ofProjects).toHaveLength(1);
  await fs.rm(join(app, 'dist-cli', ofProjects[0]));
  expect(runCopy(app, ['--version']).stdout).toMatch(/^condash \S+\n$/);
  expect(runCopy(app, ['knowledge', '--help']).status).toBe(0);
  const projects = runCopy(app, ['projects', '--help']);
  expect(projects.status).toBe(1);
  expect(projects.stderr).toContain(ofProjects[0]);
});
it('runs every command from an installed copy, without node_modules', async () => {
  const app = await installCopy('every-command');
  const nouns = [...TOP_HELP.matchAll(/^ {2}(?!condash )([a-z]+) {2,}\S/gm)].map(
    (match) => match[1],
  );
  expect(nouns).toContain('sync');
  for (const noun of nouns) {
    const help = runCopy(app, ['help', noun]);
    expect(help.status, `${noun}: ${help.stderr}`).toBe(0);
    expect(help.stdout, noun).toContain('condash');
  }
}, 30_000);
it('finds the shipped template from the place of its pieces', async () => {
  const app = await installCopy('template');
  const target = join(root, 'new-conception');
  expect(runCopy(app, ['init', '--path', target]).stderr).toBe('');
  expect((await fs.readdir(target)).sort()).toEqual(
    expect.arrayContaining(['AGENTS.md', 'projects']),
  );
  const install = runCopy(app, ['skills', 'install', '--conception', target, '--json']);
  expect(install.status, install.stderr).toBe(0);
  const skill = '.agents/skills/projects/SKILL.md';
  expect(await fs.readFile(join(target, skill), 'utf8')).toBe(
    await fs.readFile(join('conception-template', skill), 'utf8'),
  );
});
