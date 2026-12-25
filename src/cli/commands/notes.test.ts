import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exec } from '../../main/exec';
import { CliError, ExitCodes } from '../output';
import type { ParsedArgs } from '../parser';
import { runNotes } from './notes';
import {
  captureStdout,
  humanCtx,
  jsonCtx,
  makeTmpConception,
  parseJsonEnvelope,
  rmConception,
  type Captured,
} from './test-helpers';

const VALID =
  '<!doctype html><meta charset="utf-8"><meta name="condash-note" content="plan"><title>T</title>\n<p>x</p>\n';

interface Report {
  path: string;
  kind: string;
  errors: { message: string; line: number }[];
  warnings: { message: string; line?: number }[];
}

describe('notes check', () => {
  let conceptionPath: string;

  beforeEach(async () => {
    conceptionPath = await makeTmpConception();
  });
  afterEach(async () => {
    await rmConception(conceptionPath);
  });

  async function writeNote(name: string, content: string): Promise<string> {
    const path = join(conceptionPath, name);
    await fs.writeFile(path, content, 'utf8');
    return path;
  }

  function check(paths: string[], ctx = jsonCtx()): Promise<Captured> {
    const args: ParsedArgs = { noun: 'notes', verb: 'check', positional: paths, flags: {} };
    return captureStdout(() => runNotes('check', args, ctx, conceptionPath, false));
  }

  async function warningsOf(path: string): Promise<string[]> {
    const { stdout } = await check([path]);
    const { data } = parseJsonEnvelope<{ notes: Report[] }>(stdout);
    return data!.notes[0].warnings.map(({ message }) => message);
  }

  it('passes valid notes, also by a path relative to the conception', async () => {
    const first = await writeNote('01-a.note.html', VALID);
    await writeNote('02-b.note.html', VALID);
    const { stdout, threw } = await check([first, '02-b.note.html']);
    expect(threw).toBeUndefined();
    const { data } = parseJsonEnvelope<{ notes: Report[] }>(stdout);
    expect(data!.notes).toHaveLength(2);
    expect(data!.notes[0]).toEqual({
      path: first,
      title: 'T',
      kind: 'plan',
      errors: [],
      warnings: [],
    });
  });

  it('exits VALIDATION with every report when one note has errors', async () => {
    const good = await writeNote('01-a.note.html', VALID);
    const bad = await writeNote('02-b.note.html', `${VALID}<script></script>\n`);
    const { stdout, threw } = await check([good, bad]);
    expect(stdout).toBe('');
    expect((threw as CliError).exitCode).toBe(ExitCodes.VALIDATION);
    const notes = (threw as CliError).details.notes as Report[];
    expect(notes[1].errors).toEqual([
      { severity: 'error', message: 'element "script" is not allowed', line: 3 },
    ]);
  });

  it('prints every issue for people', async () => {
    const bad = await writeNote('02-b.note.html', `${VALID}<script></script>\n`);
    const { stdout, threw } = await check([bad], humanCtx());
    expect(stdout).toBe(`FAILED ${bad}\n  ERROR  L3  element "script" is not allowed\n`);
    expect((threw as CliError).details).toEqual({});
  });

  it('warns about missing local files', async () => {
    await writeNote('a b.png', '');
    const note = await writeNote(
      '01-a.note.html',
      `${VALID}<img src="a%20b.png" alt=""><img src="gone.png" alt=""><a href="gone.md#x">x</a>`,
    );
    expect(await warningsOf(note)).toEqual([
      'image not found: "gone.png"',
      'link not found: "gone.md"',
    ]);
  });

  it('warns about a note stored in Git LFS, and is quiet outside a repository', async () => {
    const note = await writeNote('01-a.note.html', VALID);
    await writeNote('.gitattributes', '*.html filter=lfs diff=lfs merge=lfs -text\n');
    expect(await warningsOf(note)).toEqual([]);
    await exec('git', ['init', '-q'], { cwd: conceptionPath });
    expect(await warningsOf(note)).toEqual([expect.stringContaining('Git LFS')]);
    await fs.appendFile(
      join(conceptionPath, '.gitattributes'),
      '**/*.note.html !filter !diff !merge text\n',
    );
    expect(await warningsOf(note)).toEqual([]);
  });

  it('refuses a missing file, another extension and no path', async () => {
    const exitCodeOf = async (paths: string[]): Promise<number> =>
      ((await check(paths)).threw as CliError).exitCode;
    expect(await exitCodeOf(['gone.note.html'])).toBe(ExitCodes.NOT_FOUND);
    expect(await exitCodeOf(['a.html'])).toBe(ExitCodes.USAGE);
    expect(await exitCodeOf([])).toBe(ExitCodes.USAGE);
  });
});

describe('notes classes', () => {
  it('prints the reference', async () => {
    const args: ParsedArgs = { noun: 'notes', verb: 'classes', positional: [], flags: {} };
    const { stdout } = await captureStdout(() => runNotes('classes', args, humanCtx(), '', false));
    expect(stdout).toContain('| `callout risk` |');
  });
});
