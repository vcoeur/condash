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

  it('checks the link of an interactive part like any other', async () => {
    await writeNote('load.html', '<!doctype html>');
    const link = (href: string) => `<a class="run" href="${href}">Run</a>`;
    const note = await writeNote('01-a.note.html', VALID + link('load.html') + link('gone.html'));
    expect(await warningsOf(note)).toEqual(['link not found: "gone.html"']);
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

describe('notes export', () => {
  let conceptionPath: string;
  let output: string;

  beforeEach(async () => {
    conceptionPath = await makeTmpConception();
    output = join(conceptionPath, 'out.html');
  });
  afterEach(async () => {
    await rmConception(conceptionPath);
  });

  async function exportNote(
    content: string,
    flags: ParsedArgs['flags'] = { output },
    ctx = jsonCtx(),
  ): Promise<Captured> {
    const note = join(conceptionPath, '01-a.note.html');
    await fs.writeFile(note, content, 'utf8');
    const args: ParsedArgs = { noun: 'notes', verb: 'export', positional: [note], flags };
    return captureStdout(() => runNotes('export', args, ctx, conceptionPath, false));
  }

  it('writes one file, with its images, and warns about what is left out', async () => {
    const outside = await makeTmpConception();
    await fs.writeFile(join(outside, 'secret.png'), 'secret');
    await fs.writeFile(join(conceptionPath, 'in side.png'), 'inside');
    await fs.writeFile(join(conceptionPath, 'plan.xcf'), 'odd');
    const up = `../${basename(outside)}/secret.png`;
    const { stdout, threw } = await exportNote(
      `${VALID}<pre class="mermaid">graph LR</pre>\n` +
        `<img src="in%20side.png" alt=""><img src="${up}" alt=""><img src="plan.xcf" alt="">`,
    );
    await rmConception(outside);
    expect(threw).toBeUndefined();
    const html = await fs.readFile(output, 'utf8');
    const { data } = parseJsonEnvelope<Report & { output: string; bytes: number }>(stdout);
    expect(data).toMatchObject({
      title: 'T',
      kind: 'plan',
      output,
      bytes: Buffer.byteLength(html),
    });
    expect(data!.warnings).toEqual([
      expect.objectContaining({ message: `image outside the conception: "${up}"`, line: 4 }),
      expect.objectContaining({ message: expect.stringContaining('Mermaid'), line: 3 }),
      expect.objectContaining({ message: 'image not exported: "plan.xcf"' }),
    ]);
    expect(html).toContain(Buffer.from('inside').toString('base64'));
    expect(html).not.toContain(Buffer.from('secret').toString('base64'));
    expect(html).not.toContain(basename(outside));
    expect(html).toContain('<pre class="language-mermaid">graph LR</pre>');
  });

  it('refuses a note with errors as the check does', async () => {
    const { stdout, threw } = await exportNote(`${VALID}<script></script>\n`);
    expect(stdout).toBe('');
    expect((threw as CliError).exitCode).toBe(ExitCodes.VALIDATION);
    expect((threw as CliError).message).toBe('1 validation error(s)');
    expect((threw as CliError).details.notes).toHaveLength(1);
    const human = await exportNote(`${VALID}<script></script>\n`, { output }, humanCtx());
    expect(human.stdout).toContain('ERROR  L3  element "script" is not allowed');
    await expect(fs.stat(output)).rejects.toThrow('ENOENT');
  });

  it('needs an output, which is no note under any name', async () => {
    const other = join(conceptionPath, '02-b.note.html');
    const link = join(conceptionPath, 'link.html');
    await fs.writeFile(other, VALID);
    await fs.symlink(other, link);
    for (const flags of [{}, { output: other }, { output: link }, { output: 'New.NOTE.html' }]) {
      const { threw } = await exportNote(VALID, flags as ParsedArgs['flags']);
      expect((threw as CliError).exitCode, JSON.stringify(flags)).toBe(ExitCodes.USAGE);
    }
    expect(await fs.readFile(other, 'utf8')).toBe(VALID);
  });

  it('never replaces an image that the note shows', async () => {
    const image = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await fs.writeFile(join(conceptionPath, 'plan.svg'), image);
    await fs.symlink('plan.svg', output);
    const { threw } = await exportNote(`${VALID}<img src="plan.svg" alt="">\n`);
    expect((threw as CliError).exitCode).toBe(ExitCodes.USAGE);
    expect(await fs.readFile(join(conceptionPath, 'plan.svg'), 'utf8')).toBe(image);
  });

  it('replaces a hard link to a note, and leaves the note', async () => {
    const other = join(conceptionPath, '02-b.note.html');
    await fs.writeFile(other, 'other');
    await fs.link(other, output);
    const { threw } = await exportNote(VALID);
    expect(threw).toBeUndefined();
    expect(await fs.readFile(other, 'utf8')).toBe('other');
    expect(await fs.readFile(output, 'utf8')).toContain('<p>x</p>');
  });

  it('leaves the old file and no other when it cannot write', async () => {
    await fs.writeFile(output, 'old');
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('EIO: broken'));
    const { threw } = await exportNote(VALID);
    rename.mockRestore();
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(ExitCodes.RUNTIME);
    expect((threw as CliError).message).toBe(`cannot write ${output}: EIO: broken`);
    expect(await fs.readFile(output, 'utf8')).toBe('old');
    const files = await fs.readdir(conceptionPath);
    expect(files.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('names what is wrong with the output', async () => {
    const folder = await exportNote(VALID, { output: conceptionPath });
    expect(folder.threw).toBeInstanceOf(CliError);
    expect((folder.threw as CliError).exitCode).toBe(ExitCodes.USAGE);
    expect((folder.threw as CliError).message).toContain('this is a directory');
    const lost = await exportNote(VALID, { output: join(conceptionPath, 'gone', 'a.html') });
    expect(lost.threw).toBeInstanceOf(CliError);
    expect((lost.threw as CliError).exitCode).toBe(ExitCodes.NOT_FOUND);
    expect((lost.threw as CliError).message).toContain('no such folder');
  });

  it('takes an output that ends with a slash for a folder', async () => {
    await fs.writeFile(output, 'old');
    for (const path of [join(conceptionPath, 'gone'), output]) {
      const { threw } = await exportNote(VALID, { output: `${path}/` });
      expect(threw, path).toBeInstanceOf(CliError);
      expect((threw as CliError).exitCode).toBe(ExitCodes.NOT_FOUND);
      expect((threw as CliError).message).toBe(`--output: no such folder: ${path}`);
    }
    await expect(fs.stat(join(conceptionPath, 'gone'))).rejects.toThrow('ENOENT');
    expect(await fs.readFile(output, 'utf8')).toBe('old');
    const existing = await exportNote(VALID, { output: `${conceptionPath}/` });
    expect((existing.threw as CliError).message).toContain('this is a directory');
  });

  it('stops at an image that is too heavy, and does not call it missing', async () => {
    const image = join(conceptionPath, 'large.png');
    await fs.writeFile(image, '');
    // Sparse: it takes no room on the disk.
    await fs.truncate(image, 23_000_000);
    const { stdout, threw } = await exportNote(`${VALID}<img src="large.png" alt="">`);
    expect(stdout).toBe('');
    expect(threw).toBeInstanceOf(CliError);
    expect((threw as CliError).exitCode).toBe(ExitCodes.VALIDATION);
    expect((threw as CliError).message).toContain('larger than 30 MB');
    await expect(fs.stat(output)).rejects.toThrow('ENOENT');
  });

  it('keeps an embedded image whose address has a line break', async () => {
    const image = 'data:\nimage/png;base64,AAAA';
    const { stdout } = await exportNote(`${VALID}<img src="${image}" alt="">`);
    expect(parseJsonEnvelope<Report>(stdout).data!.warnings).toEqual([]);
    expect(await fs.readFile(output, 'utf8')).toContain(`<img src="${image}" alt="">`);
  });

  it('reports a missing note', async () => {
    const args: ParsedArgs = {
      noun: 'notes',
      verb: 'export',
      positional: ['gone.note.html'],
      flags: { output },
    };
    const { threw } = await captureStdout(() =>
      runNotes('export', args, jsonCtx(), conceptionPath, false),
    );
    expect((threw as CliError).exitCode).toBe(ExitCodes.NOT_FOUND);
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
