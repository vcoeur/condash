import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('warns about an image outside the conception, but not about a link', async () => {
    const outside = await makeTmpConception();
    await fs.writeFile(join(outside, 'a.png'), '');
    const up = `../${basename(outside)}/a.png`;
    const note = await writeNote(
      '01-a.note.html',
      `${VALID}<img src="${up}" alt=""><a href="${up}">x</a>`,
    );
    const warnings = await warningsOf(note);
    await rmConception(outside);
    expect(warnings).toEqual([`image outside the conception: "${up}"`]);
  });

  it('knows a conception reached through a symbolic link', async () => {
    const elsewhere = await makeTmpConception();
    const link = join(elsewhere, 'link');
    await fs.symlink(conceptionPath, link);
    await fs.writeFile(join(conceptionPath, 'a.png'), '');
    await writeNote('01-a.note.html', `${VALID}<img src="a.png" alt="">`);
    const args: ParsedArgs = {
      noun: 'notes',
      verb: 'check',
      positional: ['01-a.note.html'],
      flags: {},
    };
    const { stdout } = await captureStdout(() => runNotes('check', args, jsonCtx(), link, false));
    await rmConception(elsewhere);
    const { data } = parseJsonEnvelope<{ notes: Report[] }>(stdout);
    expect(data!.notes[0]).toMatchObject({ path: join(link, '01-a.note.html'), warnings: [] });
  });

  it('reports a file that is not UTF-8 as an error', async () => {
    const note = join(conceptionPath, '01-a.note.html');
    await fs.writeFile(note, Buffer.from(VALID.replace('x', 'caf\u00e9'), 'latin1'));
    const { threw } = await check([note]);
    expect((threw as CliError).exitCode).toBe(ExitCodes.VALIDATION);
    const [report] = (threw as CliError).details.notes as Report[];
    expect(report.errors).toEqual([
      { severity: 'error', message: expect.stringContaining('not valid UTF-8') },
    ]);
  });

  it('keeps the reports of the other files when one is missing', async () => {
    const bad = await writeNote('02-b.note.html', `${VALID}<script></script>\n`);
    const { threw } = await check(['gone.note.html', bad]);
    expect((threw as CliError).exitCode).toBe(ExitCodes.NOT_FOUND);
    expect((threw as CliError).message).toBe('no such file: gone.note.html; 1 validation error(s)');
    expect((threw as CliError).details.notes).toHaveLength(1);
    const human = await check(['gone.note.html', bad], humanCtx());
    expect(human.stdout).toContain(`FAILED ${bad}`);
  });

  it('keeps the reports of the other files when one cannot be read', async () => {
    const locked = await writeNote('01-a.note.html', VALID);
    const bad = await writeNote('02-b.note.html', `${VALID}<script></script>\n`);
    // Not chmod: a test that runs as root can read every file.
    const readFile = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(new Error('EACCES: denied'));
    const { threw } = await check([locked, bad]);
    readFile.mockRestore();
    expect((threw as CliError).exitCode).toBe(ExitCodes.NOT_FOUND);
    expect((threw as CliError).message).toBe(
      `cannot read ${locked}: EACCES: denied; 1 validation error(s)`,
    );
    expect((threw as CliError).details.notes).toEqual([expect.objectContaining({ path: bad })]);
  });

  it('names a directory for what it is', async () => {
    await fs.mkdir(join(conceptionPath, 'dir.note.html'));
    const { threw } = await check(['dir.note.html']);
    expect((threw as CliError).exitCode).toBe(ExitCodes.NOT_FOUND);
    expect((threw as CliError).message).toBe('this is a directory, not a note: dir.note.html');
  });

  it.skipIf(process.platform === 'win32')('does not wait on a named pipe', async () => {
    await exec('mkfifo', [join(conceptionPath, 'pipe.note.html')]);
    const { threw } = await check(['pipe.note.html']);
    expect((threw as CliError).exitCode).toBe(ExitCodes.NOT_FOUND);
    expect((threw as CliError).message).toBe('this is not a regular file: pipe.note.html');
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

  it('refuses an argument', async () => {
    const args: ParsedArgs = { noun: 'notes', verb: 'classes', positional: ['x'], flags: {} };
    const { threw } = await captureStdout(() => runNotes('classes', args, humanCtx(), '', false));
    expect((threw as CliError).exitCode).toBe(ExitCodes.USAGE);
  });
});
