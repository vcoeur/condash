/**
 * Unit tests for the shipped-skills sync aggregate. Each case builds a shipped
 * source tree + an installed `.agents/skills` tree (+ optional manifest) in a
 * tmpdir and asserts the classification the status-bar indicator reads.
 */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  promises as fsPromises,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSkillsSyncHashMemo, getSkillsSyncStatus } from './skills-sync-status';

/** The version that `writeManifest` records. */
const RUNNING = '4.79.0';

let root: string;
let shippedRoot: string;
let dest: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'condash-skills-sync-'));
  shippedRoot = join(root, 'shipped');
  dest = join(root, 'conception');
  // The hash memo is module-level; each test builds a fresh tree and must not
  // inherit entries from a previous test's (now deleted) tmpdir.
  clearSkillsSyncHashMemo();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text)).digest('hex');
}

/** Write `content` to a nested path, creating parent dirs. */
function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** Shipped source: skill `foo` with SKILL.md + extra.md. */
function shipFoo(skillMd: string, extraMd: string): void {
  put(join(shippedRoot, 'foo', 'SKILL.md'), skillMd);
  put(join(shippedRoot, 'foo', 'extra.md'), extraMd);
}

/** Installed copy under `<dest>/.agents/skills/foo/<rel>`. */
function install(rel: string, content: string): void {
  put(join(dest, '.agents', 'skills', 'foo', rel), content);
}

/** Write the install manifest with per-file shas for skill `foo`. */
function writeManifest(files: Record<string, string>): void {
  const source: Record<string, { sha256: string; shippedVersion: string }> = {};
  for (const [rel, content] of Object.entries(files)) {
    source[rel] = { sha256: sha256(content), shippedVersion: RUNNING };
  }
  put(
    join(dest, '.agents', '.condash-skills.json'),
    JSON.stringify({ version: 1, skills: { foo: { source } } }),
  );
}

describe('getSkillsSyncStatus', () => {
  it('reports not-installed when nothing is on disk', async () => {
    shipFoo('a', 'b');
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(status).toEqual({
      newer: null,
      installed: false,
      shippedTotal: 2,
      needsInstall: 2,
      edited: 0,
      synced: false,
    });
  });

  it('is synced when disk matches the shipped bytes', async () => {
    shipFoo('a', 'b');
    install('SKILL.md', 'a');
    install('extra.md', 'b');
    writeManifest({ 'SKILL.md': 'a', 'extra.md': 'b' });
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(status).toEqual({
      newer: null,
      installed: true,
      shippedTotal: 2,
      needsInstall: 0,
      edited: 0,
      synced: true,
    });
  });

  it('flags a missing shipped file as needing install', async () => {
    shipFoo('a', 'b');
    install('SKILL.md', 'a'); // extra.md absent
    writeManifest({ 'SKILL.md': 'a', 'extra.md': 'b' });
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(status.installed).toBe(true);
    expect(status.needsInstall).toBe(1);
    expect(status.edited).toBe(0);
    expect(status.synced).toBe(false);
  });

  it('flags an outdated file (matches manifest, shipped moved on) as needing install', async () => {
    // Installed the OLD version (manifest records OLD); shipped is now NEW.
    shipFoo('NEW', 'b');
    install('SKILL.md', 'OLD');
    install('extra.md', 'b');
    writeManifest({ 'SKILL.md': 'OLD', 'extra.md': 'b' });
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(status.needsInstall).toBe(1);
    expect(status.edited).toBe(0);
    expect(status.synced).toBe(false);
  });

  it('flags a locally-edited file as edited, not needing install', async () => {
    // Manifest records the shipped version; disk differs from both → edited.
    shipFoo('SHIPPED', 'b');
    install('SKILL.md', 'EDITED');
    install('extra.md', 'b');
    writeManifest({ 'SKILL.md': 'SHIPPED', 'extra.md': 'b' });
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(status.needsInstall).toBe(0);
    expect(status.edited).toBe(1);
    expect(status.synced).toBe(true); // edited alone does not break sync
  });

  it('treats a missing shipped source as nothing to install', async () => {
    // No shipped root on disk at all.
    const status = await getSkillsSyncStatus(join(root, 'absent'), dest, RUNNING);
    expect(status).toEqual({
      newer: null,
      installed: false,
      shippedTotal: 0,
      needsInstall: 0,
      edited: 0,
      synced: false,
    });
  });

  it('is installed (manifest present) even before any file compare', async () => {
    shipFoo('a', 'b');
    install('SKILL.md', 'a');
    install('extra.md', 'b');
    // No manifest, but files match shipped → still synced via on-disk match.
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(status.installed).toBe(true);
    expect(status.synced).toBe(true);
  });
});

describe('getSkillsSyncStatus — skills from a newer condash', () => {
  it('counts none of its files, and stops once condash is updated', async () => {
    mkdirSync(dest);
    execFileSync('git', ['init', '--quiet'], { cwd: dest });
    shipFoo('OLD', 'dropped by the newer condash');
    install('SKILL.md', 'NEW');
    writeManifest({ 'SKILL.md': 'NEW' });

    const older = await getSkillsSyncStatus(shippedRoot, dest, '4.78.2');
    expect(older).toMatchObject({
      newer: { installed: RUNNING, running: '4.78.2' },
      needsInstall: 0,
      edited: 0,
      synced: false,
    });

    shipFoo('NEW', 'b');
    install('extra.md', 'b');
    const updated = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(updated).toMatchObject({ newer: null, needsInstall: 0, synced: true });
  });

  it('counts a missing file that an install would write', async () => {
    shipFoo('OLD', 'b');
    install('SKILL.md', 'NEW');
    writeManifest({ 'SKILL.md': 'NEW' });
    // No git repository: nothing is shared, so an install writes it.
    const status = await getSkillsSyncStatus(shippedRoot, dest, '4.78.2');
    expect(status.newer).not.toBeNull();
    expect(status.needsInstall).toBe(1);
  });

  it('reads the version that AGENTS.md names, while the text differs', async () => {
    shippedRoot = join(root, 'template', '.agents', 'skills');
    shipFoo('a', 'b');
    install('SKILL.md', 'a');
    install('extra.md', 'b');
    const agentsMd = (text: string, version = ''): string =>
      `${text}\n${version}<!-- end condash agents -->\n`;
    put(join(root, 'template', 'AGENTS.md'), agentsMd('old'));
    const line = `<!-- condash version: ${RUNNING} -->\n`;

    put(join(dest, 'AGENTS.md'), agentsMd('new', line));
    const older = await getSkillsSyncStatus(shippedRoot, dest, '4.78.2');
    expect(older.newer).toEqual({ installed: RUNNING, running: '4.78.2' });

    put(join(dest, 'AGENTS.md'), agentsMd('old', line));
    expect((await getSkillsSyncStatus(shippedRoot, dest, '4.78.2')).newer).toBeNull();
  });

  it('counts them as before for a development build', async () => {
    shipFoo('OLD', 'b');
    install('SKILL.md', 'NEW');
    install('extra.md', 'b');
    writeManifest({ 'SKILL.md': 'NEW', 'extra.md': 'b' });
    const status = await getSkillsSyncStatus(shippedRoot, dest, '0.0.0');
    expect(status).toMatchObject({ newer: null, needsInstall: 1 });
  });
});

describe('getSkillsSyncStatus — mtime+size hash memo (B1b)', () => {
  /** readFile calls on skill content files (the manifest read is separate
   *  and stays uncached). */
  function skillFileReads(spy: { mock: { calls: unknown[][] } }): string[] {
    const installedRoot = join(dest, '.agents', 'skills');
    return spy.mock.calls
      .map((call) => String(call[0]))
      .filter((p) => p.startsWith(shippedRoot) || p.startsWith(installedRoot));
  }

  function seedSynced(): void {
    shipFoo('a', 'b');
    install('SKILL.md', 'a');
    install('extra.md', 'b');
    writeManifest({ 'SKILL.md': 'a', 'extra.md': 'b' });
  }

  it('a second poll re-reads no skill file — one stat each, no re-hash', async () => {
    seedSynced();
    const first = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(first.synced).toBe(true);
    const readSpy = vi.spyOn(fsPromises, 'readFile');
    const second = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    expect(second.synced).toBe(true);
    expect(skillFileReads(readSpy)).toEqual([]);
  });

  it('re-hashes a file whose mtime moved with content and size unchanged', async () => {
    seedSynced();
    await getSkillsSyncStatus(shippedRoot, dest, RUNNING); // prime the memo
    const target = join(shippedRoot, 'foo', 'SKILL.md');
    const before = statSync(target);
    utimesSync(target, before.atime, new Date(before.mtimeMs + 5_000));
    const readSpy = vi.spyOn(fsPromises, 'readFile');
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    // Same bytes → same classification; only the hash recomputed.
    expect(status.synced).toBe(true);
    expect(skillFileReads(readSpy)).toEqual([target]);
  });

  it('re-hashes a file whose size changed at an unchanged mtime', async () => {
    seedSynced();
    await getSkillsSyncStatus(shippedRoot, dest, RUNNING); // prime the memo
    const target = join(dest, '.agents', 'skills', 'foo', 'SKILL.md');
    const before = statSync(target);
    writeFileSync(target, 'locally edited, and longer');
    utimesSync(target, before.atime, before.mtime); // pin the mtime
    const readSpy = vi.spyOn(fsPromises, 'readFile');
    const status = await getSkillsSyncStatus(shippedRoot, dest, RUNNING);
    // Differs from shipped AND from the manifest sha → locally edited.
    expect(status.edited).toBe(1);
    expect(skillFileReads(readSpy)).toEqual([target]);
  });
});
