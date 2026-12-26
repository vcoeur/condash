/**
 * End-to-end install tests against the shipped conception-template skill tree
 * (read-only fixture) writing into a tmp dest. condash places the skill source
 * layout verbatim — no compile to per-harness dirs.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSkills } from './skills';
import { MANIFEST_RELPATH, readManifest } from './install-shared';
import type { OutputContext } from '../output';
import { captureStdout } from './test-helpers';

const TEMPLATE_ROOT = resolve(__dirname, '..', '..', '..', 'conception-template');

let dest: string;

beforeEach(async () => {
  dest = await fs.mkdtemp(join(tmpdir(), 'skills-install-'));
});

afterEach(async () => {
  await fs.rm(dest, { recursive: true, force: true });
});

function ctx(): OutputContext {
  return { json: true, ndjson: false, quiet: true, noColor: true };
}

async function install(
  extra: { force?: boolean; prune?: boolean; dryRun?: boolean; skills?: string[] } = {},
  output: OutputContext = ctx(),
): Promise<void> {
  process.env.CONDASH_TEMPLATE_ROOT = TEMPLATE_ROOT;
  await runSkills(
    'install',
    {
      noun: 'skills',
      verb: 'install',
      positional: extra.skills ?? [],
      flags: {
        dest,
        ...(extra.force ? { force: true } : {}),
        ...(extra.prune ? { prune: true } : {}),
        ...(extra.dryRun ? { 'dry-run': true } : {}),
      },
    },
    output,
  );
}

/** `skills status` rows for the tmp dest, straight off the JSON envelope. */
async function statusRows(): Promise<{ skill: string; file: string; state: string }[]> {
  process.env.CONDASH_TEMPLATE_ROOT = TEMPLATE_ROOT;
  const chunks: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  try {
    await runSkills(
      'status',
      { noun: 'skills', verb: 'status', positional: [], flags: { dest } },
      ctx(),
    );
  } finally {
    process.stdout.write = write;
  }
  const envelope = JSON.parse(chunks.join('')) as {
    data: { items: { skill: string; file: string; state: string }[] };
  };
  return envelope.data.items;
}

/** Add a manifest entry for a file the bundle does not ship — a layout ghost. */
async function seedGhostEntry(skill: string, relPath: string): Promise<void> {
  const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
    skills: Record<string, { source: Record<string, { sha256: string; shippedVersion: string }> }>;
  };
  manifest.skills[skill] ??= { source: {} };
  manifest.skills[skill].source[relPath] = { sha256: 'b'.repeat(64), shippedVersion: '3.35.2' };
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
}

describe('condash skills install (verbatim placement)', () => {
  it('places skill sources under .agents/skills/ and does not compile', async () => {
    await install();

    // `pr` ships SKILL.md (frontmatter + body) + a Claude overlay.
    const prSkill = await fs.readFile(join(dest, '.agents/skills/pr/SKILL.md'), 'utf8');
    expect(prSkill).toMatch(/^---\n/);
    expect(prSkill).toContain('name: pr');
    expect(prSkill).toContain('description:');
    expect(prSkill).toMatch(/# \/pr/);

    const prOverlay = await fs.readFile(join(dest, '.agents/skills/pr/SKILL.claude.md'), 'utf8');
    expect(prOverlay).toContain('allowed-tools:');

    // No compile to per-harness dirs.
    await expect(fs.access(join(dest, '.claude/skills'))).rejects.toThrow();
    await expect(fs.access(join(dest, '.kimi/skills'))).rejects.toThrow();
  });

  it('copies task files alongside SKILL.md', async () => {
    await install();
    // `projects` ships several task files (close.md, create.md, …).
    const close = await fs.readFile(join(dest, '.agents/skills/projects/close.md'), 'utf8');
    expect(close.length).toBeGreaterThan(0);
  });

  it('records source files in the v3 manifest', async () => {
    await install();
    const manifest = await readManifest(dest);
    expect(manifest).not.toBeNull();
    expect(manifest!.version).toBe(3);
    const pr = manifest!.skills.pr;
    expect(pr).toBeTruthy();
    expect(Object.keys(pr.source).sort()).toEqual(['SKILL.claude.md', 'SKILL.md']);
    for (const entry of Object.values(pr.source)) {
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('refuses to overwrite a user-edited source file without --force', async () => {
    await install();
    await fs.writeFile(join(dest, '.agents/skills/pr/SKILL.md'), 'tampered\n');
    await expect(install()).rejects.toThrow(/refused/);
  });

  it('--force overrides refuse-on-edit and restores shipped content', async () => {
    await install();
    await fs.writeFile(join(dest, '.agents/skills/pr/SKILL.md'), '# Tampered\n');
    await install({ force: true });
    const body = await fs.readFile(join(dest, '.agents/skills/pr/SKILL.md'), 'utf8');
    expect(body).toMatch(/# \/pr/); // shipped content restored
  });

  it('is idempotent — a second install leaves sources byte-identical', async () => {
    await install();
    const before = await fs.readFile(join(dest, '.agents/skills/pr/SKILL.md'));
    await install();
    const after = await fs.readFile(join(dest, '.agents/skills/pr/SKILL.md'));
    expect(before.equals(after)).toBe(true);
  });

  it('migrates a v1 manifest in-place without error', async () => {
    const manifestPath = join(dest, '.claude/skills', MANIFEST_RELPATH);
    await fs.mkdir(dirname(manifestPath), { recursive: true });
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          version: 1,
          skills: { pr: { files: { 'SKILL.md': { sha256: 'x', shippedVersion: '2.27.0' } } } },
          templates: { 'AGENTS.md': { region: 'General', sha256: 'y', shippedVersion: '2.27.0' } },
        },
        null,
        2,
      ),
    );
    await install();
    const manifest = await readManifest(dest);
    expect(manifest!.version).toBe(3);
    // The v1 skills section is discarded; the v1 templates section carries
    // forward into the v3 `files` namespace.
    expect(manifest!.files).toBeDefined();
    expect(manifest!.files!['AGENTS.md']).toBeTruthy();
    // pr is re-tracked from its new source layout.
    expect(manifest!.skills.pr.source['SKILL.md']).toBeTruthy();
  });

  it('migrates a v2 manifest with `templates` to v3 `files`', async () => {
    const manifestPath = join(dest, '.claude/skills', MANIFEST_RELPATH);
    await fs.mkdir(dirname(manifestPath), { recursive: true });
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          version: 2,
          skills: {},
          templates: {
            'AGENTS.md': { region: 'General', sha256: 'y'.repeat(64), shippedVersion: '2.30.0' },
          },
        },
        null,
        2,
      ),
    );
    await install();
    const manifest = await readManifest(dest);
    expect(manifest!.version).toBe(3);
    expect(manifest!.files!['AGENTS.md']).toBeTruthy();
    expect((manifest as unknown as { templates?: unknown }).templates).toBeUndefined();
  });

  it('reports a manifest entry the bundle no longer ships as source-missing, not missing', async () => {
    // An entry from a superseded layout (`body.md`, `spec.yaml`, …) is absent
    // from disk *and* from the bundle. Reporting it as `missing` read like real
    // drift and padded the output enough to bury genuine `outdated` rows.
    await install();
    await seedGhostEntry('knowledge', 'body.md');
    const rows = await statusRows();
    const ghost = rows.find((r) => r.skill === 'knowledge' && r.file === 'body.md');
    expect(ghost?.state).toBe('source-missing');
    expect(rows.filter((r) => r.state === 'missing')).toEqual([]);
  });

  /** Turn the install into one of an older condash, whose `notes` skill had these files. */
  async function seedOlderNotesSkill(files: Record<string, string>): Promise<void> {
    const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
      skills: Record<string, { source: Record<string, unknown> }>;
    };
    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(join(dest, '.agents/skills/notes', name), content, 'utf8');
      manifest.skills.notes.source[name] = {
        sha256: createHash('sha256').update(content).digest('hex'),
        shippedVersion: '4.100.0',
      };
    }
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  }

  it('upgrades a skill: replaces changed files and deletes the ones no longer shipped', async () => {
    await install();
    const skillDir = join(dest, '.agents/skills/notes');
    const shippedSkill = await fs.readFile(join(skillDir, 'SKILL.md'), 'utf8');
    await seedOlderNotesSkill({
      'SKILL.md': '# older text\n',
      'blocks.md': '# blocks\n',
      'svg.md': '# svg\n',
    });
    await fs.rm(join(skillDir, 'classes.md'));
    await fs.writeFile(join(skillDir, 'ours.md'), 'written by the team\n', 'utf8');

    await install();

    expect(await fs.readFile(join(skillDir, 'SKILL.md'), 'utf8')).toBe(shippedSkill);
    const names = await fs.readdir(skillDir);
    expect(names).toContain('classes.md');
    expect(names).toContain('ours.md');
    expect(names).not.toContain('blocks.md');
    expect(names).not.toContain('svg.md');
    const rows = (await statusRows()).filter((row) => row.skill === 'notes');
    expect(rows.filter((row) => row.state !== 'unchanged')).toEqual([]);
  });

  it('keeps a file that is no longer shipped when the user changed it, even with --force', async () => {
    await install();
    await seedOlderNotesSkill({ 'blocks.md': '# blocks\n' });
    const edited = join(dest, '.agents/skills/notes/blocks.md');
    await fs.writeFile(edited, '# blocks, with our notes\n', 'utf8');

    for (const flags of [{}, { force: true }]) {
      await install(flags);
      expect(await fs.readFile(edited, 'utf8')).toContain('our notes');
      expect(await statusRows()).toContainEqual(
        expect.objectContaining({ file: 'blocks.md', state: 'source-missing' }),
      );
    }
    await install({ prune: true });
    expect(await fs.readFile(edited, 'utf8')).toContain('our notes');
    expect(await statusRows()).not.toContainEqual(expect.objectContaining({ file: 'blocks.md' }));
  });

  it('deletes nothing with --dry-run, and nothing outside the folder of the skill', async () => {
    await install();
    await seedOlderNotesSkill({ 'blocks.md': '# blocks\n', '../../mine.md': 'mine\n' });
    await install({ dryRun: true });
    await expect(fs.access(join(dest, '.agents/skills/notes/blocks.md'))).resolves.toBeUndefined();
    await install();
    await expect(fs.access(join(dest, '.agents/mine.md'))).resolves.toBeUndefined();
  });

  it.each([{}, { prune: true }])(
    'keeps the dropped files of a skill while one of its files is refused: %o',
    async (flags) => {
      await install();
      await seedOlderNotesSkill({ 'blocks.md': '# blocks\n' });
      const skill = join(dest, '.agents/skills/notes/SKILL.md');
      const dropped = join(dest, '.agents/skills/notes/blocks.md');
      await fs.writeFile(skill, 'Our text, which links to [blocks](blocks.md).\n', 'utf8');

      const { stdout, threw } = await captureStdout(() =>
        install(flags, { ...ctx(), json: false, quiet: false }),
      );
      expect((threw as Error).message).toMatch(/1 item\(s\) refused/);
      expect(stdout).toMatch(/left on disk because .* was refused \(1\):\n.*notes\/blocks\.md/);
      expect(stdout).not.toContain('Sources removed');
      expect(await fs.readFile(dropped, 'utf8')).toBe('# blocks\n');

      await install({ force: true });
      await expect(fs.access(dropped)).rejects.toThrow();
    },
  );

  it.each(['old', ''])('keeps a dropped path that is a directory: "%s"', async (relPath) => {
    await install();
    await seedGhostEntry('notes', relPath);
    const directory = join(dest, '.agents/skills/notes', relPath);
    await fs.mkdir(directory, { recursive: true });
    await install();
    expect((await fs.stat(directory)).isDirectory()).toBe(true);
    expect(await statusRows()).toContainEqual(
      expect.objectContaining({ file: relPath, state: 'source-missing' }),
    );
  });

  it('deletes nothing through a linked folder that leads outside the skill', async () => {
    await install();
    const outside = join(dest, 'shared');
    await fs.mkdir(outside);
    await fs.symlink(outside, join(dest, '.agents/skills/notes/linked'));
    await seedOlderNotesSkill({ 'linked/ours.md': 'ours\n' });
    await install();
    expect(await fs.readFile(join(outside, 'ours.md'), 'utf8')).toBe('ours\n');
  });

  it('--prune with a skill name leaves the entries of the other skills', async () => {
    await install();
    await seedOlderNotesSkill({ 'blocks.md': '# blocks\n' });
    await seedGhostEntry('retired', 'SKILL.md');
    await install({ skills: ['pr'], prune: true });
    const { skills } = (await readManifest(dest))!;
    expect(skills.notes.source['blocks.md']).toBeTruthy();
    expect(skills.retired).toBeTruthy();

    await install();
    await expect(fs.access(join(dest, '.agents/skills/notes/blocks.md'))).rejects.toThrow();
  });

  it('--prune drops a stale per-file entry under a still-shipped skill', async () => {
    await install();
    await seedGhostEntry('knowledge', 'body.md');
    await install({ prune: true });
    const manifest = await readManifest(dest);
    expect(manifest!.skills.knowledge.source['body.md']).toBeUndefined();
    // The skill itself survives — only the entry for the unshipped file goes.
    expect(manifest!.skills.knowledge.source['SKILL.md']).toBeTruthy();
    expect(await statusRows()).not.toContainEqual(expect.objectContaining({ file: 'body.md' }));
  });

  it('--prune removes the source directory of a skill the bundle dropped', async () => {
    await install();
    // Simulate a skill that shipped once and is gone from the current bundle:
    // on disk under .agents/skills/, tracked in the manifest, unmodified.
    const retiredDir = join(dest, '.agents/skills/tidy');
    await fs.mkdir(retiredDir, { recursive: true });
    const body = '# /tidy\n';
    await fs.writeFile(join(retiredDir, 'SKILL.md'), body, 'utf8');
    const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
      skills: Record<string, { source: Record<string, unknown> }>;
    };
    manifest.skills.tidy = {
      source: {
        'SKILL.md': {
          sha256: createHash('sha256').update(body).digest('hex'),
          shippedVersion: '3.35.2',
        },
      },
    };
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    await install({ prune: true });

    await expect(fs.access(retiredDir)).rejects.toThrow();
    const after = await readManifest(dest);
    expect(after!.skills.tidy).toBeUndefined();
  });

  it("--prune keeps a dropped skill's directory when a file in it was edited", async () => {
    await install();
    const retiredDir = join(dest, '.agents/skills/tidy');
    await fs.mkdir(retiredDir, { recursive: true });
    await fs.writeFile(join(retiredDir, 'SKILL.md'), '# /tidy — my own version\n', 'utf8');
    const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as {
      skills: Record<string, { source: Record<string, unknown> }>;
    };
    // Hash of the *shipped* content, not what is on disk → locally edited.
    manifest.skills.tidy = {
      source: { 'SKILL.md': { sha256: 'c'.repeat(64), shippedVersion: '3.35.2' } },
    };
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    await install({ prune: true });

    // The edit survives; only the manifest entry is dropped.
    const kept = await fs.readFile(join(retiredDir, 'SKILL.md'), 'utf8');
    expect(kept).toContain('my own version');
  });

  describe('a conception with the `visual` skill of an older condash', () => {
    const OLD_FILES = {
      'SKILL.md': '# /visual\n\nRead [classes](classes.md).\n',
      'SKILL.claude.md': '---\nallowed-tools: Read\n---\n',
      'classes.md': '# classes\n',
    };
    const human = { ...ctx(), json: false, quiet: false };
    let oldDir: string;

    /** An install from before `notes` was shipped. */
    async function installOlder(): Promise<void> {
      await install();
      await fs.rm(join(dest, '.agents/skills/notes'), { recursive: true });
      oldDir = join(dest, '.agents/skills/visual');
      await fs.mkdir(oldDir);
      const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
      const manifest = (await readManifest(dest))!;
      delete manifest.skills.notes;
      manifest.skills.visual = { source: {} };
      for (const [name, content] of Object.entries(OLD_FILES)) {
        await fs.writeFile(join(oldDir, name), content, 'utf8');
        manifest.skills.visual.source[name] = {
          sha256: createHash('sha256').update(content).digest('hex'),
          shippedVersion: '4.100.0',
        };
      }
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    }

    async function upgrade(flags: Parameters<typeof install>[0] = {}): Promise<string> {
      const { stdout, threw } = await captureStdout(() => install(flags, human));
      expect(threw).toBeUndefined();
      return stdout;
    }

    it('replaces it with `notes` when nothing was edited', async () => {
      await installOlder();
      const stdout = await upgrade();
      expect(stdout).toContain(
        `/visual is no longer shipped; /notes replaces it. Folder removed: ${oldDir}`,
      );
      await expect(fs.access(oldDir)).rejects.toThrow();
      await expect(fs.access(join(dest, '.agents/skills/notes/SKILL.md'))).resolves.toBeUndefined();
      expect((await readManifest(dest))!.skills.visual).toBeUndefined();
      expect((await statusRows()).filter((row) => row.state !== 'unchanged')).toEqual([]);
      expect(await upgrade()).not.toContain('visual');
    });

    it.each(['classes.md', 'SKILL.md'])('keeps all its files when %s is edited', async (name) => {
      await installOlder();
      await fs.writeFile(join(oldDir, name), 'our text\n', 'utf8');
      await fs.writeFile(join(oldDir, 'ours.md'), 'ours\n', 'utf8');
      const files = [...Object.keys(OLD_FILES), 'ours.md'].sort();

      for (const flags of [{}, {}, { force: true }, { prune: true }]) {
        const stdout = await upgrade(flags);
        expect(stdout).toContain(`You changed it, so all its files stay in ${oldDir}:\n`);
        expect(stdout).toContain(`  · ${name}  (edited)\n`);
        expect(stdout).toContain('  · SKILL.claude.md  (not edited)\n');
        expect(stdout).toContain('then delete the folder.');
        expect((await fs.readdir(oldDir)).sort()).toEqual(files);
        expect(await fs.readFile(join(oldDir, name), 'utf8')).toBe('our text\n');
      }
      // --prune stopped the tracking of all of them, so none is deleted later.
      expect(await upgrade()).toContain('condash has no record of installing');
      expect((await fs.readdir(oldDir)).sort()).toEqual(files);
    });

    it('deletes the rest once the edited file is gone', async () => {
      await installOlder();
      await fs.writeFile(join(oldDir, 'classes.md'), 'our text\n', 'utf8');
      await upgrade();
      await fs.rm(join(oldDir, 'classes.md'));
      expect(await upgrade()).toContain('Folder removed');
      await expect(fs.access(oldDir)).rejects.toThrow();
    });

    it('keeps a file that the user added, and says so once', async () => {
      await installOlder();
      await fs.writeFile(join(oldDir, 'ours.md'), 'ours\n', 'utf8');
      expect(await upgrade()).toContain('  · ours.md  (not installed by condash)\n');
      expect(await fs.readdir(oldDir)).toEqual(['ours.md']);
      expect(await upgrade()).not.toContain('visual');
      expect(await fs.readFile(join(oldDir, 'ours.md'), 'utf8')).toBe('ours\n');
    });

    it('neither deletes nor follows a link in the folder', async () => {
      await installOlder();
      const outside = join(dest, 'shared');
      await fs.mkdir(outside);
      await fs.writeFile(join(outside, 'classes.md'), OLD_FILES['classes.md'], 'utf8');
      await fs.rm(join(oldDir, 'classes.md'));
      await fs.symlink(join(outside, 'classes.md'), join(oldDir, 'classes.md'));
      await fs.symlink(outside, join(oldDir, 'linked'));
      const stdout = await upgrade();
      expect(stdout).toContain('  · classes.md  (a link)\n  · linked  (a link)\n');
      expect((await fs.readdir(oldDir)).sort()).toEqual(
        [...Object.keys(OLD_FILES), 'linked'].sort(),
      );
      expect(await fs.readdir(outside)).toEqual(['classes.md']);
    });

    it('leaves a folder that is itself a link alone', async () => {
      await installOlder();
      const outside = join(dest, 'shared');
      await fs.rename(oldDir, outside);
      await fs.symlink(outside, oldDir);
      expect(await upgrade()).toContain(`it is a link or a file: ${oldDir}`);
      expect((await fs.lstat(oldDir)).isSymbolicLink()).toBe(true);
      expect((await fs.readdir(outside)).sort()).toEqual(Object.keys(OLD_FILES).sort());
    });

    it('deletes nothing with --dry-run, or when other skills are named', async () => {
      await installOlder();
      const stdout = await upgrade({ dryRun: true });
      expect(stdout).toContain(`Folder that would be removed: ${oldDir}`);
      expect(stdout).toContain('Sources that would be removed, no longer shipped (3):');
      await upgrade({ skills: ['notes'] });
      expect((await fs.readdir(oldDir)).sort()).toEqual(Object.keys(OLD_FILES).sort());
    });

    it('stays while a `notes` skill of the user keeps its replacement out', async () => {
      await installOlder();
      const own = join(dest, '.agents/skills/notes/SKILL.md');
      await fs.mkdir(dirname(own));
      await fs.writeFile(own, '# our notes\n', 'utf8');
      for (const flags of [{ dryRun: true }, {}, { prune: true }]) {
        const { stdout, threw } = await captureStdout(() => install(flags, human));
        expect((threw as Error).message).toMatch(/1 item\(s\) refused/);
        expect(stdout).toContain('notes/SKILL.md  (present but not tracked by manifest)');
        expect(stdout).toContain(`But /notes was refused, so /visual stays in ${oldDir}.`);
        expect(stdout).toContain('rename it, then install again');
        expect(await fs.readFile(own, 'utf8')).toBe('# our notes\n');
        expect((await fs.readdir(oldDir)).sort()).toEqual(Object.keys(OLD_FILES).sort());
      }

      await fs.rename(dirname(own), join(dest, '.agents/skills/our-notes'));
      expect(await upgrade()).toContain('Folder removed');
      await expect(fs.access(oldDir)).rejects.toThrow();
    });

    it('reports a folder that the manifest does not know, and never deletes it', async () => {
      await installOlder();
      await fs.rm(join(dest, '.agents', MANIFEST_RELPATH));
      for (const flags of [{}, { force: true, prune: true }]) {
        const stdout = await upgrade(flags);
        expect(stdout).toContain(`condash has no record of installing ${oldDir}, so it stays.`);
        expect(stdout).toContain('Delete the folder if you did not change it.');
        expect((await fs.readdir(oldDir)).sort()).toEqual(Object.keys(OLD_FILES).sort());
      }
    });

    it('treats a manifest entry without content as a file of the user', async () => {
      await installOlder();
      const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      manifest.skills.visual.source['classes.md'] = null;
      await fs.writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
      expect(await upgrade()).toContain('  · classes.md  (not installed by condash)\n');
      expect(await fs.readdir(oldDir)).toEqual(['classes.md']);
    });
  });

  it('deletes nothing for a skill name in the manifest that is a path', async () => {
    await install();
    const skillsDir = join(dest, '.agents/skills');
    const outside = join(dest, 'shared');
    await fs.mkdir(outside);
    await fs.writeFile(join(outside, 'ours.md'), 'ours\n', 'utf8');
    await fs.symlink(outside, join(skillsDir, 'linked'));
    const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
    const manifest = (await readManifest(dest))!;
    const sha256 = createHash('sha256').update('ours\n').digest('hex');
    const ours = { source: { 'ours.md': { sha256, shippedVersion: '4.100.0' } } };
    for (const name of ['linked/', '../../shared', '', '.', '..']) manifest.skills[name] = ours;
    manifest.skills['projects/'] = manifest.skills.projects;
    await fs.writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
    const before = await fs.readdir(join(skillsDir, 'projects'));

    const { stdout } = await captureStdout(() => install({}, { ...ctx(), json: false }));

    expect(stdout).not.toContain('Sources removed');
    expect(await fs.readdir(outside)).toEqual(['ours.md']);
    expect(await fs.readdir(join(skillsDir, 'projects'))).toEqual(before);
  });

  it('leaves a conception-local skill alone', async () => {
    // A skill the conception wrote itself is never in the manifest, so no
    // prune path may reason from "absent from the shipped set".
    await install();
    const localDir = join(dest, '.agents/skills/toggl');
    await fs.mkdir(localDir, { recursive: true });
    await fs.writeFile(join(localDir, 'SKILL.md'), '# /toggl\n', 'utf8');
    await install({ prune: true });
    await expect(fs.access(join(localDir, 'SKILL.md'))).resolves.toBeUndefined();
  });

  it('ships a Claude overlay for every shipped skill that shells out to condash', async () => {
    // A skill whose documented path runs `condash …` needs an `allowed-tools`
    // grant, or every call it wraps raises a permission prompt. `applications`
    // and the notes skill shipped without one for several releases; this keeps the
    // grant and the shell-out from drifting apart again.
    await install();
    const skillsDir = join(dest, '.agents/skills');
    const names = (await fs.readdir(skillsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(names.length).toBeGreaterThan(0);

    const missing: string[] = [];
    for (const name of names) {
      const files = await fs.readdir(join(skillsDir, name));
      const bodies = files.filter((f) => f.endsWith('.md') && f !== 'SKILL.claude.md');
      let shellsOut = false;
      for (const file of bodies) {
        const body = await fs.readFile(join(skillsDir, name, file), 'utf8');
        if (/```bash\n[^`]*\bcondash /.test(body)) shellsOut = true;
      }
      if (shellsOut && !files.includes('SKILL.claude.md')) missing.push(name);
    }
    expect(missing).toEqual([]);
  });

  it('normalizes a v3 manifest whose per-skill entry predates the source split', async () => {
    // The pre-v4 v3 schema tracked compiled outputs under a per-skill `files`
    // key with no `source` map. Reusing version 3 across the schema change,
    // this used to crash install with "Cannot set properties of undefined
    // (setting 'SKILL.claude.md')" — the first source file written for a skill.
    const manifestPath = join(dest, '.agents', MANIFEST_RELPATH);
    await fs.mkdir(dirname(manifestPath), { recursive: true });
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          version: 3,
          skills: {
            knowledge: {
              files: { 'SKILL.md': { sha256: 'a'.repeat(64), shippedVersion: '3.1.0' } },
            },
          },
        },
        null,
        2,
      ),
    );
    await install(); // must not throw
    const manifest = await readManifest(dest);
    expect(manifest!.version).toBe(3);
    // The stale `files` map is discarded; the entry is re-seeded from sources.
    expect(manifest!.skills.knowledge.source['SKILL.md']).toBeTruthy();
    expect((manifest!.skills.knowledge as unknown as { files?: unknown }).files).toBeUndefined();
  });
});
