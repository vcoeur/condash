import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CliError, ExitCodes } from '../output';
import type { ParsedArgs } from '../parser';
import {
  captureStdout,
  humanCtx,
  jsonCtx,
  makeTmpConception,
  parseJsonEnvelope,
  rmConception,
} from './test-helpers';
import { runProjects } from './projects';

const FOLDER = 'projects/2026-01/2026-01-31-example';
const NOTE =
  '<!doctype html>\n<meta charset="utf-8"><title>Drawn</title><meta name="condash-note" content="plan">\n<p>x</p>\n';

let conceptionPath: string;
let output: string;

beforeEach(async () => {
  conceptionPath = await makeTmpConception();
  output = join(conceptionPath, 'out.html');
  await write('README.md', '# The example\n\n[plan](notes/01-a.note.html) `/home/me/x`\n');
  await write('notes/01-a.note.html', NOTE);
  await write('notes/02-b.mdx', '# B\n');
  await write('local/secret.md', 'secret');
  await write('plan.pdf', 'pdf');
});
afterEach(() => rmConception(conceptionPath));

async function write(path: string, content: string): Promise<void> {
  const file = join(conceptionPath, FOLDER, path);
  await fs.mkdir(dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

function run(
  ctx = jsonCtx(),
  positional = ['example'],
  flags: ParsedArgs['flags'] = { output },
): ReturnType<typeof captureStdout> {
  const args: ParsedArgs = { noun: 'projects', verb: 'export', positional, flags };
  return captureStdout(() => runProjects('export', args, ctx, conceptionPath));
}

describe('projects export', () => {
  it('writes one file, and gives the list with --json', async () => {
    const { stdout, threw } = await run();
    expect(threw).toBeUndefined();
    const html = await fs.readFile(output, 'utf8');
    expect(html).toContain('<a href="#note-1">plan</a>');
    expect(html).not.toMatch(/secret|<script/);
    expect(parseJsonEnvelope(stdout).data).toMatchObject({
      slug: '2026-01-31-example',
      title: 'The example',
      output,
      bytes: Buffer.byteLength(html),
      notes: [
        { file: 'README.md', absolutePaths: ['/home/me/x'] },
        { file: 'notes/01-a.note.html', title: 'Drawn', warnings: [] },
        { file: 'notes/02-b.mdx', warnings: [expect.stringContaining('source text')] },
      ],
      leftOut: [],
      attachedFiles: ['plan.pdf'],
    });
  });

  it('prints the same list for people', async () => {
    const { stdout } = await run(humanCtx());
    expect(stdout).toContain(`OK ${output} (`);
    expect(stdout).toContain('  notes/01-a.note.html: Drawn\n');
    expect(stdout).toContain(
      'Usual paths of a computer, which readers will see (there may be others):\n  README.md: /home/me/x\n',
    );
    expect(stdout).toContain('Other files, only named:\n  plan.pdf\n');
  });

  it('names the notes whose front matter it leaves out', async () => {
    await write('README.md', '---\nNote: this is a sentence\n---\n\n# The example\n');
    await write('notes/03-c.md', '---\n# T\n\nWarning: x\n---\n');
    const { stdout } = await run(humanCtx());
    expect(stdout).toContain('  Front matter left out of README.md\n');
    expect(await fs.readFile(output, 'utf8')).toContain('Warning: x');
  });

  it('refuses a project whose HTML note has errors, and names the note', async () => {
    await write('notes/01-a.note.html', `${NOTE}<script></script>`);
    const { stdout, threw } = await run(humanCtx());
    expect((threw as CliError).exitCode).toBe(ExitCodes.VALIDATION);
    expect((threw as CliError).message).toBe('not exported, errors in notes/01-a.note.html');
    expect(stdout).toContain('element "script" is not allowed');
    await expect(fs.stat(output)).rejects.toThrow('ENOENT');
  });

  it('checks the project and the output before it writes', async () => {
    const note = join(conceptionPath, FOLDER, 'notes/01-a.note.html');
    const exitCodeOf = async (positional: string[], flags: ParsedArgs['flags']): Promise<number> =>
      ((await run(jsonCtx(), positional, flags)).threw as CliError).exitCode;
    expect(await exitCodeOf(['gone'], { output })).toBe(ExitCodes.NOT_FOUND);
    expect(await exitCodeOf(['example'], {})).toBe(ExitCodes.USAGE);
    expect(await exitCodeOf([], { output })).toBe(ExitCodes.USAGE);
    expect(await exitCodeOf(['example'], { output: note })).toBe(ExitCodes.USAGE);
    expect(await exitCodeOf(['example'], { output: join(output, 'x', 'y') })).toBe(
      ExitCodes.NOT_FOUND,
    );
    expect(await fs.readFile(note, 'utf8')).toBe(NOTE);
  });

  it('never replaces a file of the project that it exports', async () => {
    const image = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await write('plan.svg', image);
    await write('README.md', '# The example\n\n![plan](plan.svg)\n');
    await fs.symlink(join(conceptionPath, FOLDER, 'plan.svg'), output);
    for (const name of ['README.md', 'notes/02-b.mdx', 'plan.svg']) {
      const path = join(conceptionPath, FOLDER, name);
      const before = await fs.readFile(path, 'utf8');
      const { threw } = await run(jsonCtx(), ['example'], { output: path });
      expect((threw as CliError).exitCode, name).toBe(ExitCodes.USAGE);
      expect(await fs.readFile(path, 'utf8')).toBe(before);
    }
    expect(((await run()).threw as CliError).exitCode).toBe(ExitCodes.USAGE);
    expect(await fs.readFile(join(conceptionPath, FOLDER, 'plan.svg'), 'utf8')).toBe(image);
  });
});
