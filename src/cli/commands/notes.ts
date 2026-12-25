import { promises as fs } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { ParsedArgs } from '../parser';
import { assertNoExtraFlags } from '../parser';
import { CliError, emit, ExitCodes, type OutputContext } from '../output';
import { renderHelp, runNoun } from '../help';
import { exec } from '../../main/exec';
import type { NoteIssue, NoteLocalReference } from '../../shared/html-note/check';

const NOTE_EXTENSION = '.note.html';

/** `condash notes`: check HTML visual notes, and print what they may use. */
export async function runNotes(
  verb: string | null,
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
  universalHelp: boolean,
): Promise<void> {
  await runNoun(
    'notes',
    verb,
    args,
    {
      check: () => runCheck(args, ctx, conceptionPath),
      classes: () => runClasses(args, ctx),
    },
    printHelp,
    universalHelp,
  );
}

function printHelp(verb: string | null): void {
  const lines: string[] = [];
  if (verb === 'check') {
    lines.push(
      'Usage: condash notes check <path>...',
      '',
      `Check HTML visual notes (${NOTE_EXTENSION} files). A path is absolute, or relative`,
      'to the current directory or the conception root.',
      'Errors exit 3 (validation); warnings alone exit 0.',
    );
  } else if (verb === 'classes') {
    lines.push(
      'Usage: condash notes classes',
      '',
      'Print the reference of shared classes and allowed elements, as Markdown.',
    );
  } else {
    lines.push(
      'Usage: condash notes <verb>',
      '',
      'Verbs:',
      '  check <path>...   Check HTML visual notes for errors and warnings.',
      '  classes           Print the shared classes and allowed elements.',
    );
  }
  process.stdout.write(renderHelp(lines));
}

interface NoteReport {
  path: string;
  title: string | null;
  kind: string | null;
  errors: NoteIssue[];
  warnings: NoteIssue[];
}

async function runCheck(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  assertNoExtraFlags(args);
  if (args.positional.length === 0) {
    throw new CliError(ExitCodes.USAGE, 'Usage: condash notes check <path>...');
  }

  const notes: NoteReport[] = [];
  for (const target of args.positional) {
    notes.push(await checkFile(await resolveNote(target, conceptionPath)));
  }

  const errorCount = notes.reduce((count, note) => count + note.errors.length, 0);
  if (errorCount === 0) {
    emit(ctx, { notes }, formatReports, [], { streamField: 'notes' });
    return;
  }
  // One failure envelope for machines; for people, the reports come first
  // because an error message shows only the start of its details.
  const isMachineOutput = ctx.json || ctx.ndjson;
  if (!isMachineOutput) process.stdout.write(formatReports({ notes }));
  throw new CliError(
    ExitCodes.VALIDATION,
    `${errorCount} validation error(s)`,
    isMachineOutput ? { notes } : {},
  );
}

function formatReports({ notes }: { notes: NoteReport[] }): string {
  const lines = notes.flatMap(({ path, errors, warnings }) => [
    `${errors.length > 0 ? 'FAILED' : 'OK'} ${path}`,
    ...errors.map((issue) => formatIssue('ERROR', issue)),
    ...warnings.map((issue) => formatIssue('warn ', issue)),
  ]);
  return lines.join('\n') + '\n';
}

function formatIssue(label: string, { line, message }: NoteIssue): string {
  return `  ${label}  ${line === undefined ? '' : `L${line}  `}${message}`;
}

async function checkFile(path: string): Promise<NoteReport> {
  const source = await fs.readFile(path, 'utf8');
  // The parser loads for this verb only, which keeps every other one fast.
  const { checkNote } = await import('../../shared/html-note/check');
  const { title, kind, issues, localReferences } = checkNote(source);
  const warnings = [
    ...issues.filter(({ severity }) => severity === 'warning'),
    ...(await missingFileWarnings(path, localReferences)),
  ];
  if (await isInGitLfs(path)) {
    warnings.push({
      severity: 'warning',
      message:
        'Git LFS stores this file, so git shows no readable diff: ' +
        `add "**/*${NOTE_EXTENSION} !filter !diff !merge text" at the end of .gitattributes`,
    });
  }
  return {
    path,
    title,
    kind,
    errors: issues.filter(({ severity }) => severity === 'error'),
    warnings,
  };
}

async function missingFileWarnings(
  notePath: string,
  references: NoteLocalReference[],
): Promise<NoteIssue[]> {
  const warnings: NoteIssue[] = [];
  for (const { use, path, line } of references) {
    if (await exists(resolve(dirname(notePath), path))) continue;
    warnings.push({
      severity: 'warning',
      message: `${use} not found: ${JSON.stringify(path)}`,
      line,
    });
  }
  return warnings;
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch {
    return false;
  }
}

/** False outside a git repository, or without git: there is nothing to warn about. */
async function isInGitLfs(path: string): Promise<boolean> {
  try {
    const { stdout } = await exec('git', ['check-attr', '-z', 'filter', '--', basename(path)], {
      cwd: dirname(path),
    });
    return stdout.split('\0')[2] === 'lfs';
  } catch {
    return false;
  }
}

async function resolveNote(target: string, conceptionPath: string): Promise<string> {
  if (!target.toLowerCase().endsWith(NOTE_EXTENSION)) {
    throw new CliError(ExitCodes.USAGE, `expected a ${NOTE_EXTENSION} file (got ${target})`);
  }
  const candidates = isAbsolute(target)
    ? [target]
    : [resolve(process.cwd(), target), join(conceptionPath, target)];
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  throw new CliError(ExitCodes.NOT_FOUND, `no such file: ${target}`);
}

async function runClasses(args: ParsedArgs, ctx: OutputContext): Promise<void> {
  assertNoExtraFlags(args);
  const { renderClassesDoc } = await import('../../shared/html-note/classes-doc');
  emit(ctx, { markdown: renderClassesDoc() }, ({ markdown }) => markdown);
}
