/**
 * Install tests for the top-level branch of `condash skills install`:
 * the `AGENTS.md` marker-region writer, verbatim skill placement (no compile),
 * the shipped-files lane (one whole file, the knowledge-retrieve hook),
 * and the v2 → v3 manifest namespace rename (`templates` → `files`).
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSkills } from './skills';
import { AGENTS_MD_MARKER, SHIPPED_FILES } from './files';
import { MANIFEST_RELPATH, readManifest } from './install-shared';
import type { OutputContext } from '../output';

const TEMPLATE_ROOT = resolve(__dirname, '..', '..', '..', 'conception-template');

let dest: string;

beforeEach(async () => {
  dest = await fs.mkdtemp(join(tmpdir(), 'files-install-'));
});

afterEach(async () => {
  await fs.rm(dest, { recursive: true, force: true });
});

function ctx(): OutputContext {
  return { json: true, ndjson: false, quiet: true, noColor: true };
}

async function install(
  positional: string[] = [],
  flags: Record<string, unknown> = {},
): Promise<void> {
  process.env.CONDASH_TEMPLATE_ROOT = TEMPLATE_ROOT;
  await runSkills(
    'install',
    { noun: 'skills', verb: 'install', positional, flags: { dest, ...flags } },
    ctx(),
  );
}

describe('condash skills install — skill placement (no compile)', () => {
  it('places the skill source layout verbatim under .agents/skills/<name>/', async () => {
    await install();
    const skillMd = await fs.readFile(join(dest, '.agents/skills/projects/SKILL.md'), 'utf8');
    expect(skillMd).toContain('name: projects');
    expect(skillMd).toContain('description:');
    // A task file ships alongside.
    await fs.access(join(dest, '.agents/skills/projects/close.md'));
    // The Claude overlay ships as a sibling, not merged.
    await fs.access(join(dest, '.agents/skills/projects/SKILL.claude.md'));
  });

  it('does not compile skills to per-harness dirs', async () => {
    await install();
    await expect(fs.access(join(dest, '.claude/skills'))).rejects.toThrow();
    await expect(fs.access(join(dest, '.kimi/skills'))).rejects.toThrow();
    await expect(fs.access(join(dest, '.opencode/skills'))).rejects.toThrow();
  });

  it('does not write any compiled agent-config or opencode.json', async () => {
    await install();
    await expect(fs.access(join(dest, '.claude/CLAUDE.md'))).rejects.toThrow();
    await expect(fs.access(join(dest, '.kimi/AGENTS.md'))).rejects.toThrow();
    await expect(fs.access(join(dest, 'opencode.json'))).rejects.toThrow();
  });
});

describe('condash skills install — AGENTS.md marker region', () => {
  it('creates AGENTS.md with the head, marker, and Specifics stub on a fresh install', async () => {
    await install();
    const agents = await fs.readFile(join(dest, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('## General');
    expect(agents).toContain(AGENTS_MD_MARKER);
    expect(agents).toContain('## Specifics');
    // Head sits above the marker; Specifics below it.
    expect(agents.indexOf('## General')).toBeLessThan(agents.indexOf(AGENTS_MD_MARKER));
    expect(agents.indexOf(AGENTS_MD_MARKER)).toBeLessThan(agents.indexOf('\n## Specifics\n'));
    // Skill source path is the agent-neutral dir, never a compiled harness dir.
    expect(agents).toContain('.agents/skills/');
    expect(agents).not.toContain('.claude/skills/');
    expect(agents).not.toContain('{{');
  });

  it('ships the single-writer commit rule inside the condash-owned head', async () => {
    await install();
    const agents = await fs.readFile(join(dest, 'AGENTS.md'), 'utf8');
    const markerIdx = agents.indexOf(AGENTS_MD_MARKER);
    expect(markerIdx).toBeGreaterThan(-1);
    const head = agents.slice(0, markerIdx);
    // An agent that only ever reads the head must still learn that `sync` owns
    // every commit — the rule cannot live solely in condash's own AGENTS.md.
    expect(head).toContain('### Committing');
    expect(head).toContain('only committer');
    expect(head).toContain('condash sync run');
    expect(head).toContain('nor any `condash sync` verb');
    expect(head).toContain('is committed and pushed by the next sweep');
    // Plain `git status` and `git diff` can write to the index.
    expect(head).toContain('git --no-optional-locks status');
    expect(head).toContain('git -c diff.autoRefreshIndex=false diff');
  });

  it('keeps the note to the editor of the file in one closed HTML comment', async () => {
    await install();
    const agents = await fs.readFile(join(dest, 'AGENTS.md'), 'utf8');
    // The head also quotes `<!-- draft -->` as inline code, which is no comment.
    const head = agents.slice(0, agents.indexOf(AGENTS_MD_MARKER)).replace(/`<!--.*?-->`/g, '');
    expect(head.match(/<!--/g)).toHaveLength(1);
    expect(head.match(/-->/g)).toHaveLength(1);
    const visible = head.replace(/<!--[\s\S]*?-->/g, '');
    expect(visible).not.toContain('condash owns this file');
    expect(visible).toContain('`## Specifics`, below, wins over this section');
  });

  it('substitutes conception_name + description from condash.json', async () => {
    await fs.writeFile(join(dest, 'condash.json'), JSON.stringify({ description: 'My tree.' }));
    await install();
    const agents = await fs.readFile(join(dest, 'AGENTS.md'), 'utf8');
    expect(agents).toContain(`# AGENTS.md — ${basename(dest)}`);
    expect(agents).toContain('\n\nMy tree.\n\n## General\n');
  });

  it.each([
    ['no config', null],
    ['an empty description', { description: '' }],
  ])('leaves one blank line under the title with %s', async (_, config) => {
    if (config) await fs.writeFile(join(dest, 'condash.json'), JSON.stringify(config));
    await install();
    const agents = await fs.readFile(join(dest, 'AGENTS.md'), 'utf8');
    expect(agents.startsWith(`# AGENTS.md — ${basename(dest)}\n\n## General\n`)).toBe(true);
  });

  it('regenerates the head but preserves the user-owned tail; idempotent', async () => {
    await install();
    const path = join(dest, 'AGENTS.md');
    const original = await fs.readFile(path, 'utf8');
    const idx = original.indexOf(AGENTS_MD_MARKER) + AGENTS_MD_MARKER.length;
    const customTail = `\n\n## Specifics\n\nDurable team rule: always run make format.\n`;
    await fs.writeFile(path, original.slice(0, idx) + customTail);

    await install();
    const after = await fs.readFile(path, 'utf8');
    expect(after).toContain('Durable team rule: always run make format.');
    expect(after).toContain('## General'); // head regenerated

    // A second install with no edits is byte-stable.
    const stable = await fs.readFile(path, 'utf8');
    await install();
    expect(await fs.readFile(path, 'utf8')).toBe(stable);
  });

  it('migrates a marker-less legacy AGENTS.md by pushing it below the marker', async () => {
    const path = join(dest, 'AGENTS.md');
    await fs.writeFile(path, '# My hand-written AGENTS.md\n\nSome project rules.\n');
    await install();
    const after = await fs.readFile(path, 'utf8');
    expect(after).toContain(AGENTS_MD_MARKER);
    expect(after).toContain('My hand-written AGENTS.md');
    // The old content is below the marker, not above it.
    expect(after.indexOf(AGENTS_MD_MARKER)).toBeLessThan(after.indexOf('My hand-written'));
  });

  it('`install AGENTS.md` touches only AGENTS.md', async () => {
    await install(['AGENTS.md']);
    await fs.access(join(dest, 'AGENTS.md'));
    await expect(fs.access(join(dest, '.agents/skills/projects/SKILL.md'))).rejects.toThrow();
    await expect(fs.access(join(dest, '.gitignore'))).rejects.toThrow();
  });

  it('a plain skill install does not rewrite AGENTS.md', async () => {
    await install(['pr']);
    await expect(fs.access(join(dest, 'AGENTS.md'))).rejects.toThrow();
  });
});

/** `skills status` file-lane rows for the tmp dest, off the JSON envelope. */
async function statusFileRows(): Promise<{ path: string; state: string }[]> {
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
    data: { files: { path: string; state: string }[] };
  };
  return envelope.data.files;
}

describe('condash skills install — the top-level files lane', () => {
  const HOOK = '.claude/hooks/knowledge-retrieve-reminder.sh';

  it('ships the knowledge-retrieve reminder hook, and only that', () => {
    expect(SHIPPED_FILES.map((f) => f.path)).toEqual([HOOK]);
  });

  it('installs the hook executable on a fresh tree', async () => {
    await install();
    const body = await fs.readFile(join(dest, HOOK), 'utf8');
    expect(body).toContain('#!');
    const mode = (await fs.stat(join(dest, HOOK))).mode & 0o777;
    expect(mode & 0o111).toBeTruthy();
  });

  it('refreshes an unmodified hook and reports it unchanged when converged', async () => {
    await install();
    const first = await fs.readFile(join(dest, HOOK), 'utf8');
    // A stale-but-unmodified copy: the manifest hash still matches disk.
    await fs.writeFile(join(dest, HOOK), first, 'utf8');
    await install();
    expect(await fs.readFile(join(dest, HOOK), 'utf8')).toBe(first);
    const manifest = await readManifest(dest);
    expect(manifest!.files![HOOK]).toBeTruthy();
  });

  it('restores the executable bit on an already-converged hook', async () => {
    await install();
    await fs.chmod(join(dest, HOOK), 0o644);
    await install();
    const mode = (await fs.stat(join(dest, HOOK))).mode & 0o777;
    expect(mode & 0o111).toBeTruthy();
  });

  it('refuses a locally edited hook, and overwrites it only with --force', async () => {
    await install();
    const customised = '#!/usr/bin/env bash\n# my own trigger table\nexit 0\n';
    await fs.writeFile(join(dest, HOOK), customised, 'utf8');
    await expect(install()).rejects.toThrow(/refused/);
    expect(await fs.readFile(join(dest, HOOK), 'utf8')).toBe(customised);
    await install([], { force: true });
    expect(await fs.readFile(join(dest, HOOK), 'utf8')).not.toBe(customised);
  });

  it('leaves a pre-existing untracked hook alone without failing the install', async () => {
    // Every conception is in this state the first time a file joins
    // SHIPPED_FILES: the hook has been there since `init`, diverged from the
    // template, and condash has never tracked it. A routine upgrade must
    // report that and exit 0 — not start failing on a file the user has had
    // all along — and must not overwrite it either.
    const theirs = '#!/usr/bin/env bash\n# hand-tuned trigger table\nexit 0\n';
    await fs.mkdir(join(dest, '.claude/hooks'), { recursive: true });
    await fs.writeFile(join(dest, HOOK), theirs, 'utf8');
    await install(); // must not throw
    expect(await fs.readFile(join(dest, HOOK), 'utf8')).toBe(theirs);
    const manifest = await readManifest(dest);
    expect(manifest!.files?.[HOOK]).toBeUndefined();
    // --force is the way in, and it adopts the shipped copy.
    await install([], { force: true });
    expect(await fs.readFile(join(dest, HOOK), 'utf8')).not.toBe(theirs);
    expect((await readManifest(dest))!.files![HOOK]).toBeTruthy();
  });

  it('reports a converged whole-file entry as unchanged, not missing-heading', async () => {
    // The status path used to extract a heading-delimited region from every
    // tracked file. A shell script has no heading, so an installed, converged
    // hook reported `missing-heading` — which reads as drift on a file that is
    // in fact byte-identical to what shipped.
    await install();
    const rows = await statusFileRows();
    const hook = rows.find((r) => r.path === HOOK);
    expect(hook?.state).toBe('unchanged');
  });

  it('writes nothing under --dry-run', async () => {
    await install([], { 'dry-run': true });
    await expect(fs.access(join(dest, HOOK))).rejects.toThrow();
  });

  it('does not create or touch .gitignore on a full install', async () => {
    await install();
    await expect(fs.access(join(dest, '.gitignore'))).rejects.toThrow();
  });

  it('leaves a user-owned .gitignore untouched', async () => {
    const path = join(dest, '.gitignore');
    const original = 'node_modules\n*.log\n';
    await fs.writeFile(path, original);
    await install();
    expect(await fs.readFile(path, 'utf8')).toBe(original);
  });

  it('rejects `.gitignore` as an unknown positional', async () => {
    await expect(install(['.gitignore'])).rejects.toThrow(/[Uu]nknown skill or file/);
  });

  it('migrates a v2 manifest with `templates` to v3 `files` on first install', async () => {
    const manifestPath = join(dest, '.claude/skills', MANIFEST_RELPATH);
    await fs.mkdir(join(dest, '.claude/skills'), { recursive: true });
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          version: 2,
          skills: {},
          templates: {
            '.gitignore': { region: 'General', sha256: 'x'.repeat(64), shippedVersion: '2.26.0' },
          },
        },
        null,
        2,
      ),
    );
    // The legacy `.gitignore` entry is no longer shipped, so it carries forward
    // into the v3 `files` namespace and surfaces as source-missing (clearable
    // with --prune) rather than being re-pushed.
    await install();
    const manifest = await readManifest(dest);
    expect(manifest!.version).toBe(3);
    expect(manifest!.files!['.gitignore']).toBeTruthy();
  });

  it('--prune drops manifest entries whose shipped source no longer exists', async () => {
    const manifestPath = join(dest, '.claude/skills', MANIFEST_RELPATH);
    await fs.mkdir(join(dest, '.claude/skills'), { recursive: true });
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          version: 2,
          skills: {},
          templates: {
            'CLAUDE.md': { region: 'General', sha256: 'x'.repeat(64), shippedVersion: '2.26.0' },
          },
        },
        null,
        2,
      ),
    );
    await install([], { prune: true });
    const manifest = await readManifest(dest);
    expect(manifest!.files!['CLAUDE.md']).toBeUndefined();
  });
});
