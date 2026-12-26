/**
 * Guard for the test gates' wiring: the local pre-push gate, and the full
 * Playwright suite on pull requests and releases.
 *
 * `make gate` mirrors the CI fast lane (`.github/workflows/_fast.yml`) and
 * `.githooks/pre-push` runs it before a push to main or of a tag. The gate has the same
 * silent-decay failure mode the split-suite split guard exists for: if the
 * Makefile target is renamed away, the hook loses its skip semantics, or the
 * docs stop describing the wiring, everything still reports green — the gate
 * just stops running, and CI becomes the first environment to discover a
 * failure again. This test pins the wiring end to end.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
    expect(devLaunch).toContain('core.hooksPath');
  });

  it('test-unit pins the npm script so the local gate cannot drift from CI', () => {
    // Defense in depth: CI's test-unit invocation is separately pinned by
    // tests/vitest-split-guard.test.ts; this pins the Makefile recipe the
    // gate calls.
    expect(makefile).toMatch(/^test-unit:\n\tnpm run test:unit$/m);
  });
});

describe('the pre-push hook gates only main and tags', () => {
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

  /** Runs the real hook with a stub `make` that records its arguments. */
  function push(lines: string[], env: Record<string, string> = {}, makeStatus = 0) {
    return pushInput(lines.map((line) => `${line}\n`).join(''), env, makeStatus);
  }

  function pushInput(input: string, env: Record<string, string> = {}, makeStatus = 0) {
    const calls = join(directory, 'make-calls');
    writeFileSync(
      join(directory, 'make'),
      `#!/bin/sh\necho "$@" >> '${calls}'\nexit ${makeStatus}\n`,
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
      made: existsSync(calls) ? readFileSync(calls, 'utf8').trim() : '',
    };
  }

  it.each([
    ['main', [main]],
    ['a topic branch pushed onto main', [`refs/heads/topic ${NEW} refs/heads/main ${OLD}`]],
    ['a tag', [tag]],
    ['a branch and main together', [branch, main]],
    ['main and a deletion together', [main, `(delete) ${ZERO} refs/heads/topic ${OLD}`]],
  ])('runs the gate for %s', (_name, lines) => {
    expect(push(lines)).toMatchObject({ status: 0, made: 'gate' });
  });

  it('reads a last line without a newline', () => {
    expect(pushInput(`${branch}\n${main}`)).toMatchObject({ status: 0, made: 'gate' });
  });

  it('lets a branch through and says where its checks run', () => {
    const result = push([branch, `refs/heads/main-fix ${NEW} refs/heads/main-fix ${OLD}`]);
    expect(result).toMatchObject({ status: 0, made: '' });
    expect(result.stderr).toMatch(/^pre-push: .*pull request.*GitHub\.\n$/);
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
    expect(push(lines)).toEqual({ status: 0, stderr: '', made: '' });
  });

  it('blocks the push when the gate fails, and CONDASH_SKIP_GATE bypasses it', () => {
    expect(push([main], {}, 1)).toMatchObject({ status: 1, made: 'gate' });
    rmSync(join(directory, 'make-calls'));
    expect(push([main], { CONDASH_SKIP_GATE: '1' }, 1)).toMatchObject({ status: 0, made: '' });
  });
});

describe('the full Playwright suite gates pull requests and releases', () => {
  const workflow = (name: string) =>
    parse(readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8'));
  const ci = workflow('ci.yml').jobs;

  it('both workflows call the shared lane', () => {
    expect(ci.playwright.uses).toBe('./.github/workflows/_playwright.yml');
    expect(ci.playwright.needs).toBe('changes');
    expect(ci.playwright.if).toBe(
      "github.event_name == 'pull_request' && needs.changes.outputs.code == 'true'",
    );
    // Unit tests read the docs, so the fast lane must not be filtered.
    expect(ci.fast).toEqual({ uses: './.github/workflows/_fast.yml' });
    const release = workflow('release.yml').jobs;
    expect(release.playwright.uses).toBe('./.github/workflows/_playwright.yml');
    expect(release.build.needs).toBe('playwright');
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

  const codePr = { event: 'pull_request', code: 'true' };
  const docsPr = { event: 'pull_request', code: 'false' };
  const mainPush = { event: 'push', code: 'true' };
  const green = { changes: 'success', fast: 'success', playwright: 'success' };
  const skipped = { ...green, playwright: 'skipped' };

  it.each([
    ['a code PR, all green', { ...codePr, ...green }, 0],
    ['a docs PR without Playwright', { ...docsPr, ...skipped }, 0],
    ['a push to main without Playwright', { ...mainPush, ...skipped }, 0],
    ['a code PR without Playwright', { ...codePr, ...skipped }, 1],
    ['a failed Playwright', { ...codePr, ...green, playwright: 'failure' }, 1],
    ['a cancelled Playwright', { ...codePr, ...green, playwright: 'cancelled' }, 1],
    ['a failed Playwright on a docs PR', { ...docsPr, ...green, playwright: 'failure' }, 1],
    ['a failed fast lane', { ...codePr, ...green, fast: 'failure' }, 1],
    ['a cancelled fast lane', { ...codePr, ...green, fast: 'cancelled' }, 1],
    ['a skipped fast lane', { ...docsPr, ...skipped, fast: 'skipped' }, 1],
    [
      'a failed changes job',
      { event: 'pull_request', code: '', ...skipped, changes: 'failure' },
      1,
    ],
  ])('ci-light-gate: %s', (_name, run, status) => {
    const gate = ci['ci-light-gate'];
    expect(gate.needs).toEqual(['changes', 'fast', 'playwright']);
    const values: Record<string, string> = {
      'github.event_name': run.event,
      'needs.changes.outputs.code': run.code,
      'needs.changes.result': run.changes,
      'needs.fast.result': run.fast,
      'needs.playwright.result': run.playwright,
    };
    const script = gate.steps[0].run.replace(
      /\$\{\{ ([\w.]+) \}\}/g,
      (_match: string, expression: string) => values[expression],
    );
    expect(spawnSync('bash', ['-c', script]).status).toBe(status);
  });
});
