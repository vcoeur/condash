import type {
  CodeAnnotation,
  ColumnsData,
  FileTreeEntry,
  KitNode,
  PlanBlock,
  PlanDocument,
  Question,
  QuestionFormData,
  SourcePlace,
} from '@shared/plan-blocks/schemas';
import { addToHistory, isPutBack, type AnswerHistory } from '../answer-history';
import { escapeHtml } from '../escape-html';
import { changedSpans } from '../text-difference';

/**
 * Pure logic for the plan/review viewer blocks: line-range parsing, diff row
 * pairing, file-tree building, legacy kit-tree → HTML mapping, and CSS
 * scoping. No DOM, no Solid, no heavy deps — tested in `data.test.ts`.
 */

/** Parse an annotation line range (`"12"` or `"12-18"`) to inclusive bounds. */
export function parseLineRange(range: string): { start: number; end: number } | null {
  const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(range.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] !== undefined ? Number(match[2]) : start;
  return end >= start ? { start, end } : { start: end, end: start };
}

/** Line numbers (1-indexed) an annotation set covers, per side. */
export function annotatedLines(
  annotations: readonly CodeAnnotation[] | undefined,
  side: 'before' | 'after',
): Set<number> {
  const out = new Set<number>();
  for (const annotation of annotations ?? []) {
    if ((annotation.side ?? 'after') !== side) continue;
    const range = parseLineRange(annotation.lines);
    if (!range) continue;
    for (let line = range.start; line <= range.end; line += 1) out.add(line);
  }
  return out;
}

/** One line-diff change part, structurally matching jsdiff's `Change`. */
export interface DiffChange {
  value: string;
  added?: boolean;
  removed?: boolean;
}

export type DiffRowKind = 'context' | 'added' | 'removed';

/** One side of a split-diff row (absent on the opposite side of an add/remove). */
export interface DiffCell {
  num: number;
  text: string;
  kind: DiffRowKind;
}

export interface SplitDiffRow {
  left?: DiffCell;
  right?: DiffCell;
}

export interface UnifiedDiffRow {
  numBefore?: number;
  numAfter?: number;
  text: string;
  kind: DiffRowKind;
}

function changeLines(change: DiffChange): string[] {
  const lines = change.value.split('\n');
  // A trailing newline produces one empty trailing element — not a real line.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Pair jsdiff line changes into side-by-side rows: a removed run aligns with
 * the added run that follows it (the modify case); unpaired lines leave the
 * other cell empty.
 */
export function computeSplitRows(changes: readonly DiffChange[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let leftNum = 1;
  let rightNum = 1;
  let index = 0;
  while (index < changes.length) {
    const change = changes[index];
    if (!change.added && !change.removed) {
      for (const text of changeLines(change)) {
        rows.push({
          left: { num: leftNum++, text, kind: 'context' },
          right: { num: rightNum++, text, kind: 'context' },
        });
      }
      index += 1;
      continue;
    }
    const removed = change.removed ? changeLines(change) : [];
    let added: string[] = [];
    let consumed = 1;
    if (change.removed && changes[index + 1]?.added) {
      added = changeLines(changes[index + 1]);
      consumed = 2;
    } else if (change.added) {
      added = changeLines(change);
    }
    const height = Math.max(removed.length, added.length);
    for (let i = 0; i < height; i += 1) {
      rows.push({
        left:
          i < removed.length ? { num: leftNum++, text: removed[i], kind: 'removed' } : undefined,
        right: i < added.length ? { num: rightNum++, text: added[i], kind: 'added' } : undefined,
      });
    }
    index += consumed;
  }
  return rows;
}

/** Flatten jsdiff line changes into unified-view rows. */
export function computeUnifiedRows(changes: readonly DiffChange[]): UnifiedDiffRow[] {
  const rows: UnifiedDiffRow[] = [];
  let beforeNum = 1;
  let afterNum = 1;
  for (const change of changes) {
    for (const text of changeLines(change)) {
      if (change.added) rows.push({ numAfter: afterNum++, text, kind: 'added' });
      else if (change.removed) rows.push({ numBefore: beforeNum++, text, kind: 'removed' });
      else rows.push({ numBefore: beforeNum++, numAfter: afterNum++, text, kind: 'context' });
    }
  }
  return rows;
}

/** Directory node built from slash-delimited file-tree entry paths. */
export interface FileTreeNode {
  name: string;
  path: string;
  children: FileTreeNode[];
  entry?: FileTreeEntry;
}

/** Fold flat entries into a directory tree, preserving entry order within a dir. */
export function buildFileTree(entries: readonly FileTreeEntry[]): FileTreeNode[] {
  const roots: FileTreeNode[] = [];
  const byPath = new Map<string, FileTreeNode>();
  for (const entry of entries) {
    const segments = entry.path.split('/').filter(Boolean);
    let parentList = roots;
    let prefix = '';
    for (let i = 0; i < segments.length; i += 1) {
      prefix = prefix === '' ? segments[i] : `${prefix}/${segments[i]}`;
      let node = byPath.get(prefix);
      if (!node) {
        node = { name: segments[i], path: prefix, children: [] };
        byPath.set(prefix, node);
        parentList.push(node);
      }
      if (i === segments.length - 1) node.entry = entry;
      parentList = node.children;
    }
  }
  return roots;
}

/** Legacy kit elements → semantic HTML the wireframe CSS already themes. The
 *  mapping is best-effort display of old screens; new screens carry `html`. */
export function kitNodesToHtml(nodes: readonly KitNode[]): string {
  return nodes.map(kitNodeToHtml).join('');
}

function textProp(props: Record<string, unknown>): string {
  const value = props.text ?? props.label ?? props.title ?? '';
  return escapeHtml(String(value));
}

function kitNodeToHtml(node: KitNode): string {
  const inner = kitNodesToHtml(node.children);
  const text = textProp(node.props);
  switch (node.el) {
    case 'Title':
      return `<h3>${text}</h3>`;
    case 'Text':
    case 'Label':
      return `<p>${text}</p>`;
    case 'Muted':
      return `<p class="wf-muted">${text}</p>`;
    case 'Btn':
    case 'Button':
      return `<button${node.props.primary ? ' class="primary"' : ''}>${text}</button>`;
    case 'Pill':
    case 'Chip':
      return `<span class="wf-pill${node.props.accent ? ' accent' : ''}">${text}</span>`;
    case 'Input':
      return `<input value="${text}" />`;
    case 'Card':
    case 'Box':
      return `<div class="wf-card">${text}${inner}</div>`;
    case 'Row':
      return `<div style="display:flex;gap:10px;align-items:flex-start">${inner}</div>`;
    case 'Sidebar':
      return `<aside style="display:flex;flex-direction:column;gap:6px;min-width:130px">${inner}</aside>`;
    case 'Main':
      return `<main style="flex:1;display:flex;flex-direction:column;gap:8px">${inner}</main>`;
    case 'NavItem':
      return `<div class="wf-kit-nav${node.props.active ? ' active' : ''}">${text}</div>`;
    case 'Lines': {
      const count = typeof node.props.n === 'number' ? Math.min(node.props.n, 12) : 3;
      return Array.from(
        { length: count },
        (_, i) => `<div class="wf-kit-line" style="width:${90 - i * 12}%"></div>`,
      ).join('');
    }
    case 'FrameScreen':
      return `<div class="wf-card">${text}${inner}</div>`;
    default:
      // Unknown kit element: show its text and children in a plain box so
      // the screen still communicates layout intent.
      return `<div class="wf-box">${text}${inner}</div>`;
  }
}

/**
 * Prefix every top-level selector in an author-supplied CSS string with the
 * given scope selector so diagram/custom-html styles can't leak into the app.
 * Handles plain rules and one level of `@media`/`@supports` nesting; other
 * at-rules (`@import`, `@font-face`, `@keyframes`) are dropped — plan visuals
 * have no business loading resources or declaring fonts.
 */
export function scopeCss(css: string, scope: string): string {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return scopeRuleList(withoutComments, scope);
}

function scopeRuleList(css: string, scope: string): string {
  const out: string[] = [];
  let rest = css;
  while (rest.trim() !== '') {
    const braceStart = rest.indexOf('{');
    if (braceStart === -1) break;
    const header = rest.slice(0, braceStart).trim();
    const bodyEnd = matchingBrace(rest, braceStart);
    if (bodyEnd === -1) break;
    const body = rest.slice(braceStart + 1, bodyEnd);
    rest = rest.slice(bodyEnd + 1);
    if (header.startsWith('@media') || header.startsWith('@supports')) {
      out.push(`${header} { ${scopeRuleList(body, scope)} }`);
      continue;
    }
    if (header.startsWith('@')) continue;
    const selectors = header
      .split(',')
      .map((selector) => `${scope} ${selector.trim()}`)
      .join(', ');
    out.push(`${selectors} { ${body.trim()} }`);
  }
  return out.join('\n');
}

/** Index of the `}` closing the `{` at `openIndex`, or -1 when unbalanced. */
function matchingBrace(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Parse a JSON example string for the explorer; error text on failure. */
export function tryParseJson(text: string): { value?: unknown; error?: string } {
  try {
    return { value: JSON.parse(text) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** The question forms that take answers, in the order of the document, those in columns
 *  included. */
export function collectQuestionForms(blocks: readonly PlanBlock[]): PlanBlock[] {
  return blocks.flatMap((block) => {
    if (block.type === 'question-form') return [block];
    if (block.type !== 'columns') return [];
    return (block.data as unknown as ColumnsData).columns.flatMap((column) =>
      collectQuestionForms(column.blocks),
    );
  });
}

/** A block with a key that it keeps when the document changes around it. Its id may not:
 *  without one in the file, it is its position. */
export type KeyedBlock = PlanBlock & { key: number };

/** What a block says, without the ids and places of the blocks in it, which change with
 *  what stands above them. */
const contentOf = ({ type, data }: PlanBlock): string =>
  JSON.stringify([type, data], (name, value) =>
    type === 'columns' && name === 'blocks' && Array.isArray(value)
      ? value.map((block) => [block?.type, block?.data])
      : value,
  );

/**
 * Give each block the key of the one it was in the last state of the document. Those that
 * did not change keep theirs; between them, a block takes the key of the next one of its type
 * that went.
 */
export function keyBlocks(
  previous: readonly KeyedBlock[],
  blocks: readonly PlanBlock[],
): KeyedBlock[] {
  const newTexts = blocks.map(contentOf);
  const keys = new Map<number, number>();
  let place = 0;
  let nextPlace = 0;
  const keepUntil = (end: number): void => {
    while (place < end) keys.set(nextPlace++, previous[place++].key);
  };
  for (const { from, to, nextFrom, nextTo } of changedSpans(previous.map(contentOf), newTexts)) {
    keepUntil(from);
    const gone = previous.slice(from, to);
    let added = [...blocks.keys()].slice(nextFrom, nextTo);
    if (gone.length === 1) {
      // A block written in the middle of a text cuts it in parts: the longest one keeps the key.
      added.sort((one, other) => newTexts[other].length - newTexts[one].length);
    }
    for (const { type, key } of gone) {
      const at = added.findIndex((index) => blocks[index].type === type);
      if (at < 0) continue;
      keys.set(added[at], key);
      added = added.slice(at + 1);
    }
    [place, nextPlace] = [to, nextTo];
  }
  keepUntil(previous.length);
  let lastKey = Math.max(-1, ...previous.map(({ key }) => key));
  return blocks.map((block, index) => ({ ...block, key: keys.get(index) ?? (lastKey += 1) }));
}

/** Answers by question id: an option id, option ids, or free text. An empty one clears the
 *  answer. */
export type Answers = Record<string, string | string[]>;

export interface PendingFormAnswers {
  form: PlanBlock;
  answers: Answers;
}

/** A document, and the text that it was read from. */
export interface ReadDocument {
  source: string;
  doc: PlanDocument;
  /** What read it: loaded with the first document. */
  parse: (text: string) => PlanDocument;
}

const questionsOf = (form: PlanBlock): Question[] =>
  (form.data as unknown as QuestionFormData).questions;

/** A question may have the name of something that every object has, such as `constructor`. */
const answerIn = (answers: Answers, id: string): string | string[] | undefined =>
  Object.hasOwn(answers, id) ? answers[id] : undefined;

function filledParts(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value.trim() === '' ? [] : [value];
}

function isSameAnswer(
  one: string | string[] | undefined,
  other: string | string[] | undefined,
): boolean {
  const [left, right] = [filledParts(one), filledParts(other)];
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

/** What each question of a form holds after a save: the same value as before, unless the
 *  reader changed it. */
function answersAfter(form: PlanBlock, answers: Answers): (string | string[] | undefined)[] {
  const before = seedAnswers(questionsOf(form));
  return questionsOf(form).map(({ id, answer }) => {
    const value = answerIn(answers, id);
    if (isSameAnswer(value, answerIn(before, id))) return answer;
    return filledParts(value).length > 0 ? value : undefined;
  });
}

/** The questions whose answer the reader changed. */
const changedQuestions = ({ form, answers }: PendingFormAnswers): Question[] => {
  const after = answersAfter(form, answers);
  return questionsOf(form).filter(({ answer }, index) => after[index] !== answer);
};

/** The unsaved answers, for the reader to keep elsewhere. */
export function unsavedAsText(pending: readonly PendingFormAnswers[]): string {
  return pending
    .flatMap((form) =>
      changedQuestions(form).map(({ id, title, options = [] }) => {
        const labels = filledParts(answerIn(form.answers, id)).map(
          (part) => options.find((option) => option.id === part)?.label ?? part,
        );
        return `${title}\n${labels.join(', ') || '(no answer)'}`;
      }),
    )
    .join('\n\n');
}

/** What the reader did in the forms, by form id. */
export interface ReaderAnswers {
  drafts: ReadonlyMap<string, Answers>;
  /** The answers before the reader first changed them, or the last ones that somebody else
   *  has written since. */
  before: ReadonlyMap<string, Answers>;
  /** What each question of these forms has held in the file. */
  inFile: ReadonlyMap<string, QuestionHistories>;
  /** The answered forms that somebody else took out: an older version can bring them back. */
  gone: readonly GoneForm[];
}

interface GoneForm {
  form: PlanBlock;
  earlier: Answers;
  histories: QuestionHistories | undefined;
}

type FileAnswer = string | string[] | undefined;
type QuestionHistories = ReadonlyMap<string, AnswerHistory<FileAnswer>>;

export const noAnswers: ReaderAnswers = {
  drafts: new Map(),
  before: new Map(),
  inFile: new Map(),
  gone: [],
};

const withAnswersOf = (
  form: PlanBlock,
  histories: QuestionHistories | undefined,
  isReaders: boolean,
): QuestionHistories => {
  const answers = seedAnswers(questionsOf(form));
  return new Map(
    questionsOf(form).map(({ id }) => [
      id,
      addToHistory(histories?.get(id), answerIn(answers, id), isReaders, isSameAnswer),
    ]),
  );
};

/**
 * A save finished. What the reader did stays, since they may have gone on meanwhile.
 *
 * @param forms The forms before the save.
 * @param savedForms The same ones, as the file holds them now.
 */
export function finishSave(
  reader: ReaderAnswers,
  forms: readonly PlanBlock[],
  savedForms: readonly PlanBlock[],
): ReaderAnswers {
  const inFile = new Map(reader.inFile);
  for (const form of forms) {
    const saved = savedForms.find(({ id }) => id === form.id);
    const before = withAnswersOf(form, inFile.get(form.id), false);
    if (saved) inFile.set(form.id, withAnswersOf(saved, before, true));
  }
  return { ...reader, inFile };
}

/**
 * Somebody else changed the document: put what the reader did into the forms it has now, and
 * the saved answers that it takes back to an earlier value.
 *
 * @returns null when an unsaved answer has no place there, or when its question holds another
 *   new answer: only the reader could choose between the two
 */
export function mergeAnswers(
  forms: readonly PlanBlock[],
  reader: ReaderAnswers,
  freshForms: readonly PlanBlock[],
): ReaderAnswers | null {
  const drafts = new Map<string, Answers>();
  const before = new Map<string, Answers>();
  const inFile = new Map<string, QuestionHistories>();
  const gone: GoneForm[] = [];
  const known = [
    ...forms.map((form) => ({
      form,
      draft: reader.drafts.get(form.id),
      earlier: reader.before.get(form.id),
      histories: reader.inFile.get(form.id),
      fresh: sameForm(form, forms, freshForms),
    })),
    ...reader.gone.map((entry) => ({
      ...entry,
      draft: undefined,
      fresh: returnedForm(entry.form, forms, freshForms),
    })),
  ];
  for (const { form, draft, earlier, histories, fresh } of known) {
    const saved = seedAnswers(questionsOf(form));
    const mine = draft ? changedQuestions({ form, answers: draft }).map(({ id }) => id) : [];
    if (mine.length === 0 && !earlier) continue;
    if (!fresh) {
      if (mine.length > 0) return null;
      if (earlier) gone.push({ form, earlier, histories });
      continue;
    }
    const theirs = seedAnswers(questionsOf(fresh));
    const isChangedThere = (id: string): boolean =>
      !isSameAnswer(answerIn(theirs, id), answerIn(saved, id));
    const isAsked = (id: string): boolean => questionsOf(form).some((asked) => asked.id === id);
    // A question that was taken out of the form, and is there again, has its last answer.
    const shown = (id: string): FileAnswer =>
      isAsked(id) ? answerIn(draft ?? saved, id) : histories?.get(id)?.latest;
    const hasPlace = (id: string): boolean => {
      const question = questionsOf(fresh).find((candidate) => candidate.id === id);
      return question !== undefined && takesAnswer(question, shown(id) ?? '');
    };
    const takenBack = questionsOf(fresh).flatMap(({ id }) =>
      hasPlace(id) && isPutBack(histories?.get(id), answerIn(theirs, id), shown(id), isSameAnswer)
        ? [id]
        : [],
    );
    for (const id of mine) {
      if (!hasPlace(id)) return null;
      const isOtherAnswer = isChangedThere(id) && !isSameAnswer(answerIn(theirs, id), shown(id));
      if (isOtherAnswer && !takenBack.includes(id)) return null;
    }
    const kept = [...new Set([...mine, ...takenBack])];
    if (kept.length > 0) {
      const answers = kept.map((id): [string, string | string[]] => [id, shown(id) ?? '']);
      drafts.set(fresh.id, { ...theirs, ...Object.fromEntries(answers) });
    }
    if (earlier) {
      const undoTo = questionsOf(fresh).map(({ id }): [string, string | string[]] => [
        id,
        answerIn(isChangedThere(id) && !takenBack.includes(id) ? theirs : earlier, id) ?? '',
      ]);
      before.set(fresh.id, Object.fromEntries(undoTo));
    }
    const next = new Map([...(histories ?? []), ...withAnswersOf(fresh, histories, false)]);
    for (const id of takenBack) next.set(id, histories!.get(id)!);
    inFile.set(fresh.id, next);
  }
  return { drafts, before, inFile, gone };
}

/** An id that is not in the file is only a position, which another form can take: such a form
 *  is known by its questions, and by its rank among those that ask the same. */
function sameForm(
  form: PlanBlock,
  forms: readonly PlanBlock[],
  freshForms: readonly PlanBlock[],
): PlanBlock | undefined {
  const sameId = withSameId(form, freshForms);
  if (sameId) return sameId;
  const asked = questionsText(form);
  const isAlike = (candidate: PlanBlock): boolean => questionsText(candidate) === asked;
  const alike = forms.filter(isAlike);
  const freshAlike = freshForms.filter(isAlike);
  return alike.length === freshAlike.length ? freshAlike[alike.indexOf(form)] : undefined;
}

/** A form that was gone. When another one asks the same, only its own id tells which it is. */
const returnedForm = (
  form: PlanBlock,
  forms: readonly PlanBlock[],
  freshForms: readonly PlanBlock[],
): PlanBlock | undefined =>
  forms.some((other) => questionsText(other) === questionsText(form))
    ? withSameId(form, freshForms)
    : sameForm(form, [form], freshForms);

const hasOwnId = (form: PlanBlock): boolean => form.place?.idAt === undefined;
const withSameId = (form: PlanBlock, freshForms: readonly PlanBlock[]): PlanBlock | undefined =>
  hasOwnId(form) ? freshForms.find((fresh) => fresh.id === form.id && hasOwnId(fresh)) : undefined;

const questionsText = (form: PlanBlock): string =>
  JSON.stringify(questionsOf(form).map(({ answer: _, ...question }) => question));

function takesAnswer({ mode, options = [] }: Question, answer: string | string[]): boolean {
  const parts = filledParts(answer);
  if (parts.length === 0) return true;
  if (Array.isArray(answer) !== (mode === 'multi')) return false;
  return mode === 'freeform' || parts.every((part) => options.some(({ id }) => id === part));
}

interface Edit extends SourcePlace {
  text: string;
}

function editsOf({ form, answers }: PendingFormAnswers): Edit[] {
  const { idAt, questions } = form.place!;
  // The answers are kept under this id, so the form keeps it.
  const edits: Edit[] =
    idAt === undefined ? [] : [{ start: idAt, end: idAt, text: ` id=${JSON.stringify(form.id)}` }];
  answersAfter(form, answers).forEach((value, index) => {
    const { addAt, answer } = questions[index];
    if (value === questionsOf(form)[index].answer) return;
    if (value === undefined) {
      edits.push(...(answer?.cuts ?? []).map((cut) => ({ ...cut, text: '' })));
    } else if (answer) edits.push({ ...answer.value, text: JSON.stringify(value) });
    else edits.push({ start: addAt, end: addAt, text: `, answer: ${JSON.stringify(value)}` });
  });
  return edits;
}

/** What a document says once these answers are in its forms, to compare two of them. An answer
 *  can move the lines of the issues, so these are left out. */
function contentWith(doc: PlanDocument, pending: readonly PendingFormAnswers[]): string {
  const answersOf = new Map(pending.map(({ form, answers }) => [form.id, answers]));
  const contentOfBlock = (block: PlanBlock): unknown => {
    const { type, id, data } = block;
    if (type === 'columns') {
      const columns = (data as unknown as ColumnsData).columns.map((column) => ({
        ...column,
        blocks: column.blocks.map(contentOfBlock),
      }));
      return [type, id, { ...data, columns }];
    }
    if (type !== 'question-form') return [type, id, data];
    const after = answersAfter(block, answersOf.get(id) ?? seedAnswers(questionsOf(block)));
    const questions = questionsOf(block).map(({ answer: _, ...question }, index) => [
      question,
      after[index],
    ]);
    return [type, id, { ...data, questions }];
  };
  return JSON.stringify([
    doc.blocks.map(contentOfBlock),
    doc.issues.map(({ severity, message }) => [severity, message]),
  ]);
}

/**
 * Write the answers of all the forms into the text of the document. Only the answers that the
 * reader changed are touched, and the result is read again: it must say the same as before in
 * everything else.
 *
 * @returns The new text, or null when that is not so: nothing must be written then.
 */
export function applyAllAnswers(
  { source, doc, parse }: ReadDocument,
  pending: readonly PendingFormAnswers[],
): string | null {
  if (pending.some(({ form }) => !form.place)) return null;
  // From the end, so that the places before stay right.
  const edits = pending.flatMap(editsOf).sort((one, other) => other.start - one.start);
  const next = edits.reduce(
    (text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end),
    source,
  );
  return contentWith(parse(next), []) === contentWith(doc, pending) ? next : null;
}

/** The answers a freshly-parsed form starts from — the `answer` already written
 *  into each question. Both the form block (as its initial value) and the
 *  viewer's dirty check (as the baseline) derive from this one function. */
export function seedAnswers(questions: readonly Question[]): Answers {
  return Object.fromEntries(
    questions.flatMap(({ id, answer }) => {
      if (answer === undefined) return [];
      // A copy: an update of the document changes its lists in place.
      return [[id, Array.isArray(answer) ? [...answer] : answer]];
    }),
  );
}

/** Whether two answer maps hold the same answers. An absent key and an empty
 *  value are the same thing — both clear the question — so clearing a never-set
 *  answer doesn't read as an unsaved edit. */
export function answersEqual(one: Answers, other: Answers): boolean {
  return [...Object.keys(one), ...Object.keys(other)].every((id) =>
    isSameAnswer(answerIn(one, id), answerIn(other, id)),
  );
}
