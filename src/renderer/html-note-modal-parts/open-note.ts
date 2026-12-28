import { checkNote, type NoteIssue } from '@shared/html-note/check';
import {
  applyAnswers,
  extractQuestions,
  hasReplacementCharacter,
  type NoteAnswer,
  type NoteQuestion,
} from '@shared/html-note/questions';
import { MAX_ELEMENTS, MAX_NESTING_DEPTH } from '@shared/html-note/policy';
import { parseNoteWithinLimits, type NoteLimit } from '@shared/html-note/source';
import { NOTE_CODE_LANGUAGE_PREFIX } from '@shared/html-note/vocabulary';
import { highlightSnippet } from '../markdown';
import { cleanNote } from './clean-note';
import noteCss from './note.css?inline';

const LIMIT_PASSED: Record<NoteLimit, string> = {
  depth: `more than ${MAX_NESTING_DEPTH} of its elements are nested in one another`,
  elements: `it makes more than ${MAX_ELEMENTS} elements`,
};

/** A note ready to show. Loaded on demand: parse5 and DOMPurify come with it. */
export interface OpenedNote {
  path: string;
  title: string | null;
  kind: string | null;
  issues: NoteIssue[];
  /** The shared stylesheet, then the note's own rules. */
  styles: HTMLStyleElement[];
  page: HTMLElement;
}

/** The answers a note holds, with the source they were read from. */
export interface SavedAnswers {
  source: string;
  questions: NoteQuestion[];
}

/**
 * Check, clean and prepare a note.
 *
 * @param withoutImageFiles see `cleanNote`
 * @throws when drawing it could block the app
 */
export async function openNote(
  path: string,
  source: string,
  withoutImageFiles = false,
): Promise<OpenedNote> {
  const parsed = parseNoteWithinLimits(source, MAX_NESTING_DEPTH);
  if (typeof parsed === 'string') throw new Error(LIMIT_PASSED[parsed]);
  const { title, kind, issues } = checkNote(source);
  const html = cleanNote(source, path, withoutImageFiles);
  const ownStyles = [...html.querySelectorAll('style')];
  for (const style of ownStyles) style.remove();
  const page = createPage(html);
  forgetMermaidState(page);
  boxTables(page);
  await colourCode(page);
  const sharedStyle = document.createElement('style');
  sharedStyle.textContent = noteCss;
  return { path, title, kind, issues, styles: [sharedStyle, ...ownStyles], page };
}

export function readAnswers(source: string): SavedAnswers {
  return { source, questions: extractQuestions(source) };
}

/**
 * Put answers into the source of a note.
 *
 * @throws when they cannot be saved without damaging the file
 */
export function writeAnswers(source: string, answers: Record<string, NoteAnswer>): string {
  if (hasReplacementCharacter(source)) {
    throw new Error('the file is not valid UTF-8, and saving it would lose characters');
  }
  const applied = applyAnswers(source, answers);
  if (!applied.ok) throw new Error(applied.errors.join('; '));
  return applied.source;
}

/**
 * A shadow root has no `<html>` or `<body>`: one element stands for both. It stays
 * out of the app's document, where images load, until the viewer shows it.
 */
function createPage(html: HTMLElement): HTMLElement {
  const page = html.ownerDocument.createElement('div');
  const body = html.querySelector('body');
  for (const element of [html, body]) {
    for (const { name, value } of element?.attributes ?? []) page.setAttribute(name, value);
  }
  page.className = ['html-note', html.className, body?.className].filter(Boolean).join(' ');
  page.append(...(body?.childNodes ?? []));
  return page;
}

/** The Mermaid helpers keep their state in `data-` attributes, which a note may
 *  hold too: it must not pass a block for drawn, or swap its source. */
function forgetMermaidState(page: HTMLElement): void {
  for (const block of page.querySelectorAll<HTMLElement>('pre.mermaid')) {
    delete block.dataset.processed;
    delete block.dataset.mermaidSource;
  }
}

/** A table does not shrink below its content: it scrolls in a box of its own. */
function boxTables(page: HTMLElement): void {
  for (const table of page.querySelectorAll('table')) {
    if (table.parentElement?.closest('table')) continue;
    const box = document.createElement('div');
    box.className = 'table-box';
    table.replaceWith(box);
    box.append(table);
  }
}

async function colourCode(page: HTMLElement): Promise<void> {
  const blocks = page.querySelectorAll(
    `pre[class*="${NOTE_CODE_LANGUAGE_PREFIX}"], pre > [class*="${NOTE_CODE_LANGUAGE_PREFIX}"]`,
  );
  for (const block of blocks) {
    // Markup inside means that the author already marked parts of the code.
    if (block.childElementCount > 0) continue;
    const className = [...block.classList].find((name) =>
      name.startsWith(NOTE_CODE_LANGUAGE_PREFIX),
    );
    const language = className?.slice(NOTE_CODE_LANGUAGE_PREFIX.length);
    block.innerHTML = await highlightSnippet(block.textContent ?? '', language);
  }
}
