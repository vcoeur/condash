/**
 * What a terminal's plain text points at: existing files and folders, and
 * projects. A word is only a link when its target is there, so prose may be
 * tried freely as long as it stays cheap.
 */
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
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

/** One name of a path is cut at no more marks than this: real names hold few. */
const MAX_MARKS_PER_NAME = 12;
/** Each start costs a pass over the whole word, on the main process. */
const MAX_STARTS_PER_WORD = 2000;
const MAX_CHECKS_PER_SEARCH = 2000;
// A path on a dead network mount never answers: the search goes on without it.
const MAX_CHECK_MS = 1000;
const MAX_SEARCH_MS = 3000;

type Found = 'file' | 'folder' | null;
type Check = (path: string) => Promise<Found>;
type FoundLink = Pick<TerminalLink, 'kind' | 'target' | 'end'>;

const OPENING = '([{<"\'`“‘«';
const CLOSING = ')]}>"\'`”’»';
const TRAILING = '.,:;';
/** Marks that both open and close, and what may come before one that opens. */
const QUOTES = '"\'`';
const BEFORE_QUOTE = `${OPENING},:;=|`;

const CHECK_TTL_MS = 30_000;
const MAX_CACHED_CHECKS = 2000;

// Keyed by absolute path, so an answer cannot outlive a change of the terminal's
// folder or of its linked projects: those look at other paths.
const answers = new Map<string, { found: Found; at: number }>();
// A check that never answers stays here, so that no other one is started for it.
const running = new Map<string, Promise<Found>>();

async function checkPath(path: string, fresh: boolean): Promise<Found> {
  const known = answers.get(path);
  if (!fresh && known && Date.now() - known.at < CHECK_TTL_MS) return known.found;
  const started = running.get(path);
  if (started) return started;
  const check = stat(path)
    .then(
      (entry): Found => (entry.isFile() ? 'file' : entry.isDirectory() ? 'folder' : null),
      () => null,
    )
    .then((found) => {
      running.delete(path);
      if (answers.size >= MAX_CACHED_CHECKS) answers.clear();
      answers.set(path, { found, at: Date.now() });
      return found;
    });
  running.set(path, check);
  return check;
}

function withinTime(check: Promise<Found>, milliseconds: number): Promise<Found> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(null), milliseconds);
    void check.then((found) => {
      clearTimeout(timer);
      done(found);
    });
  });
}

/** On Windows such a path names another machine, which a hover must not contact. */
const startsWithTwoSlashes = (path: string): boolean => /^[\\/]{2}/.test(path);

/** Tells without the disk that no project name or path starts here, as at most
 *  quotes of a line of JSON. */
function mayStartLink(word: string, start: number): boolean {
  if (/^\d{4}-\d{2}-\d{2}-/.test(word.slice(start, start + 11))) return true;
  let marks = 0;
  for (let i = start; i < word.length && marks <= MAX_MARKS_PER_NAME; i++) {
    if (word[i] === '/') return true;
    if (OPENING.includes(word[i])) marks++;
  }
  return false;
}

/** Offsets where a link may start in a word: its start, and after an opening mark. */
function linkStarts(word: string): number[] {
  const starts = mayStartLink(word, 0) ? [0] : [];
  for (let i = 0; i < word.length - 1 && starts.length < MAX_STARTS_PER_WORD; i++) {
    if (!OPENING.includes(word[i])) continue;
    // The second quote of `"$X"/tmp` closes; `</tmp>` is a tag.
    if (QUOTES.includes(word[i]) && i > 0 && !BEFORE_QUOTE.includes(word[i - 1])) continue;
    if (word[i] === '<' && /^\/[\w:.-]+>/.test(word.slice(i + 1))) continue;
    if (mayStartLink(word, i + 1)) starts.push(i + 1);
  }
  return starts;
}

/** Offsets where a link may end in a word, in order. */
function linkEnds(word: string): number[] {
  const ends = [word.length];
  let atEdge = true;
  for (let i = word.length - 1; i > 0; i--) {
    atEdge = CLOSING.includes(word[i]) || (atEdge && TRAILING.includes(word[i]));
    if (atEdge) ends.push(i);
  }
  return ends.reverse();
}

/**
 * The ends worth a check for a path in `folder`, the longest first. No end lies
 * past the first folder of the path that is not there, so a word made of many
 * paths costs each of them its own length only.
 */
async function pathEnds(
  text: string,
  ends: readonly number[],
  folder: string,
  check: Check,
): Promise<number[]> {
  const kept: number[] = [];
  let nameStart = 0;
  for (;;) {
    const slash = text.indexOf('/', Math.max(nameStart, 1));
    const nameEnd = slash === -1 ? text.length : slash;
    // A name with no slash at all is not a path.
    if (nameStart > 0 || text.startsWith('/')) {
      const inName = ends.filter((end) => end >= nameStart && end <= nameEnd);
      kept.push(...inName.slice(0, MAX_MARKS_PER_NAME));
    }
    if (slash === -1 || (await check(resolve(folder, text.slice(0, slash)))) !== 'folder') break;
    nameStart = slash + 1;
  }
  return kept.reverse();
}

/**
 * The longest existing path at the start of `printed`, the first place winning a tie.
 * `home` is the home folder when it answers, else empty.
 */
async function findPath(
  printed: string,
  ends: readonly number[],
  searched: readonly string[],
  home: readonly string[],
  check: Check,
  documentsOpen: boolean,
): Promise<FoundLink | null> {
  const isInHome = printed.startsWith('~/');
  if (startsWithTwoSlashes(printed) || /^[a-z][a-z\d+.-]*:\/\//i.test(printed)) return null;
  // `~name` is the home of another user.
  if (printed.startsWith('~') && !isInHome) return null;
  // As long as what is printed, so that the ends stay those of the link.
  const text = isInHome ? `.${printed.slice(1)}` : printed;
  let longest: FoundLink | null = null;
  for (const folder of isInHome ? home : text.startsWith('/') ? ['/'] : searched) {
    for (const end of await pathEnds(text, ends, folder, check)) {
      if (longest && end <= longest.end) break;
      const candidate = text.slice(0, end);
      // A lone root or home, or one cut out of punctuation, is not a path worth a link.
      if (/^~?\/[/.]*$/.test(printed.slice(0, end))) continue;
      const path = resolve(folder, candidate);
      const found = await check(path);
      if (found === null || (found === 'file' && candidate.endsWith('/'))) continue;
      // As a URL, a name with `%`, `#` or `?` reaches the document route intact.
      const url = pathToFileURL(path).href;
      if (found === 'folder' || terminalDocumentPath(url) === null)
        longest = { end, kind: 'path', target: path };
      else if (documentsOpen) longest = { end, kind: 'document', target: url };
      else continue;
      break;
    }
  }
  return longest;
}

const projectReadme = (conception: string, slug: string): string =>
  join(conception, 'projects', slug.slice(0, 7), slug, 'README.md');

/**
 * Find the links in a piece of terminal text.
 *
 * @param text Text as printed; a link never crosses whitespace.
 * @param places Where this terminal's relative paths and project names lead.
 * @param fresh Look at the disk again instead of trusting a recent answer.
 * @returns The links in reading order, never overlapping. The longest existing
 *   form of a path wins, so a name may itself hold or end with punctuation. A path
 *   that takes too long to check is left out.
 */
export async function findTerminalLinks(
  text: string,
  places: LinkPlaces,
  fresh = false,
): Promise<TerminalLink[]> {
  const { cwd, conception } = places;
  const bases = [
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
  // As in `terminalDocument`: only a live terminal of this conception opens one.
  const documentsOpen = cwd !== null && conception !== null;
  const deadline = Date.now() + MAX_SEARCH_MS;
  let checksLeft = MAX_CHECKS_PER_SEARCH;
  const check = async (path: string, again = fresh): Promise<Found> => {
    const timeLeft = deadline - Date.now();
    if (checksLeft <= 0 || timeLeft <= 0 || startsWithTwoSlashes(path)) return null;
    checksLeft--;
    return withinTime(checkPath(path, again), Math.min(MAX_CHECK_MS, timeLeft));
  };

  // Each check on a dead mount holds one of Node's few file threads for good, so a
  // base must answer now, not from the cache, before any word is tried under it.
  const thatAnswer = async (folders: readonly string[]): Promise<string[]> => {
    const found = await Promise.all(folders.map((folder) => check(folder, true)));
    return folders.filter((_, index) => found[index] === 'folder');
  };
  const [searched, home] = await Promise.all([
    thatAnswer(bases),
    thatAnswer(text.includes('~/') ? [homedir()] : []),
  ]);

  const findProject = async (candidate: string): Promise<FoundLink | null> => {
    if (conception === null || !searched.includes(conception)) return null;
    if (!isItemFolderName(candidate)) return null;
    const readme = projectReadme(conception, candidate);
    if ((await check(readme)) !== 'file') return null;
    return { end: candidate.length, kind: 'project', target: toPosix(readme) };
  };

  const links: TerminalLink[] = [];
  for (const match of text.matchAll(/\S+/g)) {
    const word = match[0];
    const wordEnds = linkEnds(word);
    let covered = 0;
    for (const start of linkStarts(word)) {
      if (checksLeft <= 0) return links;
      if (start < covered) continue;
      const rest = word.slice(start);
      const ends = wordEnds.filter((end) => end > start).map((end) => end - start);
      const link =
        (await findPath(rest, ends, searched, home, check, documentsOpen)) ??
        // A project name holds no mark, so only the first end can be its own.
        (await findProject(rest.slice(0, ends[0])));
      if (!link) continue;
      covered = start + link.end;
      links.push({ ...link, start: match.index + start, end: match.index + covered });
    }
  }
  return links;
}
