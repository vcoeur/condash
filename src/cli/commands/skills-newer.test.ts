/**
 * `condash skills` run by an older condash than the one that installed the skills.
 * Two small shipped trees stand for the two versions, in real git repositories.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliError } from '../output';
import { AGENTS_MD_MARKER } from './files';
import { MANIFEST_RELPATH } from './install-shared';
import { runSkills } from './skills';
import type { InstallReport } from './skills-install';
import type { RepoStatusReport } from './skills-status';
import { captureStdout } from './test-helpers';

const OLD = '4.9.0';
const NEW = '4.10.0';
const HOOK = '.claude/hooks/knowledge-retrieve-reminder.sh';
const SKILL = '.agents/skills/plan/SKILL.md';
const SAME = '.agents/skills/plan/same.md';
const ONLY_OLD = '.agents/skills/plan/only-old.md';
const ONLY_NEW = '.agents/skills/plan/only-new.md';
const NEW_SKILL = '.agents/skills/later/SKILL.md';
const MANIFEST = `.agents/${MANIFEST_RELPATH}`;

let root: string;
let dest: string;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'skills-newer-'));
  dest = join(root, 'conception');
  await fs.mkdir(dest);
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_SYSTEM', '/dev/null');
  await ship(OLD, { [ONLY_OLD]: 'only old\n' });
  await ship(NEW, { [ONLY_NEW]: 'only new\n', [NEW_SKILL]: skillText('later', NEW) });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

function skillText(name: string, version: string): string {
  return `---\nname: ${name}\ndescription: test\n---\n\nFrom ${version}.\n`;
}

async function put(path: string, content: string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, content, 'utf8');
}

/** The tree that condash `version` ships: common files, then `extra`. */
async function ship(version: string, extra: Record<string, string>): Promise<void> {
  const files = {
    [SKILL]: skillText('plan', version),
    [SAME]: 'same in both\n',
    [HOOK]: `#!/bin/sh\n# ${version}\n`,
    'AGENTS.md': `# General from ${version}\n\n${AGENTS_MD_MARKER}\n\n## Specifics\n`,
    ...extra,
  };
  for (const [path, content] of Object.entries(files))
    await put(join(root, version, path), content);
}

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
  return execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8' });
}

function initGit(ignored: string[] = []): Promise<void> {
  git(dest, 'init', '--quiet');
  return put(join(dest, '.gitignore'), ignored.map((line) => `${line}\n`).join(''));
}

async function run<Report>(
  verb: 'install' | 'status',
  version: string,
  flags: Record<string, boolean> = {},
  positional: string[] = [],
  template = version,
): Promise<{ report: Report; warnings: string[]; error: CliError | undefined }> {
  vi.stubEnv('CONDASH_CLI_VERSION', version);
  vi.stubEnv('CONDASH_TEMPLATE_ROOT', join(root, template));
  const { stdout, threw } = await captureStdout(() =>
    runSkills(
      verb,
      { noun: 'skills', verb, positional, flags: { dest, ...flags } },
      { json: true, ndjson: false, quiet: true, noColor: true },
    ),
  );
  const { data, warnings } = JSON.parse(stdout) as { data: Report; warnings: string[] };
  return { report: data, warnings, error: threw as CliError | undefined };
}

const install = (
  version: string,
  flags?: Record<string, boolean>,
  positional?: string[],
  template?: string,
) => run<InstallReport>('install', version, flags, positional, template);

/** Every file of the conception with its content, git's own folder excepted. */
async function snapshot(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await fs.readdir(dest, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name).slice(dest.length + 1);
    if (entry.isFile() && !path.startsWith('.git/')) {
      files[path] = await fs.readFile(join(dest, path), 'utf8');
    }
  }
  return files;
}

const MESSAGE = `Skills are from condash ${NEW}, this is ${OLD}: update condash`;

describe('an older condash, with skills shared through git', () => {
  it('changes nothing, says what it left and exits as a refusal', async () => {
    await initGit();
    expect((await install(NEW)).error).toBeUndefined();
    const before = await snapshot();

    const { report, warnings, error } = await install(OLD);

    expect(await snapshot()).toEqual(before);
    expect(warnings).toEqual([MESSAGE]);
    expect(report.newer).toMatchObject({ installed: NEW, running: OLD });
    expect([...report.newer!.left].sort()).toEqual(
      [SKILL, ONLY_NEW, NEW_SKILL, HOOK, 'AGENTS.md'].sort(),
    );
    expect(report.newer!.edited).toEqual([]);
    expect(report.unchanged).toEqual([{ skill: 'plan', relPath: 'same.md' }]);
    expect(report.sourceMissing).toEqual([]);
    expect(report.retired).toEqual([]);
    expect(error!.exitCode).toBe(3);
    expect(error!.message).toContain('5 file(s) from condash');
    expect(error!.message).toContain('Update condash, or re-run with --force');
  });

  it('changes nothing either when a git hook runs it', async () => {
    await initGit();
    await install(NEW);
    const before = await snapshot();
    vi.stubEnv('GIT_DIR', '.git');
    vi.stubEnv('GIT_INDEX_FILE', '.git/index');
    await install(OLD);
    expect(await snapshot()).toEqual(before);
  });

  it('says the same with --dry-run, and --prune forgets nothing', async () => {
    await initGit();
    await install(NEW);
    const before = await snapshot();
    const plain = await install(OLD);
    for (const flag of ['dry-run', 'prune']) {
      const { report, error } = await install(OLD, { [flag]: true });
      expect(report.newer).toEqual(plain.report.newer);
      expect(error!.exitCode).toBe(3);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('leaves the target that it is asked for', async () => {
    await initGit();
    await install(NEW);
    const before = await snapshot();
    const { report, error } = await install(OLD, {}, ['AGENTS.md']);
    expect(report.newer!.left).toEqual(['AGENTS.md']);
    expect(report.sourceMissing).toEqual([]);
    expect(error!.exitCode).toBe(3);
    expect(await snapshot()).toEqual(before);
  });

  it('leaves a tracked file that also matches an ignore pattern', async () => {
    await initGit();
    await install(NEW);
    git(dest, 'add', '--all');
    await put(join(dest, '.gitignore'), '*\n');
    const before = await snapshot();
    expect((await install(OLD)).report.newer!.left).toContain(SKILL);
    // Never tracked, so ignored: `only-old.md` alone is installed.
    expect(await snapshot()).toMatchObject({ [SKILL]: before[SKILL], [ONLY_OLD]: 'only old\n' });
  });

  it('installs everything with --force', async () => {
    await initGit();
    await install(NEW);
    const { report, warnings, error } = await install(OLD, { force: true });
    expect(error).toBeUndefined();
    expect(warnings).toEqual([]);
    expect(report.newer).toBeNull();
    const files = await snapshot();
    expect(files[SKILL]).toContain(OLD);
    expect(files[HOOK]).toContain(OLD);
    expect(files['AGENTS.md']).toContain(OLD);
    expect(files[ONLY_OLD]).toBeDefined();
    expect(files[ONLY_NEW]).toBeUndefined();
    expect(files[NEW_SKILL]).toBeUndefined();
    expect(files[MANIFEST]).not.toContain(NEW);
  });

  it('succeeds, with the warning, when both versions ship the same files', async () => {
    await initGit();
    await install(NEW);
    const before = await snapshot();
    const { report, warnings, error } = await install(OLD, {}, [], NEW);
    expect(error).toBeUndefined();
    expect(warnings).toEqual([MESSAGE]);
    expect(report.newer!.left).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it('--prune keeps the record of a whole file that only the newer condash ships', async () => {
    await initGit();
    await install(NEW);
    const path = join(dest, MANIFEST);
    const manifest = JSON.parse(await fs.readFile(path, 'utf8'));
    manifest.files['.claude/hooks/later.sh'] = { region: 'x', sha256: 'x', shippedVersion: NEW };
    await put(path, JSON.stringify(manifest, null, 2) + '\n');
    const before = await snapshot();
    const { report } = await install(OLD, { prune: true });
    expect(report.pruned!.files).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });
});

describe('an older condash, with files that belong to this machine', () => {
  it.each([
    ['ignored by git', () => initGit(['.agents/', '.claude/', 'AGENTS.md'])],
    ['without a git repository', async () => {}],
  ])('installs all of them with a warning: %s', async (_, prepare) => {
    await prepare();
    await install(NEW);
    const { report, warnings, error } = await install(OLD);
    expect(error).toBeUndefined();
    expect(warnings).toEqual([MESSAGE]);
    expect(report.newer!.left).toEqual([]);
    const files = await snapshot();
    expect(files[SKILL]).toContain(OLD);
    expect(files[HOOK]).toContain(OLD);
    expect(files['AGENTS.md']).toContain(OLD);
    expect(files[ONLY_NEW]).toBeUndefined();
    expect(files[NEW_SKILL]).toBeUndefined();
    expect((await install(OLD)).warnings).toEqual([]);
  });

  it('installs an ignored skill whose folder does not exist yet', async () => {
    await initGit(['.agents/', '.claude/', 'AGENTS.md']);
    await install(NEW);
    await fs.rm(join(dest, '.agents/skills/plan'), { recursive: true });
    const { report, error } = await install(OLD);
    expect(error).toBeUndefined();
    expect(report.newer!.left).toEqual([]);
    expect((await snapshot())[SKILL]).toContain(OLD);
  });

  it('installs ignored skills and leaves a shared AGENTS.md, each time', async () => {
    await initGit(['.agents/', '.claude/']);
    await install(NEW);
    for (let attempt = 0; attempt < 2; attempt++) {
      const { report, warnings, error } = await install(OLD);
      expect(report.newer!.left).toEqual(['AGENTS.md']);
      expect(warnings).toEqual([MESSAGE]);
      expect(error!.exitCode).toBe(3);
      const files = await snapshot();
      expect(files[SKILL]).toContain(OLD);
      expect(files['AGENTS.md']).toContain(NEW);
    }
  });
});

describe('two clones, with skills that git ignores and a shared AGENTS.md', () => {
  let remote: string;

  /** The clone of one person. The folder has the same name everywhere: AGENTS.md holds it. */
  function clone(person: string): string {
    const path = join(root, person, 'conception');
    git(root, 'clone', '--quiet', remote, path);
    return path;
  }

  function push(): void {
    git(dest, 'add', '--all');
    git(dest, 'commit', '--quiet', '--message', 'install');
    git(dest, 'push', '--quiet', 'origin', 'HEAD');
  }

  beforeEach(async () => {
    remote = join(root, 'remote.git');
    git(root, 'init', '--quiet', '--bare', remote);
    dest = clone('newer');
    await put(join(dest, '.gitignore'), '.agents/\n.claude/\n');
    await install(OLD);
    push();
  });

  it('the older condash leaves the AGENTS.md that the newer one pushed', async () => {
    const newerClone = dest;
    dest = clone('older');
    await install(OLD);
    const olderClone = dest;

    dest = newerClone;
    await install(NEW);
    push();

    dest = olderClone;
    git(dest, 'pull', '--quiet');
    const status = await run<RepoStatusReport>('status', OLD);
    expect(status.report.newer).toEqual({ installed: NEW, running: OLD });
    const { report, warnings, error } = await install(OLD);
    expect(git(dest, 'status', '--short')).toBe('');
    expect((await snapshot())['AGENTS.md']).toContain(`General from ${NEW}`);
    expect(report.newer!.left).toEqual(['AGENTS.md']);
    expect(warnings).toEqual([MESSAGE]);
    expect(error!.exitCode).toBe(3);

    expect((await install(OLD, { force: true })).error).toBeUndefined();
    expect((await snapshot())['AGENTS.md']).toContain(`General from ${OLD}`);
    expect((await install(OLD)).warnings).toEqual([]);
  });

  it('an upgrade with the same text leaves AGENTS.md untouched', async () => {
    for (const version of [NEW, 'dev']) {
      const { report } = await install(version, {}, [], OLD);
      expect(report.agentsMd!.state).toBe('unchanged');
      expect(git(dest, 'status', '--short')).toBe('');
    }
  });

  it('a newer version with the same text asks for no update', async () => {
    await install(NEW);
    push();
    dest = clone('older');
    const { report, warnings } = await install(OLD, {}, [], NEW);
    expect(report.agentsMd!.state).toBe('unchanged');
    expect(warnings).toEqual([]);
  });
});

describe('a repository inside the conception', () => {
  it('is the one that says whether its files are shared', async () => {
    await initGit(['.agents/']);
    git(root, 'init', '--quiet', join(dest, '.agents'));
    await install(NEW);
    const before = await snapshot();
    const { report } = await install(OLD);
    expect(report.newer!.left).toContain(SKILL);
    expect(await snapshot()).toEqual(before);
  });
});

describe('files that the user changed', () => {
  const EDITED = 'changed by hand\n';

  it('are refused as usual, and not counted with those of the newer condash', async () => {
    await initGit();
    await install(NEW);
    await put(join(dest, SKILL), EDITED);
    await put(join(dest, HOOK), EDITED);
    const { report, error } = await install(OLD);
    expect([...report.newer!.left].sort()).toEqual([ONLY_NEW, NEW_SKILL, 'AGENTS.md'].sort());
    expect(report.refused.map((file) => file.relPath)).toEqual(['SKILL.md']);
    expect(report.files.refused.map((file) => file.path)).toEqual([HOOK]);
    expect(error!.message).toContain('3 file(s) from condash');
    expect(error!.message).toContain('2 item(s) refused (locally edited)');
  });

  it('are reported when the older condash does not ship them', async () => {
    await initGit();
    await install(NEW);
    await put(join(dest, ONLY_NEW), EDITED);
    await put(join(dest, NEW_SKILL), EDITED);
    const { report } = await install(OLD);
    expect([...report.newer!.edited].sort()).toEqual([ONLY_NEW, NEW_SKILL].sort());
    expect([...report.newer!.left].sort()).toEqual([SKILL, HOOK, 'AGENTS.md'].sort());
  });

  it.each([
    ['--force', [], { force: true }],
    ['files that git ignores', ['.agents/', '.claude/', 'AGENTS.md'], {}],
  ])('keep no trace of the newer version after an install with %s', async (_, ignored, flags) => {
    await initGit(ignored);
    await install(NEW);
    await put(join(dest, ONLY_NEW), EDITED);
    await put(join(dest, NEW_SKILL), EDITED);
    expect((await install(OLD, flags)).error).toBeUndefined();

    expect(await snapshot()).toMatchObject({ [ONLY_NEW]: EDITED, [NEW_SKILL]: EDITED });
    expect((await install(OLD)).warnings).toEqual([]);
    expect((await run<RepoStatusReport>('status', OLD)).report.newer).toBeNull();
  });
});

describe('the version that AGENTS.md names', () => {
  it('is on the line above the marker, for a release only', async () => {
    await install(NEW);
    expect((await snapshot())['AGENTS.md']).toContain(
      `<!-- condash version: ${NEW} -->\n${AGENTS_MD_MARKER}\n`,
    );
    await install('dev', {}, [], OLD);
    expect((await snapshot())['AGENTS.md']).not.toContain('condash version');
  });

  it('is added once by a release to a text that a development build wrote', async () => {
    await initGit();
    await install('dev', {}, [], NEW);
    expect((await install(NEW, { 'dry-run': true })).report.agentsMd!.state).toBe('updated');
    expect((await install(NEW)).report.agentsMd!.state).toBe('updated');
    const named = (await snapshot())['AGENTS.md'];
    expect(named).toContain(`<!-- condash version: ${NEW} -->\n${AGENTS_MD_MARKER}\n`);

    const later = await install('4.11.0', {}, [], NEW);
    expect(later.report.agentsMd!.state).toBe('unchanged');
    const { report, error } = await install(OLD, {}, ['AGENTS.md']);
    expect(report.newer!.left).toEqual(['AGENTS.md']);
    expect(error!.exitCode).toBe(3);
    expect((await snapshot())['AGENTS.md']).toBe(named);
  });

  it('is the highest one that can be read, when a merge left several', async () => {
    await initGit();
    await install(NEW);
    const line = (version: string): string => `<!-- condash version: ${version} -->\n`;
    const path = join(dest, 'AGENTS.md');
    const merged = (await fs.readFile(path, 'utf8')).replace(
      line(NEW),
      line(OLD) + line(NEW) + line('4.100'),
    );
    await put(path, merged);
    expect((await install(OLD, {}, ['AGENTS.md'])).report.newer!.left).toEqual(['AGENTS.md']);
    expect(await fs.readFile(path, 'utf8')).toBe(merged);
  });
});

describe('no comparison', () => {
  it.each(['dev', '0.0.0'])('a running %s installs as the newest', async (version) => {
    await initGit();
    await install(NEW);
    const { report, warnings, error } = await install(version, {}, [], OLD);
    expect(error).toBeUndefined();
    expect(warnings).toEqual([]);
    expect(report.newer).toBeNull();
    expect((await snapshot())[SKILL]).toContain(OLD);
  });

  it('a manifest without a readable version is updated as before', async () => {
    await initGit();
    await install('dev', {}, [], NEW);
    const { warnings, error } = await install(OLD);
    expect(error).toBeUndefined();
    expect(warnings).toEqual([]);
    expect((await snapshot())[SKILL]).toContain(OLD);
  });

  it('a newer condash updates the skills of an older one', async () => {
    await initGit();
    await install(OLD);
    const { warnings, error } = await install(NEW);
    expect(error).toBeUndefined();
    expect(warnings).toEqual([]);
    expect((await snapshot())[SKILL]).toContain(NEW);
  });
});

describe('condash skills status, run by an older condash', () => {
  it('names both versions and calls no file outdated, until condash is updated', async () => {
    await initGit();
    await install(NEW);

    const { report, warnings } = await run<RepoStatusReport>('status', OLD);
    expect(warnings).toEqual([MESSAGE]);
    expect(report.newer).toEqual({ installed: NEW, running: OLD });
    const states = [...report.items, ...report.files].map((row) => [
      'file' in row ? `${row.skill}/${row.file}` : row.path,
      row.state,
    ]);
    expect(Object.fromEntries(states)).toEqual({
      'plan/SKILL.md': 'newer',
      'plan/same.md': 'unchanged',
      'plan/only-new.md': 'newer',
      'later/SKILL.md': 'newer',
      [HOOK]: 'newer',
      'AGENTS.md': 'newer',
    });

    const updated = await run<RepoStatusReport>('status', NEW);
    expect(updated.warnings).toEqual([]);
    expect(updated.report.newer).toBeNull();
  });
});
