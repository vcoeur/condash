import { promises as fs } from 'node:fs';
import { basename, dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { FRONTMATTER_DELIMITER_LINE, hasInvalidYamlHeader, parseHeader } from '../shared/header';
import { KNOWN_NEXT_ACTORS, type NextChangeResult, type NextFields } from '../shared/types';
import { CliError, validation } from '../cli/output';
import { resolveBlockingSlugs } from '../cli/slug-resolver';
import { atomicWrite } from './atomic-write';
import { detectEol, withFileQueue } from './mutate-shared';
import { renderNextLines } from './rewrite-headers';

/**
 * Writer of the header fields that say who or what moves a project next. It
 * replaces the lines of these fields and leaves every other line as it was.
 */

const NO_NEXT: NextFields = { next: null, nextReason: null, nextBlockedBy: [] };

/** The README says something else than what the caller had seen. */
class NextChangedError extends Error {
  constructor(readonly current: NextFields) {
    super('The README changed meanwhile');
  }
}

const NEXT_KEY_LINE = /^(?:next|next_reason|next_blocked_by)[ \t]*:/;
/** A line that belongs to the key above it: a list item or an indented line. */
const CONTINUATION_LINE = /^(?:[ \t]+\S|-(?:\s|$))/;

/**
 * State who or what moves a project next, in place of what was stated before.
 *
 * @param readmePath the project's README
 * @param value one of `KNOWN_NEXT_ACTORS`
 * @param reason one line that says why; required for `user`, and for `blocked`
 *   when no blocking project is given
 * @param blockedBy full dated slugs of the blocking projects, only for `blocked`
 * @param expected when given, what the README must still say for the write to happen;
 *   fields of the wrong type are then refused instead of replaced
 * @throws CliError (validation), with nothing written, when the values do not go
 *   together, the project is done, or its header cannot be edited safely
 */
export async function setNext(
  readmePath: string,
  value: string,
  reason: string | null,
  blockedBy: readonly string[],
  expected?: NextFields,
): Promise<NextFields> {
  if (!(KNOWN_NEXT_ACTORS as readonly string[]).includes(value)) {
    validation(`Next '${value}' not in {${KNOWN_NEXT_ACTORS.join(', ')}}`);
  }
  const nextReason = reason?.trim() || null;
  if (nextReason && /[\r\n\u2028\u2029]/.test(nextReason)) {
    validation('The reason must be a single line');
  }
  if (value === 'user' && !nextReason) validation(`'user' needs a reason`);
  if (value === 'blocked' && !nextReason && blockedBy.length === 0) {
    validation(`'blocked' needs a reason or a blocking project`);
  }
  if (value !== 'blocked' && blockedBy.length > 0) {
    validation(`Blocking projects only apply to 'blocked'`);
  }
  if (blockedBy.includes(basename(dirname(readmePath)))) {
    validation('A project cannot block itself');
  }
  const fields = { next: value, nextReason, nextBlockedBy: [...new Set(blockedBy)] };
  await replaceNextFields(readmePath, fields, expected);
  return fields;
}

/**
 * Remove what was stated about who or what moves a project next.
 *
 * @param readmePath the project's README
 * @param expected when given, what the README must still say for the write to happen;
 *   fields of the wrong type are then refused instead of removed
 * @throws CliError (validation), with nothing written, when the header cannot be
 *   edited safely
 */
export async function clearNext(readmePath: string, expected?: NextFields): Promise<void> {
  await replaceNextFields(readmePath, NO_NEXT, expected);
}

/**
 * The change as the app asks for it: only over what the user had on screen, and
 * with a refusal as an answer rather than an exception.
 *
 * @param conceptionPath root of the tree that holds the blocking projects
 * @param readmePath the project's README
 * @param fields what to write; a null `next` removes the three fields
 * @param expected what the user had on screen
 */
export async function changeNext(
  conceptionPath: string,
  readmePath: string,
  fields: NextFields,
  expected: NextFields,
): Promise<NextChangeResult> {
  try {
    if (fields.next === null) {
      await clearNext(readmePath, expected);
      return { outcome: 'saved', fields: NO_NEXT };
    }
    const blockedBy = await resolveBlockingSlugs(conceptionPath, fields.nextBlockedBy);
    const saved = await setNext(readmePath, fields.next, fields.nextReason, blockedBy, expected);
    return { outcome: 'saved', fields: saved };
  } catch (error) {
    if (error instanceof NextChangedError) return { outcome: 'changed', current: error.current };
    if (error instanceof CliError) return { outcome: 'refused', message: error.message };
    throw error;
  }
}

async function replaceNextFields(
  readmePath: string,
  fields: NextFields,
  expected?: NextFields,
): Promise<void> {
  await withFileQueue(readmePath, async () => {
    const raw = await fs.readFile(readmePath, 'utf8');
    if (hasInvalidYamlHeader(raw)) {
      validation('The YAML of the header is invalid: correct it by hand');
    }
    const before = parseHeader(raw);
    const { next, nextReason, nextBlockedBy } = before;
    const current: NextFields = { next, nextReason, nextBlockedBy };
    // Ahead of the comparison: a question about replacing would end in this refusal.
    if (fields.next && before.status === 'done') {
      validation('The project is done: nothing moves it next');
    }
    // The app shows such a value as absent, so the user cannot know it would be lost.
    if (expected && before.nextMistyped.length > 0) {
      const names = before.nextMistyped.map((name) => `\`${name}\``).join(', ');
      validation(`The README has a value that condash cannot read in ${names}: correct it by hand`);
    }
    if (expected && !isDeepStrictEqual(current, expected)) throw new NextChangedError(current);
    const updated = withNextFields(raw, fields);
    // The edit works on lines, so YAML it does not expect could be cut in the
    // middle. The parser has the last word before anything is written.
    if (!isDeepStrictEqual(parseHeader(updated), { ...before, ...fields, nextMistyped: [] })) {
      validation(
        'The layout of `next`, `next_reason` or `next_blocked_by` cannot be edited safely by this command: edit these fields by hand',
      );
    }
    if (updated !== raw) await atomicWrite(readmePath, updated);
  });
}

function withNextFields(raw: string, fields: NextFields): string {
  const lineEnd = detectEol(raw) === '\r\n' ? '\r' : '';
  // Split on `\n` alone: each line keeps its own `\r`, even in a mixed file.
  const lines = raw.split('\n');
  const isDelimiter = (line: string): boolean =>
    FRONTMATTER_DELIMITER_LINE.test(line.replace(/^\uFEFF|\r$/g, ''));
  const closing = lines.findIndex((line, index) => index > 0 && isDelimiter(line));
  if (!isDelimiter(lines[0]) || closing === -1) {
    validation('The README has no YAML header: run `condash projects rewrite-headers` first');
  }

  const header: string[] = [];
  let insertAt = -1;
  let inNextField = false;
  for (const line of lines.slice(1, closing)) {
    if (NEXT_KEY_LINE.test(line)) {
      inNextField = true;
      if (insertAt === -1) insertAt = header.length;
      continue;
    }
    inNextField = inNextField && CONTINUATION_LINE.test(line);
    if (!inNextField) header.push(line);
  }
  if (insertAt === -1) {
    const statusIndex = header.findIndex((line) => /^status[ \t]*:/.test(line));
    insertAt = statusIndex === -1 ? header.length : statusIndex + 1;
  }
  header.splice(insertAt, 0, ...renderNextLines(fields).map((line) => line + lineEnd));
  return [lines[0], ...header, ...lines.slice(closing)].join('\n');
}
