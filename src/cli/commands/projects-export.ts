import { join } from 'node:path';
import { checkNote } from '../../shared/html-note/check';
import { describeExportList, type ListSection } from '../../shared/html-note/export/export-list';
import { ExportTooHeavyError } from '../../shared/html-note/export/limits';
import { buildProjectExport, type ProjectExportList } from '../../shared/html-note/export/project';
import {
  pageWithoutBrowser,
  type ProjectNoteSource,
  type ProjectPage,
} from '../../shared/html-note/export/project-notes';
import { isHtmlNote } from '../../shared/file-category';
import { readProjectForExport, readProjectImage } from '../../main/project-export';
import { assertNoExtraFlags, takeStringFlag, type ParsedArgs } from '../parser';
import { CliError, emit, ExitCodes, type OutputContext } from '../output';
import { resolveSlug } from '../slug-resolver';
import { NOT_UTF8, noteFailure, requireExportTarget, writeExport, type NoteReport } from './notes';
import { NOUN_FLAGS } from './projects';

interface ExportReport extends ProjectExportList {
  slug: string;
  output: string;
  bytes: number;
}

/** `condash projects export`: a project as one HTML file. */
export async function exportCommand(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  const output = takeStringFlag(args, 'output');
  assertNoExtraFlags(args, NOUN_FLAGS);
  const [slug, ...others] = args.positional;
  if (!slug || others.length > 0 || !output) {
    throw new CliError(ExitCodes.USAGE, 'Usage: condash projects export <slug> --output <file>');
  }
  const outputPath = await requireExportTarget(output);
  const item = await resolveSlug(conceptionPath, slug);
  const source = await readProjectForExport(item.itemDir, conceptionPath).catch((error: Error) => {
    throw new CliError(ExitCodes.VALIDATION, error.message);
  });
  const exportedFiles = source.notes.map(({ file }) => join(item.itemDir, file));
  const { html, list } = await buildProjectExport({
    source,
    pages: preparePages(source.notes, item.itemDir, ctx),
    loadImage: (path, room) => {
      exportedFiles.push(join(conceptionPath, path));
      return readProjectImage(item.itemDir, path, conceptionPath, room);
    },
  }).catch((error: unknown) => {
    if (!(error instanceof ExportTooHeavyError)) throw error;
    throw new CliError(ExitCodes.VALIDATION, error.message);
  });
  await requireExportTarget(output, exportedFiles);
  await writeExport(outputPath, html);
  const report: ExportReport = {
    slug: item.slug,
    output: outputPath,
    bytes: Buffer.byteLength(html),
    ...list,
  };
  emit(ctx, report, formatReport);
}

/** An HTML note with errors stops the export, as it stops the export of that note alone. */
function preparePages(
  notes: readonly ProjectNoteSource[],
  itemDir: string,
  ctx: OutputContext,
): ProjectPage[] {
  const titles = new Map<string, string | null>();
  const failed: NoteReport[] = [];
  for (const { file, content, isUtf8 } of notes.filter((note) => isHtmlNote(note.file))) {
    const { title, kind, issues } = checkNote(content);
    titles.set(file, title);
    const errors = issues.filter(({ severity }) => severity === 'error');
    if (!isUtf8) errors.unshift(NOT_UTF8);
    if (errors.length === 0) continue;
    failed.push({ path: join(itemDir, file), title, kind, errors, warnings: [] });
  }
  if (failed.length > 0) {
    const names = failed.map(({ path }) => path.slice(itemDir.length + 1)).join(', ');
    throw noteFailure(ctx, ExitCodes.VALIDATION, [`not exported, errors in ${names}`], failed);
  }
  return notes.map((note) => pageWithoutBrowser(note, titles.get(note.file) ?? null));
}

function formatReport({ output, bytes, ...list }: ExportReport): string {
  const sections = describeExportList(list).map(formatSection);
  return [`OK ${output} (${Math.ceil(bytes / 1024)} KB)`, ...sections].join('\n\n') + '\n';
}

function formatSection({ title, lines }: ListSection): string {
  return [`${title}:`, ...lines.map((line) => `  ${printable(line)}`)].join('\n');
}

/** Names and paths come from files: a terminal must not obey a character in them. */
function printable(text: string): string {
  return text.replace(/\p{Cc}/gu, '\ufffd');
}
