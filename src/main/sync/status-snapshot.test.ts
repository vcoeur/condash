/**
 * Tests for the status-bar sync snapshot: the pure `parseRecentCommits`
 * (field split + unpushed marking) and one real-git integration of
 * `getSyncStatusSnapshot` (pending count + recent commits with no upstream).
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exec } from '../exec';
import { getUpstreamStatus, invalidateAll } from '../git-status-cache';
import { LOG_FIELD_SEP, getSyncStatusSnapshot, parseRecentCommits } from './status-snapshot';

describe('parseRecentCommits', () => {
  const line = (sha: string, subject: string, when: string): string =>
    [sha, subject, when].join(LOG_FIELD_SEP);

  it('returns an empty array for empty output', () => {
    expect(parseRecentCommits('', 0)).toEqual([]);
  });

  it('splits sha / subject / relative-time and marks the newest `ahead` unpushed', () => {
    const out = [
      line('aaa', 'newest', '1 minute ago'),
      line('bbb', 'middle', '2 hours ago'),
      line('ccc', 'oldest', '3 days ago'),
    ].join('\n');
    const commits = parseRecentCommits(out, 2);
    expect(commits).toEqual([
      { sha: 'aaa', subject: 'newest', relativeTime: '1 minute ago', pushed: false },
      { sha: 'bbb', subject: 'middle', relativeTime: '2 hours ago', pushed: false },
      { sha: 'ccc', subject: 'oldest', relativeTime: '3 days ago', pushed: true },
    ]);
  });

  it('marks every commit pushed when ahead is 0', () => {
    const out = line('aaa', 'only', 'just now');
    expect(parseRecentCommits(out, 0)).toEqual([
      { sha: 'aaa', subject: 'only', relativeTime: 'just now', pushed: true },
    ]);
  });

  it('tolerates a subject containing spaces and preserves it verbatim', () => {
    const out = line('aaa', 'feat: add a thing, and more', '5 minutes ago');
    expect(parseRecentCommits(out, 0)[0].subject).toBe('feat: add a thing, and more');
  });
});

describe('getSyncStatusSnapshot (real git)', () => {
  let repo: string;

  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), 'condash-sync-snap-'));
    await exec('git', ['init', '-b', 'main'], { cwd: repo });
    await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    await exec('git', ['config', 'user.name', 'Test'], { cwd: repo });
    writeFileSync(join(repo, 'a.txt'), 'one\n', 'utf8');
    await exec('git', ['add', 'a.txt'], { cwd: repo });
    await exec('git', ['commit', '-m', 'first commit'], { cwd: repo });
    // One uncommitted file → pendingCount 1.
    writeFileSync(join(repo, 'b.txt'), 'two\n', 'utf8');
    invalidateAll();
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('counts pending files and lists recent commits with no upstream', async () => {
    const snapshot = (await getSyncStatusSnapshot(repo))!;
    expect(snapshot.pendingCount).toBe(1);
    expect(snapshot.ahead).toBe(0);
    expect(snapshot.hasUpstream).toBe(false);
    expect(snapshot.recentCommits).toHaveLength(1);
    expect(snapshot.recentCommits[0].subject).toBe('first commit');
    // No upstream → nothing is "ahead" → the commit reads as pushed.
    expect(snapshot.recentCommits[0].pushed).toBe(true);
  });

  it('tells when git read the counts, not when they were asked for', async () => {
    invalidateAll();
    const readAt = (await getSyncStatusSnapshot(repo))!.readAt!;
    vi.spyOn(Date, 'now').mockReturnValue(readAt + 40_000);
    expect((await getSyncStatusSnapshot(repo))!.readAt).toBe(readAt);
    vi.restoreAllMocks();
  });

  it('tells a failure from a folder that git does not know', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'condash-sync-plain-'));
    expect(await getSyncStatusSnapshot(plain)).toMatchObject({ pendingCount: 0, readAt: null });
    // Git does not take this for a repository, and nothing in it was one.
    mkdirSync(join(plain, '.git', 'worktrees'), { recursive: true });
    invalidateAll();
    expect(await getSyncStatusSnapshot(plain)).toMatchObject({ pendingCount: 0, readAt: null });
    rmSync(plain, { recursive: true });
    invalidateAll();
    expect(await getSyncStatusSnapshot(plain)).toBeNull();

    const broken = join(repo, 'broken');
    mkdirSync(broken);
    await exec('git', ['init', '-b', 'main'], { cwd: broken });
    writeFileSync(join(broken, '.git', 'index'), 'not an index');
    expect(await getSyncStatusSnapshot(broken)).toBeNull();
  });
});

describe('getSyncStatusSnapshot on a repository with an upstream', () => {
  const NO_OBJECT = '1'.repeat(40);
  let work: string;
  let repo: string;
  const git = (...args: string[]) => exec('git', args, { cwd: repo });
  const spoil = (file: string, text: string): void => writeFileSync(join(repo, '.git', file), text);

  beforeEach(async () => {
    work = mkdtempSync(join(tmpdir(), 'condash-sync-upstream-'));
    repo = join(work, 'repo');
    mkdirSync(repo);
    await exec('git', ['init', '--bare', '-b', 'main', 'remote.git'], { cwd: work });
    await git('init', '-b', 'main');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('remote', 'add', 'origin', join(work, 'remote.git'));
    await git('commit', '--allow-empty', '-m', 'first');
    await git('push', '-u', 'origin', 'main');
    await git('commit', '--allow-empty', '-m', 'second');
    invalidateAll();
  });

  afterEach(() => {
    chmodSync(join(repo, '.git'), 0o755);
    rmSync(work, { recursive: true, force: true });
  });

  it('counts the commits to push', async () => {
    expect(await getSyncStatusSnapshot(repo)).toMatchObject({ ahead: 1, hasUpstream: true });
  });

  it.each<[string, () => void]>([
    ['a remote ref that is no commit id', () => spoil('refs/remotes/origin/main', 'broken\n')],
    ['a remote ref to a missing commit', () => spoil('refs/remotes/origin/main', NO_OBJECT)],
    ['a branch that is no commit id', () => spoil('refs/heads/main', 'broken\n')],
    ['a branch to a missing commit', () => spoil('refs/heads/main', NO_OBJECT)],
    ['an empty HEAD', () => spoil('HEAD', '')],
    ['a broken configuration', () => spoil('config', '[broken')],
    ['a .git that cannot be read', () => chmodSync(join(repo, '.git'), 0o000)],
  ])('answers nothing for %s', async (_name, damage) => {
    damage();
    expect(await getSyncStatusSnapshot(repo)).toBeNull();
    expect(await getUpstreamStatus(repo)).toBeNull();
  });

  it('answers nothing for a folder of a damaged repository', async () => {
    mkdirSync(join(repo, 'folder'));
    spoil('HEAD', '');
    expect(await getSyncStatusSnapshot(join(repo, 'folder'))).toBeNull();
  });

  it.each<[string, () => Promise<unknown>]>([
    ['no upstream', () => git('branch', '--unset-upstream')],
    ['a detached HEAD', () => git('checkout', '--detach')],
    ['a branch without a commit', () => git('checkout', '--orphan', 'fresh')],
    ['a HEAD on no branch', () => git('symbolic-ref', 'HEAD', 'refs/remotes/origin/main')],
    ['an upstream that is gone', () => git('update-ref', '-d', 'refs/remotes/origin/main')],
    ['an upstream that is not fetched', () => git('config', 'branch.main.merge', 'refs/other/x')],
  ])('still counts the changes with %s', async (_name, prepare) => {
    writeFileSync(join(repo, 'changed.txt'), 'text');
    await prepare();
    expect(await getSyncStatusSnapshot(repo)).toMatchObject({
      pendingCount: 1,
      ahead: 0,
      hasUpstream: false,
      readAt: expect.any(Number),
    });
  });

  it('still counts the changes of a clone made empty, once it has fetched', async () => {
    await exec('git', ['init', '--bare', '-b', 'main', 'empty.git'], { cwd: work });
    await exec('git', ['clone', 'empty.git', 'clone'], { cwd: work });
    await git('push', join(work, 'empty.git'), 'main');
    const clone = join(work, 'clone');
    await exec('git', ['fetch'], { cwd: clone });
    writeFileSync(join(clone, 'changed.txt'), 'text');
    expect(await getSyncStatusSnapshot(clone)).toMatchObject({
      pendingCount: 1,
      ahead: 0,
      hasUpstream: false,
      readAt: expect.any(Number),
    });
  });
});
