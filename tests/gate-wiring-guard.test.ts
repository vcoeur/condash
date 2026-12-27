/**
 * Guard for the test gates' wiring: the local pre-push gate, and the full
 * Playwright suite on pull requests and releases.
 *
 * `make gate` mirrors the CI fast lane (`.github/workflows/_fast.yml`) and
 * `.githooks/pre-push` runs it before every push, followed by `make test-changed`
 * for a branch other than main. The gate has the same silent-decay failure mode
 * the split-suite guard exists for: if the Makefile target is renamed away, the
 * hook loses its skip semantics, or the docs stop describing the wiring,
 * everything still reports green — the gate just stops running, and CI becomes
 * the first environment to discover a failure again. This test pins the wiring
 * end to end.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const makefile = readFileSync(join(ROOT, 'Makefile'), 'utf8');
const hook = readFileSync(join(ROOT, '.githooks', 'pre-push'), 'utf8');
const devLaunch = readFileSync(join(ROOT, 'docs', 'guides', 'dev-launch.md'), 'utf8');

describe('the pre-push gate stays wired up', () => {
  it('the Makefile declares gate and hooks, and gate mirrors the fast lane', () => {
    expect(makefile).toMatch(/^gate:/m);
    expect(makefile).toMatch(/^hooks:/m);
    // The five _fast.yml steps, in lane order, reached through the same
    // targets the lane's steps call.
    for (const step of ['format-check', 'typecheck', 'build', 'test-unit', 'deadcode']) {
      expect(makefile).toContain(`$(MAKE) ${step}`);
    }
    // The umask is the load-bearing part: under the ambient dev umask the
    // gate re-creates the masking it exists to catch.
    expect(makefile).toMatch(/gate:\n\tumask 022 /);
  });

  it('.githooks/pre-push exists, is executable, and keeps its skip semantics', () => {
    expect(existsSync(join(ROOT, '.githooks', 'pre-push'))).toBe(true);
    // Git only records the executable bit, but the hook must carry it or
    // git refuses to run it ("cannot run .githooks/pre-push: Permission
    // denied") and the push proceeds ungated.
    expect(statSync(join(ROOT, '.githooks', 'pre-push')).mode & 0o111).not.toBe(0);
    // The env check itself, not the bare variable name — the failure-path
    // message also mentions CONDASH_SKIP_GATE, so a substring match stays
    // green if only the check disappears.
    expect(hook).toMatch(/\[ "\$\{CONDASH_SKIP_GATE:-\}" = "1" \]/);
    // Git exports its repo handoff (GIT_DIR pointing at this worktree's
    // gitdir, GIT_CONFIG_PARAMETERS, ...) to hooks, and a child git
    // resolves its repo from those variables instead of its cwd — the
    // gate's test fixtures spawn git with explicit cwd and would all land
    // in the real repo. The hook must strip the handoff before `make gate`
    // (2026-11-19: without the unset, a gated push's vitest run appended
    // fixture commits to the branch being pushed).
    expect(hook).toMatch(/^unset GIT_DIR/m);
    // Assert against the unset command itself, not bare names: the hook's
    // comment also names some of these variables, and a name kept only in
    // the comment must not keep this guard green. The array pins every
    // member of the unset list — the five git never actually exports are
    // pinned too, so a future "trim the vars git doesn't export" cleanup
    // cannot silently weaken the object-store redirection defense.
    const unsetBlock = hook.match(/^unset GIT_DIR[\s\S]*?GIT_PREFIX\s*$/m)?.[0] ?? '';
    expect(unsetBlock).not.toBe('');
    for (const envVar of [
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_COMMON_DIR',
      'GIT_CONFIG_PARAMETERS',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      'GIT_GRAFT_FILE',
      'GIT_CONFIG',
      'GIT_CONFIG_COUNT',
    ]) {
      // Token-boundary match, not toContain: GIT_CONFIG is a substring of
      // GIT_CONFIG_PARAMETERS and GIT_CONFIG_COUNT, so a bare containment
      // check cannot fail when only the standalone token is trimmed.
      expect(unsetBlock).toMatch(new RegExp(`(?<![A-Z_])${envVar}(?![A-Z_])`));
    }
  });

  it('the docs describe the hook, its skip variable and the umask rationale', () => {
    expect(devLaunch).toContain('## Pre-push gate');
    expect(devLaunch).toContain('CONDASH_SKIP_GATE');
    expect(devLaunch).toContain('umask 022');
    expect(devLaunch).toContain('make test-changed');
    expect(devLaunch).toContain('ServerAliveInterval');
    expect(devLaunch).toContain('core.hooksPath');
  });

  it('test-unit pins the npm script so the local gate cannot drift from CI', () => {
    // Defense in depth: CI's test-unit invocation is separately pinned by
    // tests/vitest-split-guard.test.ts; this pins the Makefile recipe the
    // gate calls.
    expect(makefile).toMatch(/^test-unit:\n\tnpm run test:unit$/m);
  });
});

describe('the pre-push hook picks its checks from the pushed refs', () => {
  const OLD = 'a'.repeat(40);
  const NEW = 'b'.repeat(40);
  const ZERO = '0'.repeat(40);
  const branch = `refs/heads/topic ${NEW} refs/heads/topic ${ZERO}`;
  const main = `refs/heads/main ${NEW} refs/heads/main ${OLD}`;
  const tag = `refs/tags/v1.2.3 ${NEW} refs/tags/v1.2.3 ${ZERO}`;

  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'condash-pre-push-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** Runs the real hook with a stub `make` that records its target and fails on `failing`. */
  function push(lines: string[], env: Record<string, string> = {}, failing = '') {
    return pushInput(lines.map((line) => `${line}\n`).join(''), env, failing);
  }

  function pushInput(input: string, env: Record<string, string> = {}, failing = '') {
    const calls = join(directory, 'make-calls');
    writeFileSync(
      join(directory, 'make'),
      `#!/bin/sh\necho "$@" >> '${calls}'\n[ "$1" != '${failing}' ]\n`,
      { mode: 0o755 },
    );
    const result = spawnSync(join(ROOT, '.githooks', 'pre-push'), ['origin', 'url'], {
      cwd: ROOT,
      encoding: 'utf8',
      input,
      env: {
        ...process.env,
        CONDASH_SKIP_GATE: '',
        PATH: `${directory}:${process.env.PATH}`,
        ...env,
      },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      made: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [],
    };
  }

  it.each([
    ['main', [main]],
    ['a topic branch pushed onto main', [`refs/heads/topic ${NEW} refs/heads/main ${OLD}`]],
    ['a tag', [tag]],
    ['main and a deletion together', [main, `(delete) ${ZERO} refs/heads/topic ${OLD}`]],
  ])('runs only the gate for %s', (_name, lines) => {
    expect(push(lines)).toMatchObject({ status: 0, made: ['gate'] });
  });

  it.each([
    ['a branch', [branch]],
    ['a branch whose name starts with main', [branch.replaceAll('topic', 'main-fix')]],
    ['main pushed onto a branch', [`refs/heads/main ${NEW} refs/heads/topic ${OLD}`]],
    ['a branch, then main', [branch, main]],
    ['a tag, then a branch', [tag, branch]],
  ])('runs the gate, then the changed spec files, for %s', (_name, lines) => {
    expect(push(lines)).toMatchObject({ status: 0, made: ['gate', 'test-changed'] });
  });

  it('reads a last line without a newline', () => {
    expect(pushInput(`${main}\n${branch}`)).toMatchObject({
      status: 0,
      made: ['gate', 'test-changed'],
    });
  });

  it.each([
    [
      'deletions',
      [`(delete) ${ZERO} refs/heads/main ${OLD}`, `(delete) ${ZERO} refs/tags/v1 ${OLD}`],
    ],
    ['a SHA-256 deletion', [`(delete) ${'0'.repeat(64)} refs/heads/main ${'a'.repeat(64)}`]],
    ['a no-op', [`refs/heads/main ${OLD} refs/heads/main ${OLD}`]],
    ['no ref at all', []],
  ])('stays silent for %s', (_name, lines) => {
    expect(push(lines)).toEqual({ status: 0, stderr: '', made: [] });
  });

  it.each([
    ['gate', ['gate']],
    ['test-changed', ['gate', 'test-changed']],
  ])('blocks the push and names the step when %s fails', (failing, made) => {
    const result = push([branch], {}, failing);
    expect(result).toMatchObject({ status: 1, made });
    expect(result.stderr).toContain(`make ${failing} failed`);
  });

  it('CONDASH_SKIP_GATE bypasses everything', () => {
    expect(push([branch, main], { CONDASH_SKIP_GATE: '1' }, 'gate')).toEqual({
      status: 0,
      stderr: '',
      made: [],
    });
  });
});

describe('make test-changed selects the spec files the branch changes', () => {
  let directory: string;
  let repo: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'condash-test-changed-'));
    repo = join(directory, 'repo');
    mkdirSync(join(repo, 'tests'), { recursive: true });
    copyFileSync(join(ROOT, 'Makefile'), join(repo, 'Makefile'));
    writeFileSync(
      join(directory, 'npm'),
      `#!/bin/sh\necho "$(umask) $@" >> '${directory}/npm-calls'\nexit "\${NPM_STATUS:-0}"\n`,
      { mode: 0o755 },
    );
    env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      PATH: `${directory}:${process.env.PATH}`,
    };
    // This suite itself runs under `make gate`, whose flags must not leak in.
    delete env.MAKEFLAGS;
    delete env.MAKELEVEL;

    git('init', '-q', '-b', 'main');
    for (const name of ['kept', 'edited', 'deleted', 'before', 'uncommitted']) spec(name);
    commit();
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function git(...args: string[]) {
    const result = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  }

  function commit() {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'change');
  }

  function spec(name: string, content = `// ${name}\n`) {
    writeFileSync(join(repo, 'tests', `${name}.spec.ts`), content);
  }

  function testChanged(extraEnv: Record<string, string> = {}) {
    const calls = join(directory, 'npm-calls');
    const result = spawnSync('sh', ['-c', 'umask 077; make test-changed'], {
      cwd: repo,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      ran: existsSync(calls) ? readFileSync(calls, 'utf8').trim() : '',
    };
  }

  it('runs added, edited, renamed and uncommitted spec files in one run under umask 022', () => {
    git('checkout', '-q', '-b', 'topic');
    spec('added');
    spec('edited', '// changed\n');
    rmSync(join(repo, 'tests', 'deleted.spec.ts'));
    renameSync(join(repo, 'tests', 'before.spec.ts'), join(repo, 'tests', 'after.spec.ts'));
    writeFileSync(join(repo, 'tests', 'unit.test.ts'), '');
    commit();
    spec('uncommitted', '// changed\n');

    const files = ['added', 'after', 'edited', 'uncommitted'].map(
      (name) => `tests/${name}.spec.ts`,
    );
    expect(testChanged()).toMatchObject({
      status: 0,
      ran: `0022 run test -- --forbid-only ${files.join(' ')}`,
    });
  });

  it('leaves out what origin/main changed after the branch left it', () => {
    git('checkout', '-q', '-b', 'topic');
    spec('added');
    commit();
    git('checkout', '-q', 'main');
    spec('kept', '// changed on main\n');
    commit();
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', 'topic');
    expect(testChanged().ran).toBe('0022 run test -- --forbid-only tests/added.spec.ts');
  });

  it('says so and succeeds when no spec file changed', () => {
    const result = testChanged();
    expect(result).toMatchObject({ status: 0, ran: '' });
    expect(result.stdout).toContain('no Playwright spec file changed');
  });

  it('fails when the tests fail', () => {
    spec('edited', '// changed\n');
    expect(testChanged({ NPM_STATUS: '1' }).status).not.toBe(0);
  });

  it.each([
    ['origin/main is missing', () => git('update-ref', '-d', 'refs/remotes/origin/main')],
    [
      'the branch shares no history with it',
      () => {
        git('checkout', '-q', '--orphan', 'unrelated');
        // Other content, or the root commit could get the same hash as main's.
        spec('added');
        commit();
      },
    ],
  ])('fails with a clear message when %s', (_name, arrange) => {
    arrange();
    const result = testChanged();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no merge base with origin/main');
    expect(result.ran).toBe('');
  });
});

describe('the full Playwright suite gates pull requests and releases', () => {
  const workflow = (name: string) =>
    parse(readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8'));
  const { on: triggers, jobs: ci } = workflow('ci.yml');

  it('both workflows call the shared lane', () => {
    expect(ci.playwright.uses).toBe('./.github/workflows/_playwright.yml');
    expect(ci.fast).toEqual({ uses: './.github/workflows/_fast.yml' });
    const release = workflow('release.yml').jobs;
    expect(release.playwright.uses).toBe('./.github/workflows/_playwright.yml');
    expect(release.build.needs).toBe('playwright');
  });

  it('every pull request runs both lanes, whatever files it changes', () => {
    expect(Object.keys(ci)).toEqual(['fast', 'playwright', 'ci-light-gate']);
    expect(ci.playwright).toEqual({
      if: "github.event_name == 'pull_request'",
      uses: './.github/workflows/_playwright.yml',
    });
    expect(triggers).toEqual({
      pull_request: { branches: ['main'] },
      push: { branches: ['main'] },
    });
  });

  it('ci-light-gate always reports, on both lanes', () => {
    expect(ci['ci-light-gate'].name).toBe('ci-light-gate');
    expect(ci['ci-light-gate'].if).toBe('${{ always() }}');
    expect(ci['ci-light-gate'].needs).toEqual(['fast', 'playwright']);
  });

  it('the release publishes only installer artifacts', () => {
    const download = workflow('release.yml').jobs.publish.steps.find((step: { uses?: string }) =>
      step.uses?.startsWith('actions/download-artifact@'),
    );
    expect(download.with.pattern).toBe('installers-*');
    const upload = workflow('_build.yml').jobs.build.steps.find((step: { uses?: string }) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload.with.name).toMatch(/^installers-/);
  });

  it('the shards cover the whole suite', () => {
    const job = workflow('_playwright.yml').jobs.playwright;
    expect(job.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2, 3, 4] } });
    const run = job.steps.find((step: { name?: string }) => step.name === 'Run Playwright suite');
    // job-total, so the shard count cannot drift from the matrix.
    expect(run.run).toContain('--shard=${{ matrix.shard }}/${{ strategy.job-total }}');
  });

  const results = ['success', 'failure', 'cancelled', 'skipped'];
  const combinations = ['pull_request', 'push'].flatMap((event) =>
    results.flatMap((fast) => results.map((playwright) => ({ event, fast, playwright }))),
  );
  const accepted = ['pull_request success success', 'push success success', 'push success skipped'];

  it.each(combinations)('ci-light-gate: $event, fast $fast, playwright $playwright', (run) => {
    const gate = ci['ci-light-gate'];
    const values: Record<string, string> = {
      'github.event_name': run.event,
      'needs.fast.result': run.fast,
      'needs.playwright.result': run.playwright,
    };
    const script = gate.steps[0].run.replace(
      /\$\{\{ ([\w.]+) \}\}/g,
      (_match: string, expression: string) => values[expression],
    );
    const green = accepted.includes(`${run.event} ${run.fast} ${run.playwright}`);
    expect(spawnSync('bash', ['-c', script]).status).toBe(green ? 0 : 1);
  });
});
