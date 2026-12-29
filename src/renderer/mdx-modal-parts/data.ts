import type {
  CodeAnnotation,
  FileTreeEntry,
  KitNode,
  PlanBlock,
  Question,
} from '@shared/plan-blocks/schemas';
import { escapeHtml } from '../escape-html';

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

/** Serialize a JSON-ish value to a static MDX literal the plan parser accepts:
 *  identifier-keyed objects, arrays, and JSON string/number/boolean scalars.
 *  Every key in a question object is a valid identifier, so none are quoted. */
export function serializeLiteral(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(serializeLiteral).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, item]) => item !== undefined,
    );
    return `{ ${entries.map(([key, item]) => `${key}: ${serializeLiteral(item)}`).join(', ')} }`;
  }
  return 'null';
}

/** Index of the `>` closing a self-closing tag whose attributes begin at
 *  `from`, tracking balanced braces/brackets and strings so a `/>` inside an
 *  attribute value never ends the tag early. -1 when unbalanced. */
function scanSelfCloseEnd(source: string, from: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < source.length; i += 1) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth -= 1;
    else if (ch === '/' && source[i + 1] === '>' && depth === 0) return i + 1;
  }
  return -1;
}

/** Whether a `<QuestionForm …/>` element's text declares the given `id` —
 *  matches `id="x"`, `id='x'`, or `id={"x"}` / `id={'x'}`. */
function elementDeclaresId(element: string, id: string): boolean {
  const match = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(["'])([^"']*)\3\s*\})/.exec(element);
  if (!match) return false;
  return (match[1] ?? match[2] ?? match[4]) === id;
}

/** Char ranges covered by fenced code blocks (``` or ~~~), fence lines
 *  included. A `<QuestionForm>` literal inside a fence is documentation, not an
 *  element the parser turns into a block, so span-scanning skips it — otherwise
 *  a quoted example desyncs the span order from the parsed block order. */
function fencedRanges(source: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const fence = /^\s{0,3}(`{3,}|~{3,})/;
  let open: { start: number; char: string; length: number } | null = null;
  let offset = 0;
  for (const line of source.split('\n')) {
    const lineLength = line.length + 1; // + the '\n' that split() consumed
    const match = fence.exec(line);
    if (open === null) {
      if (match) open = { start: offset, char: match[1][0], length: match[1].length };
    } else if (match && match[1][0] === open.char && match[1].length >= open.length) {
      ranges.push({ start: open.start, end: offset + lineLength });
      open = null;
    }
    offset += lineLength;
  }
  if (open !== null) ranges.push({ start: open.start, end: source.length });
  return ranges;
}

/** All self-closing `<QuestionForm …/>` spans in the document, in order,
 *  skipping any inside a fenced code block. */
function questionFormSpans(source: string): { start: number; end: number }[] {
  const fenced = fencedRanges(source);
  const inFence = (index: number): boolean =>
    fenced.some((range) => index >= range.start && index < range.end);
  const spans: { start: number; end: number }[] = [];
  const tag = '<QuestionForm';
  let from = 0;
  for (;;) {
    const start = source.indexOf(tag, from);
    if (start === -1) break;
    if (inFence(start)) {
      from = start + tag.length;
      continue;
    }
    const gt = scanSelfCloseEnd(source, start + tag.length);
    if (gt === -1) break;
    spans.push({ start, end: gt + 1 });
    from = gt + 1;
  }
  return spans;
}

/** Every question-form block in document order, each with the ordinal the
 *  source scanner uses. Recurses into `columns`/`tabs` containers so the
 *  ordinals match the `<QuestionForm …/>` span order `questionFormSpans`
 *  scans, even for forms that carry no explicit `id=` in the source. */
export function collectQuestionForms(
  blocks: readonly PlanBlock[] | undefined,
): { block: PlanBlock; ordinal: number }[] {
  const found: { block: PlanBlock; ordinal: number }[] = [];
  const walk = (list: readonly PlanBlock[]): void => {
    for (const block of list) {
      if (block.type === 'question-form') found.push({ block, ordinal: found.length });
      const data = block.data as { columns?: unknown; tabs?: unknown };
      for (const group of [data.columns, data.tabs]) {
        if (!Array.isArray(group)) continue;
        for (const holder of group as { blocks?: unknown }[]) {
          if (Array.isArray(holder?.blocks)) walk(holder.blocks as PlanBlock[]);
        }
      }
    }
  };
  walk(blocks ?? []);
  return found;
}

/** A block with a key that it keeps when the document changes around it. Its id may not:
 *  without one in the file, it is its position. */
export type KeyedBlock = PlanBlock & { key: number };

/**
 * Give each block the key of the one it was in the last state of the document. The equal
 * blocks at the start and at the end are the same; between them, those of the same type at
 * the same place are taken for changed ones.
 */
export function keyBlocks(
  previous: readonly KeyedBlock[],
  blocks: readonly PlanBlock[],
): KeyedBlock[] {
  const textOf = ({ type, data }: PlanBlock): string => JSON.stringify([type, data]);
  const oldTexts = previous.map(textOf);
  const newTexts = blocks.map(textOf);
  const most = Math.min(oldTexts.length, newTexts.length);
  let start = 0;
  while (start < most && oldTexts[start] === newTexts[start]) start += 1;
  let end = 0;
  while (end < most - start && oldTexts.at(-1 - end) === newTexts.at(-1 - end)) end += 1;

  const startOfEnd = blocks.length - end;
  const changed = previous.slice(start, previous.length - end);
  const keys = new Map<number, number>();
  if (changed.length === 1) {
    // A block written in the middle of a text cuts it in parts: the longest one keeps the key.
    const parts = [...blocks.keys()]
      .slice(start, startOfEnd)
      .filter((index) => blocks[index].type === changed[0].type)
      .sort((one, other) => newTexts[other].length - newTexts[one].length);
    if (parts.length > 0) keys.set(parts[0], changed[0].key);
  } else {
    changed.forEach(({ type, key }, offset) => {
      const index = start + offset;
      if (index < startOfEnd && blocks[index].type === type) keys.set(index, key);
    });
  }
  let lastKey = Math.max(-1, ...previous.map(({ key }) => key));
  return blocks.map((block, index) => {
    let key = keys.get(index);
    if (index < start) key = previous[index].key;
    if (index >= startOfEnd) key = previous[previous.length - blocks.length + index].key;
    return { ...block, key: key ?? (lastKey += 1) };
  });
}

/** Doc-order index of the question-form block `id` among **all** question-form
 *  blocks, or -1 when absent. See `collectQuestionForms`. */
export function questionFormOrdinal(blocks: readonly PlanBlock[] | undefined, id: string): number {
  return collectQuestionForms(blocks).find((form) => form.block.id === id)?.ordinal ?? -1;
}

/** Char span of the `<QuestionForm …/>` element to write, or null when it can't
 *  be located. Prefers the element that declares `id` (an authored id, or one a
 *  prior save wrote in); otherwise takes the `ordinal`-th form in document order
 *  (`questionFormOrdinal`); otherwise the lone form. Null when still ambiguous,
 *  so the caller surfaces a failure instead of writing the wrong element. */
export function findQuestionFormSpan(
  source: string,
  id: string,
  ordinal?: number,
): { start: number; end: number } | null {
  const spans = questionFormSpans(source);
  const byId = spans.find((span) => elementDeclaresId(source.slice(span.start, span.end), id));
  if (byId) return byId;
  if (ordinal !== undefined && ordinal >= 0 && ordinal < spans.length) return spans[ordinal];
  return spans.length === 1 ? spans[0] : null;
}

/** Write `answers` into the target `<QuestionForm>` element's `questions` and
 *  return the new document source, or null when the element can't be located
 *  (so the caller surfaces a failure instead of a silent no-op). Each answer
 *  keys by question id: an option id (single), option ids (multi), or free text
 *  (freeform); an empty value clears that question's `answer`. `ordinal` (the
 *  block's position among the document's question-forms) disambiguates when
 *  several forms share no explicit source `id=`. Pure — no IO. */
export function applyAnswers(
  source: string,
  blockId: string,
  questions: readonly Question[],
  submitLabel: string | undefined,
  answers: Record<string, string | string[]>,
  ordinal?: number,
): string | null {
  const span = findQuestionFormSpan(source, blockId, ordinal);
  if (!span) return null;
  const nextQuestions = questions.map((question) => {
    const value = answers[question.id];
    const filled =
      typeof value === 'string' ? value.trim() !== '' : Array.isArray(value) && value.length > 0;
    const next: Question = { ...question };
    if (filled) next.answer = value;
    else delete next.answer;
    return next;
  });
  const parts = [
    `id={${JSON.stringify(blockId)}}`,
    `questions={${serializeLiteral(nextQuestions)}}`,
  ];
  if (submitLabel !== undefined) parts.push(`submitLabel={${JSON.stringify(submitLabel)}}`);
  const replacement = `<QuestionForm ${parts.join(' ')} />`;
  return source.slice(0, span.start) + replacement + source.slice(span.end);
}

/** The answers a freshly-parsed form starts from — the `answer` already written
 *  into each question. Both the form block (as its initial value) and the
 *  viewer's dirty check (as the baseline) derive from this one function. */
export function seedAnswers(questions: readonly Question[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const question of questions) {
    if (question.answer === undefined) continue;
    // A copy: an update of the document changes its lists in place.
    out[question.id] = Array.isArray(question.answer) ? [...question.answer] : question.answer;
  }
  return out;
}

/** Whether two answer maps hold the same answers. An absent key and an empty
 *  value are the same thing — both clear the question — so clearing a never-set
 *  answer doesn't read as an unsaved edit. */
export function answersEqual(
  a: Record<string, string | string[]>,
  b: Record<string, string | string[]>,
): boolean {
  const filled = (value: string | string[] | undefined): string[] => {
    if (value === undefined) return [];
    if (Array.isArray(value)) return [...value];
    return value.trim() === '' ? [] : [value];
  };
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const left = filled(a[key]);
    const right = filled(b[key]);
    if (left.length !== right.length || left.some((item, i) => item !== right[i])) return false;
  }
  return true;
}

/** One form's pending answers, as `applyAllAnswers` consumes them. */
export interface PendingFormAnswers {
  blockId: string;
  questions: readonly Question[];
  submitLabel?: string;
  answers: Record<string, string | string[]>;
  ordinal?: number;
}

/**
 * Write every pending form's answers into one new document source, so a single
 * note write persists the whole document's answers instead of one form's.
 * Each step re-scans the source it is handed, and rewriting a form never adds
 * or removes a `<QuestionForm>` element, so the ordinals stay valid across the
 * chain. All-or-nothing: a form that can't be located aborts with its id rather
 * than writing a partial document. Pure — no IO.
 */
export function applyAllAnswers(
  source: string,
  pending: readonly PendingFormAnswers[],
): { ok: true; source: string } | { ok: false; blockId: string } {
  let next = source;
  for (const form of pending) {
    const applied = applyAnswers(
      next,
      form.blockId,
      form.questions,
      form.submitLabel,
      form.answers,
      form.ordinal,
    );
    if (applied === null) return { ok: false, blockId: form.blockId };
    next = applied;
  }
  return { ok: true, source: next };
}
