import { isUtf8 } from 'node:buffer';
import { promises as fs } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ParsedArgs } from '../parser';
import { assertNoExtraFlags, takeStringFlag } from '../parser';
import { CliError, emit, ExitCodes, type OutputContext } from '../output';
import { renderHelp, runNoun } from '../help';
import { exec } from '../../main/exec';
import type { NoteIssue, NoteLocalReference } from '../../shared/html-note/check';

const NOTE_EXTENSION = '.note.html';
export const NOT_UTF8: NoteIssue = {
  severity: 'error',
  message: 'not valid UTF-8: save the file in that encoding, or some characters are lost',
};

/** `condash notes`: check and export HTML visual notes, and print what they may use. */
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
      export: () => runExport(args, ctx, conceptionPath),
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
      'Errors exit 3 (validation); warnings alone exit 0. A path without a file, or',
      'a file that cannot be read, exits 4 after the other files are checked.',
    );
  } else if (verb === 'export') {
    lines.push(
      'Usage: condash notes export <note> --output <file>',
      '',
      `Write an HTML visual note (${NOTE_EXTENSION}) as one HTML file that works offline,`,
      'with its images, fonts and code colours inside. The note path is absolute, or',
      'relative to the current directory or the conception root; the output path is',
      'relative to the current directory, and an existing file there is replaced.',
      'The output cannot be a note (.md, .mdx or .note.html), one of its images, or a',
      'symbolic link to one of these.',
      '',
      'A note with errors is not exported, and exits 3 as "condash notes check" does.',
      'So does an export that would exceed 30 MB because its images are too heavy.',
      'Mermaid diagrams stay as text, with a warning: export from the app to draw them.',
    );
  } else if (verb === 'classes') {
    lines.push(
      'Usage: condash notes classes',
      '',
      'Print the reference of shared classes, allowed elements and allowed CSS, as Markdown.',
    );
  } else {
    lines.push(
      'Usage: condash notes <verb>',
      '',
      'Verbs:',
      '  check <path>...                 Check HTML visual notes for errors and warnings.',
      '  export <note> --output <file>   Write a note as one HTML file that works offline.',
      '  classes                         Print the shared classes, allowed elements and CSS.',
    );
  }
  process.stdout.write(renderHelp(lines));
}

export interface NoteReport {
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

  args.positional.forEach(requireNoteName);

  const notes: NoteReport[] = [];
  const problems: string[] = [];
  for (const target of args.positional) {
    const found = await findNote(target, conceptionPath);
    if ('problem' in found) problems.push(found.problem);
    else notes.push(await checkContent(found.path, found.content, conceptionPath));
  }
  const exitCode = problems.length > 0 ? ExitCodes.NOT_FOUND : ExitCodes.VALIDATION;

  const errorCount = notes.reduce((count, note) => count + note.errors.length, 0);
  if (errorCount > 0) problems.push(`${errorCount} validation error(s)`);
  if (problems.length === 0) {
    emit(ctx, { notes }, formatReports, [], { streamField: 'notes' });
    return;
  }
  throw noteFailure(ctx, exitCode, problems, notes);
}

function requireNoteName(target: string): void {
  if (target.toLowerCase().endsWith(NOTE_EXTENSION)) return;
  throw new CliError(ExitCodes.USAGE, `expected a ${NOTE_EXTENSION} file (got ${target})`);
}

/**
 * One failure envelope for machines; for people, the reports come first because
 * an error message shows only the start of its details.
 */
export function noteFailure(
  ctx: OutputContext,
  exitCode: ConstructorParameters<typeof CliError>[0],
  problems: string[],
  notes: NoteReport[],
): CliError {
  const isMachineOutput = ctx.json || ctx.ndjson;
  if (!isMachineOutput && notes.length > 0) process.stdout.write(formatReports({ notes }));
  return new CliError(exitCode, problems.join('; '), isMachineOutput ? { notes } : {});
}

interface ExportReport extends Omit<NoteReport, 'errors'> {
  output: string;
  bytes: number;
}

async function runExport(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  const output = takeStringFlag(args, 'output');
  assertNoExtraFlags(args);
  const [target, ...others] = args.positional;
  if (!target || others.length > 0 || !output) {
    throw new CliError(ExitCodes.USAGE, 'Usage: condash notes export <note> --output <file>');
  }
  requireNoteName(target);
  const outputPath = await requireExportTarget(output);

  const found = await findNote(target, conceptionPath);
  if ('problem' in found) throw new CliError(ExitCodes.NOT_FOUND, found.problem);
  const { errors, ...note } = await checkContent(found.path, found.content, conceptionPath);
  if (errors.length > 0) {
    const problem = `${errors.length} validation error(s)`;
    throw noteFailure(ctx, ExitCodes.VALIDATION, [problem], [{ ...note, errors }]);
  }

  // The export code and its fonts load for this verb only.
  const { readNoteImage } = await import('../../main/note-image');
  const { buildNoteExport } = await import('../../shared/html-note/export/build');
  const { ExportTooHeavyError } = await import('../../shared/html-note/export/limits');
  const { pageFromSource } = await import('../../shared/html-note/export/from-source');
  const { localUrlPath } = await import('../../shared/html-note/policy');
  const exportedFiles = [found.path];
  const { diagramLines, ...page } = pageFromSource(found.content.toString('utf8'));
  const warnings: NoteIssue[] = diagramLines.map((line) => ({
    severity: 'warning',
    message: 'Mermaid diagram left as text: export the note from the app to draw it',
    line,
  }));
  const html = await buildNoteExport({
    ...page,
    file: basename(found.path),
    title: note.title || basename(found.path),
    loadImage: async (address, room) => {
      const path = localUrlPath(address);
      const imagePath = resolve(dirname(found.path), path);
      exportedFiles.push(imagePath);
      const image = await readNoteImage(imagePath, conceptionPath, room);
      const isMissing = 'problem' in image && image.problem === 'missing';
      const name = JSON.stringify(path);
      // The check has already warned about one that is missing or outside.
      if (isMissing && !note.warnings.some(({ message }) => message.endsWith(name))) {
        warnings.push({ severity: 'warning', message: `image not exported: ${name}` });
      }
      return image;
    },
  }).catch((error: unknown) => {
    if (!(error instanceof ExportTooHeavyError)) throw error;
    throw new CliError(ExitCodes.VALIDATION, error.message);
  });
  await requireExportTarget(output, exportedFiles);
  await writeExport(outputPath, html);
  const report: ExportReport = {
    ...note,
    warnings: [...note.warnings, ...warnings],
    output: outputPath,
    bytes: Buffer.byteLength(html),
  };
  emit(ctx, report, formatExport);
}

/**
 * The absolute path of `--output`, once it is known to be a place for an export.
 *
 * @param exportedFiles the files that the export was made from
 */
export async function requireExportTarget(
  output: string,
  exportedFiles: readonly string[] = [],
): Promise<string> {
  const outputPath = resolve(output);
  const { findExportTargetProblem } = await import('../../main/note-export-target');
  let targetProblem = await findExportTargetProblem(outputPath, exportedFiles);
  // resolve() dropped the slash that says a folder is meant.
  if (!targetProblem && (output.endsWith('/') || output.endsWith(sep))) {
    targetProblem = { kind: 'no-folder', message: `no such folder: ${outputPath}` };
  }
  if (targetProblem) {
    const exitCode = targetProblem.kind === 'no-folder' ? ExitCodes.NOT_FOUND : ExitCodes.USAGE;
    throw new CliError(exitCode, `--output: ${targetProblem.message}`);
  }
  return outputPath;
}

export async function writeExport(outputPath: string, html: string): Promise<void> {
  const { atomicWrite } = await import('../../main/atomic-write');
  // Not in place: the target may be a hard link to a note.
  await atomicWrite(outputPath, html).catch((error: Error) => {
    throw new CliError(ExitCodes.RUNTIME, `cannot write ${outputPath}: ${error.message}`);
  });
}

function formatExport({ output, bytes, warnings }: ExportReport): string {
  const lines = [
    `OK ${output} (${Math.ceil(bytes / 1024)} KB)`,
    ...warnings.map((issue) => formatIssue('warn ', issue)),
  ];
  return lines.join('\n') + '\n';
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

async function checkContent(
  path: string,
  content: Buffer,
  conceptionPath: string,
): Promise<NoteReport> {
  // The parser loads for this verb only, which keeps every other one fast.
  const { checkNote } = await import('../../shared/html-note/check');
  const { title, kind, issues, localReferences } = checkNote(content.toString('utf8'));
  const errors = issues.filter(({ severity }) => severity === 'error');
  if (!isUtf8(content)) errors.unshift(NOT_UTF8);
  const warnings = [
    ...issues.filter(({ severity }) => severity === 'warning'),
    ...(await localFileWarnings(path, localReferences, conceptionPath)),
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
    errors,
    warnings,
  };
}

async function localFileWarnings(
  notePath: string,
  references: NoteLocalReference[],
  conceptionPath: string,
): Promise<NoteIssue[]> {
  const conceptionRoot = await realPath(conceptionPath);
  const warnings: NoteIssue[] = [];
  const warn = (message: string, line: number): void => {
    warnings.push({ severity: 'warning', message, line });
  };
  for (const { use, path, line } of references) {
    const file = await realPath(resolve(dirname(notePath), path));
    if (file === null) {
      warn(`${use} not found: ${JSON.stringify(path)}`, line);
    } else if (use === 'image' && conceptionRoot !== null && !isInside(conceptionRoot, file)) {
      warn(`image outside the conception: ${JSON.stringify(path)}`, line);
    }
  }
  return warnings;
}

/** The path with symbolic links followed, or null when nothing is there. */
async function realPath(path: string): Promise<string | null> {
  try {
    return await fs.realpath(path);
  } catch {
    return null;
  }
}

function isInside(folder: string, path: string): boolean {
  const fromFolder = relative(folder, path);
  return fromFolder !== '..' && !fromFolder.startsWith(`..${sep}`) && !isAbsolute(fromFolder);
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

async function findNote(
  target: string,
  conceptionPath: string,
): Promise<{ path: string; content: Buffer } | { problem: string }> {
  const candidates = isAbsolute(target)
    ? [target]
    : [resolve(process.cwd(), target), join(conceptionPath, target)];
  let problem = `no such file: ${target}`;
  for (const candidate of candidates) {
    const stats = await fs.stat(candidate).catch(() => null);
    if (stats?.isDirectory()) {
      problem = `this is a directory, not a note: ${target}`;
    } else if (stats && !stats.isFile()) {
      // Reading a named pipe would wait for ever.
      problem = `this is not a regular file: ${target}`;
    } else if (stats) {
      try {
        return { path: candidate, content: await fs.readFile(candidate) };
      } catch (error) {
        return { problem: `cannot read ${target}: ${(error as Error).message}` };
      }
    }
  }
  return { problem };
}

async function runClasses(args: ParsedArgs, ctx: OutputContext): Promise<void> {
  assertNoExtraFlags(args);
  if (args.positional.length > 0) {
    throw new CliError(ExitCodes.USAGE, 'Usage: condash notes classes (it takes no argument)');
  }
  const { renderClassesDoc } = await import('../../shared/html-note/classes-doc');
  emit(ctx, { markdown: renderClassesDoc() }, ({ markdown }) => markdown);
}
