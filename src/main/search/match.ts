/**
 * Per-file matcher. For each candidate file:
 *   1. Read + lowercase the content, kept as UTF-8 bytes.
 *   2. Drop the file if any term is in neither its bytes nor its path — AND
 *      semantics across the query. For the others, decode the text, build its
 *      region map (h1/meta/heading/body), and record every occurrence in the
 *      content + relPath with its region tag.
 *   3. Hand the occurrences to `scorer.scoreOccurrences` for ranking — see
 *      `./scorer.ts` for the region-weight table and bonus rationale (h1
 *      dominates, path floors at 5 so slug-only hits still surface, phrase
 *      and adjacency bonuses promote tighter matches).
 *   4. For the hits returned only, read the file again and build its snippets
 *      via `./snippets.ts` for the renderer's hit preview.
 *
 * Scoring rationale stays in `scorer.ts` so a future tweak of the weights
 * only needs to touch one file — this module just plumbs occurrences in.
 */
import { promises as fs } from 'node:fs';
import type { SearchHighlight, SearchHit, SearchSnippet, SearchTerm } from '../../shared/types';
import { isHtmlNote } from '../../shared/file-category';
import { ownCopy } from '../own-copy';
import { toLowerCaseSameLength } from './lowercase';
import { buildRegions } from './regions';
import { scoreOccurrences, type ScorerOccurrence } from './scorer';
import { buildSnippets } from './snippets';

/** Static identity of a searchable file — everything the matcher needs that
 *  isn't the parsed query. Shared by the disk path (`matchFile`) and the
 *  in-memory index (`prepareFile` → `matchPrepared`). */
export interface FileRef {
  path: string;
  relPath: string;
  source: 'project' | 'knowledge' | 'resources' | 'skills';
  projectPath?: string;
}

export interface MatchInput extends FileRef {
  terms: readonly SearchTerm[];
}

export interface MatchOutput {
  /** Without its snippets, which only the hits returned get (`readSnippets`). */
  hit: Omit<SearchHit, 'snippets'>;
  /** mtime in millis — used as a tie-breaker in the orchestrator's sort. */
  mtimeMs: number;
}

/** A file read + precomputed for matching. The in-memory index
 *  (`search/index-cache.ts`) holds one for each file of the tree, so it keeps the
 *  text once and in its smallest form; nothing here may hold the original text. */
export interface PreparedFile extends FileRef {
  mtimeMs: number;
  /** The lowercased text, without the markup of an HTML note, in UTF-8. Good to
   *  tell whether a term is there; offsets are those of the decoded string. */
  lowerText: Buffer;
  lowerPath: string;
  title: string;
}

/**
 * Read a file and precompute everything the matcher needs that doesn't depend
 * on the query. Returns `null` on read failure. This is what the in-memory
 * index caches, so an indexed query skips straight to `matchPrepared`.
 */
export async function prepareFile(ref: FileRef): Promise<PreparedFile | null> {
  let text: string;
  let mtimeMs: number;
  try {
    const stat = await fs.stat(ref.path);
    mtimeMs = stat.mtimeMs;
    text = await readText(ref.path);
  } catch {
    return null;
  }

  return {
    ...ref,
    mtimeMs,
    // The same lowering as the snippets, which are built from the original text.
    lowerText: bytesOf(toLowerCaseSameLength(text)),
    // Length-preserving: the highlights of the path index into `relPath`.
    lowerPath: toLowerCaseSameLength(ref.relPath),
    title: ownCopy(extractFirstHeadingOrLine(text) ?? ref.relPath),
  };
}

/** The text of a file that search reads: what a reader sees of an HTML note. */
async function readText(path: string): Promise<string> {
  const source = await fs.readFile(path, 'utf8');
  if (!isHtmlNote(path)) return source;
  const { htmlNoteText } = await import('./html-note-text');
  return htmlNoteText(source);
}

/** Not `Buffer.from`, whose small results share a pool that each of them keeps alive. */
function bytesOf(text: string): Buffer {
  const bytes = Buffer.allocUnsafeSlow(Buffer.byteLength(text));
  bytes.write(text);
  return bytes;
}

/**
 * Match a prepared file against the parsed query — pure, no I/O. Returns `null`
 * when the file fails the AND filter (some term has no occurrence in either
 * content or path).
 *
 * AND semantics: every term must match somewhere — the body, the path, or
 * any combination. Path-matches alone are enough to surface a file (slug-
 * only hits, e.g. `2026-04-29` matching by date prefix).
 */
export function matchPrepared(
  file: PreparedFile,
  terms: readonly SearchTerm[],
): MatchOutput | null {
  const { lowerPath } = file;
  if (!everyTermMatches(file.lowerText, lowerPath, terms)) return null;
  const lowerContent = file.lowerText.toString('utf8');
  const regions = buildRegions(lowerContent, file.source);
  const occurrences: ScorerOccurrence[] = [];
  const pathMatches: SearchHighlight[] = [];

  for (const term of terms) {
    let cursor = 0;
    while (cursor < lowerContent.length) {
      const idx = lowerContent.indexOf(term.value, cursor);
      if (idx === -1) break;
      occurrences.push({
        tokenIndex: term.index,
        offset: idx,
        region: regions.regionAt(idx),
      });
      cursor = idx + term.value.length;
    }

    cursor = 0;
    while (cursor < lowerPath.length) {
      const idx = lowerPath.indexOf(term.value, cursor);
      if (idx === -1) break;
      pathMatches.push({
        tokenIndex: term.index,
        start: idx,
        length: term.value.length,
      });
      occurrences.push({
        tokenIndex: term.index,
        offset: idx,
        region: 'path',
      });
      cursor = idx + term.value.length;
    }
  }

  return {
    hit: {
      path: file.path,
      relPath: file.relPath,
      title: file.title,
      source: file.source,
      score: scoreOccurrences(occurrences, terms),
      matchCount: occurrences.length,
      pathMatches: pathMatches.length > 0 ? pathMatches : undefined,
      projectPath: file.projectPath,
    },
    mtimeMs: file.mtimeMs,
  };
}

/**
 * The snippets of a hit, from its file as it is now. All their offsets come from
 * the text just read, so a file that changed since it was indexed is still quoted
 * at the right place. No snippet when it no longer holds a term, or is gone.
 */
export async function readSnippets(
  { path, source }: Pick<SearchHit, 'path' | 'source'>,
  terms: readonly SearchTerm[],
): Promise<SearchSnippet[]> {
  const text = await readText(path).catch(() => null);
  return text === null ? [] : buildSnippets(text, terms, buildRegions(text, source));
}

/**
 * Whether every term occurs in a lowercased text, or else in a lowercased name:
 * the path for the search, the item's slug alone for the Projects-pane README
 * filter, so that `readme`, `md`, `projects` or a month directory never match
 * every card there. Pure; shared by the index path and the disk fallback.
 */
export function everyTermMatches(
  lowerText: string | Buffer,
  lowerName: string,
  terms: readonly SearchTerm[],
): boolean {
  return terms.every(({ value }) => lowerName.includes(value) || lowerText.includes(value));
}

/**
 * Match a single file against the parsed query, reading it from disk. Returns
 * `null` on read failure or when the file fails the AND filter. Equivalent to
 * `prepareFile` + `matchPrepared`; used for the on-disk path (the
 * pre-index fallback).
 */
export async function matchFile(input: MatchInput): Promise<MatchOutput | null> {
  const prepared = await prepareFile(input);
  if (!prepared) return null;
  return matchPrepared(prepared, input.terms);
}

/** Best-effort title: returns the first Markdown heading after an optional
 *  YAML front-matter block, with leading hashes stripped. Falls back to the
 *  first non-empty body line if no heading is found. This is intentional so
 *  every hit has a displayable label, but the name is deliberately `…OrLine` to
 *  warn callers that it is not strictly an H1 extractor. */
export function extractFirstHeadingOrLine(raw: string): string | null {
  const limit = Math.min(raw.length, 4096);
  const lines = raw.slice(0, limit).split(/\r?\n/);
  let i = 0;

  // Skip YAML front matter fenced by leading `---`.
  if (lines[i]?.trim() === '---') {
    i++;
    while (i < lines.length) {
      if (lines[i].trim() === '---') {
        i++;
        break;
      }
      i++;
    }
  }

  let firstBodyLine: string | null = null;
  for (; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (firstBodyLine === null) firstBodyLine = trimmed;
    const heading = trimmed.replace(/^#+\s*/, '').trim();
    if (heading !== trimmed && heading) return heading;
  }
  return firstBodyLine;
}
