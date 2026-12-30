// Link provider for paths and project names printed as plain terminal text (issue
// #617). xterm orders link providers by registration, so the mount registers
// this one last — after the OSC 8 provider (built into the Terminal) and the
// WebLinksAddon — and any range it reports never shadows them: a provider
// link is only used where every higher-priority provider came back empty.
// Main says what the text points at (`termFindLinks`); this side maps its
// answer to cells. provideLinks only runs on hover, never per keystroke frame.
import type { IBufferLine, IBufferRange, ILink, ILinkProvider, Terminal } from '@xterm/xterm';
import type { TerminalLink } from '@shared/types';

export interface TerminalPathLinkHooks {
  /** Gate hover bookkeeping: renew the hovered path link. `onScreen` says whether
   *  its word is still there, and must be asked before the link opens. */
  hover(text: string, range: IBufferRange, document: boolean, onScreen: () => boolean): void;
  /** Gate leave bookkeeping. */
  leave(): void;
  /** A click on a link that is not a document. */
  open(event: MouseEvent, text: string): void;
}

/** A path has a slash and a project name a date: other text is not worth asking about. */
const MAY_HOLD_LINK = /\/|\d{4}-\d{2}-\d{2}-/;
const MAX_WINDOW_CHARS = 2048;
/** How long a repainted line keeps its links before main is asked again. */
const REFRESH_MS = 2000;
/** Searches for one request, so that a row that never stops changing ends. */
const MAX_SEARCHES = 3;

interface ScanChar {
  /** 1-based absolute buffer row. */
  y: number;
  /** 1-based column of the character's first cell. */
  x: number;
  width: number;
}

interface ScanWindow {
  text: string;
  chars: ScanChar[];
}

/** Mirror xterm's internal getTrimmedLength with the public cell API: the
 *  index just past the last cell that carries characters. */
function trimmedLength(line: IBufferLine): number {
  for (let x = line.length - 1; x >= 0; x--) {
    const cell = line.getCell(x);
    if (!cell) continue;
    if (cell.getChars() !== '') return x + Math.max(cell.getWidth(), 1);
  }
  return 0;
}

/** One buffer row as text, blank cells at its end dropped. */
function readRow(buffer: Terminal['buffer']['active'], rowIndex: number): ScanWindow | null {
  const line = buffer.getLine(rowIndex);
  if (!line) return null;
  let text = '';
  const chars: ScanChar[] = [];
  const length = trimmedLength(line);
  for (let x = 0; x < length; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    if (width <= 0) continue;
    // One entry per string offset: an emoji takes two.
    for (const unit of (cell.getChars() || ' ').split('')) {
      text += unit;
      chars.push({ y: rowIndex + 1, x: x + 1, width });
    }
  }
  return { text, chars };
}

/**
 * Join the rows around `rowIndex` (0-based absolute) that its words wrap over into
 * one string with a per-character map back to buffer positions. Each side ends at
 * the first row that holds a space, so the words of the row are whole; the char cap
 * bounds space-free runs. Half of it is kept for the rows below, or a long run above
 * would cut a path at the end of its row. Blank cells at the end of a row are
 * dropped, matching the WebLinksAddon's trimRight behaviour, so an early-wrapped wide
 * char at a line boundary doesn't inject a phantom space into a token.
 */
function buildWindow(buffer: Terminal['buffer']['active'], rowIndex: number): ScanWindow | null {
  const base = readRow(buffer, rowIndex);
  if (!base) return null;
  const rows = [base];
  let total = base.text.length;
  for (let row = rowIndex; total < MAX_WINDOW_CHARS / 2 && buffer.getLine(row)?.isWrapped; row--) {
    const above = readRow(buffer, row - 1);
    if (!above?.text) break;
    rows.unshift(above);
    total += above.text.length;
    if (/\s/.test(above.text)) break;
  }
  for (let row = rowIndex + 1; total < MAX_WINDOW_CHARS && base.text; row++) {
    const below = buffer.getLine(row)?.isWrapped ? readRow(buffer, row) : null;
    if (!below?.text) break;
    rows.push(below);
    total += below.text.length;
    if (/\s/.test(below.text)) break;
  }
  return {
    text: rows.map((row) => row.text).join(''),
    chars: rows.flatMap((row) => row.chars),
  };
}

/** The words of a window that may hold a link, each with its offset. */
function wordsOf(scan: ScanWindow | null): { word: string; index: number }[] {
  return [...(scan?.text ?? '').matchAll(/\S+/g)]
    .map((match) => ({ word: match[0], index: match.index }))
    .filter(({ word }) => MAY_HOLD_LINK.test(word));
}

function linkRange(scan: ScanWindow, link: TerminalLink): IBufferRange {
  const start = scan.chars[link.start];
  const end = scan.chars[link.end - 1];
  // end.x is the 0-based exclusive column, which xterm reads as the 1-based
  // inclusive last cell — the wide-char-aware tail of the token.
  return {
    start: { x: start.x, y: start.y },
    end: { x: end.x - 1 + end.width, y: end.y },
  };
}

/** The cells of a word, as one comparable value. */
function wordCells({ chars }: ScanWindow, word: string, index: number): string {
  const first = chars[index];
  const last = chars[index + word.length - 1];
  return [first.y, first.x, last.y, last.x].join();
}

function makeLink(
  scan: ScanWindow,
  { word, index }: { word: string; index: number },
  found: TerminalLink,
  hooks: TerminalPathLinkHooks,
  rescan: () => ScanWindow | null,
): ILink {
  const link = { ...found, start: index + found.start, end: index + found.end };
  const range = linkRange(scan, link);
  const cells = wordCells(scan, word, index);
  // xterm may keep a link after its row was repainted. The whole word is compared:
  // `src/main` is still on screen once it has become `src/main/app.ts`.
  const onScreen = (): boolean => {
    const now = rescan();
    return wordsOf(now).some(
      (other) => other.word === word && wordCells(now!, other.word, other.index) === cells,
    );
  };
  const document = link.kind === 'document';
  return {
    range,
    text: scan.text.slice(link.start, link.end),
    // Local document activation belongs exclusively to the capture gate in
    // terminal-document-links, mirroring the OSC 8 handler; any other target
    // keeps a plain Linkifier callback like the bare-URL route.
    activate: (event, text) => {
      if (!document && onScreen()) hooks.open(event, text);
    },
    hover: (_event, text) => hooks.hover(text, range, document, onScreen),
    leave: () => hooks.leave(),
  };
}

/** What main said about one word, with offsets from the start of the word. */
interface KnownWord {
  links: TerminalLink[];
  at: number;
}

/**
 * Build the provider for one terminal.
 *
 * xterm forgets a link each time its line is repainted, asks again at once, and
 * shows nothing, web addresses included, until every provider has replied. So each
 * request is answered on the spot with what is known of the words on the line, and
 * a second time once main has said more: xterm takes the later answer for the row
 * it last asked about, which is why only the latest request may give one.
 *
 * @param term Terminal whose buffer is read.
 * @param hooks Where hovers and clicks go.
 * @param find Asks main for the links in a text.
 * @param context Names what the answers depend on beside the text.
 */
export function createTerminalPathLinkProvider(
  term: Terminal,
  hooks: TerminalPathLinkHooks,
  find: (text: string) => Promise<TerminalLink[]>,
  context: () => string,
): ILinkProvider {
  let latest = 0;
  let previous: Promise<void> = Promise.resolve();
  // The words of the row under the pointer, and of the one before it: a click must find its
  // link at once after `lookAgain` (terminal-document-links) has visited the next row.
  let known = new Map<string, KnownWord>();
  let knownFor = '';
  let before = { known, place: '' };

  return {
    provideLinks(y, callback) {
      const request = ++latest;
      // The row on screen: output may scroll the buffer under a pointer at rest.
      const place = `${y - term.buffer.active.viewportY} ${context()}`;
      if (place !== knownFor) {
        const last = { known, place: knownFor };
        known = before.place === place ? before.known : new Map();
        knownFor = place;
        before = last;
      }
      const answers = known;

      // Read anew for each answer: the row may be repainted while main searches,
      // and a link must name the text it underlines.
      const rescan = () => buildWindow(term.buffer.active, y - 1);
      const readRow = () => {
        const scan = rescan();
        const words = wordsOf(scan);
        const upToDate = words.every(
          ({ word }) => Date.now() - (answers.get(word)?.at ?? 0) < REFRESH_MS,
        );
        return { scan, words, upToDate };
      };
      const reply = () => {
        const row = readRow();
        const links = row.words.flatMap((place) =>
          (answers.get(place.word)?.links ?? []).map((link) =>
            makeLink(row.scan!, place, link, hooks, rescan),
          ),
        );
        callback(links.length > 0 ? links : undefined);
        return row;
      };

      if (reply().upToDate) return;
      // One search at a time, and only for the last row asked for: a pointer
      // crossing the screen must not queue a search per row.
      previous = previous.then(async () => {
        if (request !== latest) return;
        let row = readRow();
        if (row.upToDate) {
          reply();
          return;
        }
        // xterm does not ask again about a repainted row it holds no link on.
        for (let search = 0; search < MAX_SEARCHES && !row.upToDate; search++) {
          const found = await find(row.scan!.text).catch(() => null);
          if (!found) return;
          answers.clear();
          for (const { word, index } of row.words) {
            const links = found
              .filter((link) => link.start >= index && link.end <= index + word.length)
              .map((link) => ({ ...link, start: link.start - index, end: link.end - index }));
            answers.set(word, { links, at: Date.now() });
          }
          if (request !== latest) return;
          row = reply();
        }
      });
    },
  };
}
