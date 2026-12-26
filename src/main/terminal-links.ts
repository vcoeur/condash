/**
 * What a terminal's plain text points at: existing files and folders, and
 * projects. A word is only a link when its target is there, so prose may be
 * tried freely as long as it stays cheap.
 */
import { stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isItemFolderName } from '../shared/header';
import { toPosix } from '../shared/path';
import { terminalDocumentPath } from '../shared/terminal-document-uri';
import type { TerminalLink } from '../shared/types';

/** Where the relative paths and project names of one terminal are looked up. */
export interface LinkPlaces {
  /** The terminal's current folder, or null when it has none any more. */
  cwd: string | null;
  /** Null when the terminal does not belong to the open conception. */
  conception: string | null;
  /** Names of the projects linked to the tab, the first to look in first. */
  linkedSlugs: readonly string[];
}

type Found = 'file' | 'folder' | null;
type Check = (path: string) => Promise<Found>;

const OPENING = '([{<"\'`“‘«';
const CLOSING = ')]}>"\'`”’»';
const TRAILING = '.,:;';

const CHECK_TTL_MS = 30_000;
const MAX_CACHED_CHECKS = 2000;
const MAX_CHECKS_PER_SEARCH = 500;

// Keyed by absolute path, so an answer cannot outlive a change of the terminal's
// folder or of its linked projects: those look at other paths.
const checks = new Map<string, { found: Promise<Found>; at: number }>();

function checkPath(path: string): Promise<Found> {
  const known = checks.get(path);
  if (known && Date.now() - known.at < CHECK_TTL_MS) return known.found;
  if (checks.size >= MAX_CACHED_CHECKS) checks.clear();
  const found = stat(path).then(
    (entry): Found => (entry.isFile() ? 'file' : entry.isDirectory() ? 'folder' : null),
    () => null,
  );
  checks.set(path, { found, at: Date.now() });
  return found;
}

/** Offsets where a link may start in a word: its start, and after an opening mark. */
function linkStarts(word: string): number[] {
  const starts = [0];
  for (let i = 0; i < word.length - 1; i++) {
    if (OPENING.includes(word[i])) starts.push(i + 1);
  }
  return starts;
}

/** Offsets where a link may end in a word, the longest first. */
function linkEnds(word: string): number[] {
  const ends = [word.length];
  let atEdge = true;
  for (let i = word.length - 1; i > 0; i--) {
    atEdge = CLOSING.includes(word[i]) || (atEdge && TRAILING.includes(word[i]));
    if (atEdge) ends.push(i);
  }
  return ends;
}

/**
 * The folders the path starting `text` may be in. Its first folder must exist
 * there, which settles most words with a slash in one check per place.
 */
async function foldersFor(
  text: string,
  searched: readonly string[],
  check: Check,
): Promise<string[]> {
  if (text.startsWith('//') || text.startsWith('~') || /^[a-z][a-z\d+.-]*:\/\//i.test(text))
    return [];
  const absolute = text.startsWith('/');
  const slash = text.indexOf('/', 1);
  const first = slash === -1 ? text : text.slice(0, slash);
  // `/tmp","/var` may still be cut down to `/tmp`: the whole word decides nothing.
  if (absolute && (slash === -1 || [...first].some((mark) => CLOSING.includes(mark)))) return ['/'];
  if (slash === -1) return [];
  const kept: string[] = [];
  for (const folder of absolute ? ['/'] : searched) {
    if ((await check(resolve(folder, first))) === 'folder') kept.push(folder);
  }
  return kept;
}

async function findPath(
  text: string,
  folders: readonly string[],
  check: Check,
): Promise<Pick<TerminalLink, 'kind' | 'target'> | null> {
  // A lone root, or one cut out of punctuation, is not a path worth a link.
  if (!text.includes('/') || (text.startsWith('/') && !/[^/.]/.test(text))) return null;
  for (const folder of folders) {
    const path = resolve(folder, text);
    const found = await check(path);
    if (found === null || (found === 'file' && text.endsWith('/'))) continue;
    // As a URL, a name with `%`, `#` or `?` reaches the document route intact.
    const url = pathToFileURL(path).href;
    return found === 'file' && terminalDocumentPath(url) !== null
      ? { kind: 'document', target: url }
      : { kind: 'path', target: path };
  }
  return null;
}

const projectReadme = (conception: string, slug: string): string =>
  join(conception, 'projects', slug.slice(0, 7), slug, 'README.md');

/**
 * Find the links in a piece of terminal text.
 *
 * @param text Text as printed; a link never crosses whitespace.
 * @param places Where this terminal's relative paths and project names lead.
 * @returns The links in reading order, never overlapping. The longest existing
 *   form of a path wins, so a name may itself hold or end with punctuation.
 */
export async function findTerminalLinks(text: string, places: LinkPlaces): Promise<TerminalLink[]> {
  const { cwd, conception } = places;
  const searched = [
    ...(cwd ? [cwd] : []),
    ...(conception
      ? [
          ...places.linkedSlugs
            .filter(isItemFolderName)
            .map((slug) => dirname(projectReadme(conception, slug))),
          conception,
        ]
      : []),
  ];
  let checksLeft = MAX_CHECKS_PER_SEARCH;
  const check: Check = async (path) => (checksLeft-- > 0 ? checkPath(path) : null);

  const findAt = async (word: string, start: number, ends: readonly number[]) => {
    const rest = word.slice(start);
    const folders = await foldersFor(rest, searched, check);
    const dated = conception !== null && /^\d{4}-\d{2}-\d{2}-/.test(rest);
    if (folders.length === 0 && !dated) return null;
    for (const end of ends) {
      if (end <= start) break;
      const candidate = word.slice(start, end);
      if (dated && isItemFolderName(candidate)) {
        const readme = projectReadme(conception, candidate);
        if ((await check(readme)) === 'file')
          return { end, kind: 'project' as const, target: toPosix(readme) };
      }
      const path = await findPath(candidate, folders, check);
      if (path) return { end, ...path };
    }
    return null;
  };

  const links: TerminalLink[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    const word = match[0];
    const ends = linkEnds(word);
    let covered = 0;
    for (const start of linkStarts(word)) {
      if (checksLeft <= 0) return links;
      if (start < covered) continue;
      const link = await findAt(word, start, ends);
      if (!link) continue;
      covered = link.end;
      links.push({ ...link, start: match.index + start, end: match.index + link.end });
    }
  }
  return links;
}
