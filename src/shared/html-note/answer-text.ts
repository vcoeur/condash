/**
 * The answers to a note as a text for email or chat: lines for a person to read,
 * then a coded block, which is all that condash reads back. This module is also
 * bundled into the exported file, so it uses only what every browser has.
 */
import type { NoteAnswer, NoteQuestionOption } from './questions';

export interface AnswerText {
  /** File name of the note, without its folder. */
  file: string;
  /** Title of the note, or its file name when it has none. */
  title: string;
  /** Question name → answer. Build it with `Object.fromEntries`: `__proto__` is a legal name. */
  answers: Record<string, NoteAnswer>;
}

interface AskedQuestion {
  name: string;
  legend: string;
  options: readonly NoteQuestionOption[];
}

type ParsedAnswerText = { ok: true; content: AnswerText } | { ok: false; problem: string };

const MARK = 'condash-answers';
const LINE_LENGTH = 64;
const MAX_WRITTEN_LENGTH = 1_000_000;
/** Higher, since quoting and wrapping add characters on the way. */
const MAX_READ_LENGTH = 2 * MAX_WRITTEN_LENGTH;

/** What email and chat add inside the block: spaces, line breaks, `>` and invisible characters. */
const ADDED_IN_TRANSIT = /[\s>\u00ad\u200b-\u200f\u2060]+/g;

/**
 * The text a reader sends back: readable lines, then a coded block with a checksum.
 *
 * @param content the note and the answers to send
 * @param questions legends and option labels for the readable lines
 * @throws when the answers are too long to be read back
 */
export function formatAnswerText(content: AnswerText, questions: readonly AskedQuestion[]): string {
  const questionsByName = new Map(questions.map((question) => [question.name, question]));
  const answers = Object.entries(content.answers);
  const readable = answers.map(([name, answer]) => {
    const question = questionsByName.get(name);
    return `${question?.legend || name}\n${readableAnswer(answer, question?.options ?? [])}`;
  });
  const data = encode(JSON.stringify([content.file, content.title, answers]));
  const block = `${MARK}.1.${checksum(data)}.${data}.end`;
  const text = [
    `Answers to "${content.title.replace(/\s+/g, ' ')}" (${content.file})`,
    ...readable,
    // The colon also keeps an answer that mentions the mark apart from the block.
    `For condash, please keep these lines:\n${wrap(block)}`,
  ].join('\n\n');
  if (text.length > MAX_WRITTEN_LENGTH) {
    throw new Error('the answers are too long to be sent as a text');
  }
  return `${text}\n`;
}

/**
 * Read back the text of {@link formatAnswerText}, whatever surrounds it. Anybody
 * may have written it: the content still has to be compared with the note.
 *
 * @returns the content, or a sentence saying why the text cannot be read
 */
export function parseAnswerText(text: string): ParsedAnswerText {
  if (text.length > MAX_READ_LENGTH) {
    return refused(`The text is too long: condash reads up to ${MAX_READ_LENGTH} characters.`);
  }
  const compact = text.replace(ADDED_IN_TRANSIT, '');
  if (!compact.includes(MARK)) {
    return refused(`There are no answers for condash in this text: no line has "${MARK}".`);
  }
  const blocks = new Map<string, string>();
  for (const [block, sum, data] of compact.matchAll(
    /condash-answers\.1\.([0-9a-f]{8})\.([A-Za-z0-9+/]+)\.end/g,
  )) {
    if (checksum(data) === sum) blocks.set(block, data);
  }
  if (blocks.size > 1) {
    return refused('The text holds several different sets of answers. Paste one at a time.');
  }
  const [data] = blocks.values();
  const content = data === undefined ? null : readContent(data);
  return content
    ? { ok: true, content }
    : refused('The answers are damaged or incomplete. Copy the whole text again.');
}

function refused(problem: string): ParsedAnswerText {
  return { ok: false, problem };
}

function readableAnswer(answer: NoteAnswer, options: readonly NoteQuestionOption[]): string {
  if (answer.length === 0) return '  (no answer)';
  if (typeof answer === 'string') return answer.replace(/^/gm, '  ');
  const labels = new Map(options.map(({ value, label }) => [value, label]));
  return answer.map((value) => `  - ${labels.get(value) || value}`).join('\n');
}

function wrap(block: string): string {
  const lines: string[] = [];
  for (let start = 0; start < block.length; start += LINE_LENGTH) {
    lines.push(block.slice(start, start + LINE_LENGTH));
  }
  return lines.join('\n');
}

/** UTF-8 in base64. Its alphabet has none of the signs that chats turn into bold or italics. */
function encode(text: string): string {
  const bytes = Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte));
  return btoa(bytes.join('')).replace(/=+$/, '');
}

function decode(data: string): string {
  const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** FNV-1a. It finds accidental damage; it does not prove who wrote the text. */
function checksum(data: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < data.length; index += 1) {
    hash = Math.imul(hash ^ data.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function readContent(data: string): AnswerText | null {
  let value: unknown;
  try {
    value = JSON.parse(decode(data));
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [file, title, answers] = value as unknown[];
  if (typeof file !== 'string' || typeof title !== 'string') return null;
  if (!Array.isArray(answers) || !answers.every(isAnswerEntry)) return null;
  if (hasDuplicates(answers.map(([name]) => name))) return null;
  // Unlike an assignment, this makes `__proto__` an ordinary property.
  return { file, title, answers: Object.fromEntries(answers) };
}

function isAnswerEntry(value: unknown): value is [string, NoteAnswer] {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [name, answer] = value as unknown[];
  if (typeof name !== 'string') return false;
  if (typeof answer === 'string') return true;
  return (
    Array.isArray(answer) &&
    answer.every((option) => typeof option === 'string') &&
    !hasDuplicates(answer)
  );
}

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}
