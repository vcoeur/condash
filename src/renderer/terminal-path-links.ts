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
  /** Gate hover bookkeeping: renew the hovered path link. */
  hover(text: string, range: IBufferRange, document: boolean): void;
  /** Gate leave bookkeeping. */
  leave(): void;
  /** Open what a link that is not a document points at. */
  open(text: string): void;
}

/** A path has a slash and a project name a date: other text is not worth asking about. */
const MAY_HOLD_LINK = /\/|\d{4}-\d{2}-\d{2}-/;
const MAX_WINDOW_CHARS = 2048;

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

interface WindowLine {
  index: number;
  line: IBufferLine;
  length: number;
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

/**
 * Join the wrapped-line window around `rowIndex` (0-based absolute) into one
 * string with a per-character map back to buffer positions. The window climbs
 * while the line above is a soft wrap (trimmed content never ends in a real
 * space, so any non-empty wrapped line may continue a run) and extends down
 * while the run may continue below; the char cap bounds pathological
 * space-free runs. Trailing blank cells are dropped, matching the
 * WebLinksAddon's trimRight behaviour, so an early-wrapped wide char at a
 * line boundary doesn't inject a phantom space into a token.
 */
function buildWindow(buffer: Terminal['buffer']['active'], rowIndex: number): ScanWindow | null {
  const base = buffer.getLine(rowIndex);
  if (!base) return null;
  const lines: WindowLine[] = [];
  let total = 0;
  // Expand upward while the current top line is itself a soft wrap: it
  // continues the line above, which may hold the run's start.
  let top = rowIndex;
  while (total < MAX_WINDOW_CHARS) {
    const current = buffer.getLine(top);
    if (!current || !current.isWrapped) break;
    const previous = buffer.getLine(top - 1);
    if (!previous) break;
    const length = trimmedLength(previous);
    if (length === 0) break;
    lines.unshift({ index: top - 1, line: previous, length });
    total += length;
    top -= 1;
  }
  const baseLength = trimmedLength(base);
  lines.push({ index: rowIndex, line: base, length: baseLength });
  total += baseLength;
  let bottom = rowIndex;
  while (total < MAX_WINDOW_CHARS) {
    if (lines[lines.length - 1].length === 0) break;
    const next = buffer.getLine(bottom + 1);
    if (!next || !next.isWrapped) break;
    const length = trimmedLength(next);
    if (length === 0) break;
    lines.push({ index: bottom + 1, line: next, length });
    total += length;
    bottom += 1;
  }

  let text = '';
  const chars: ScanChar[] = [];
  for (const { index, line, length } of lines) {
    for (let x = 0; x < length; x++) {
      const cell = line.getCell(x);
      if (!cell) break;
      const width = cell.getWidth();
      if (width <= 0) continue;
      const cellChars = cell.getChars();
      if (cellChars) {
        // One entry per string offset: an emoji takes two.
        for (let unit = 0; unit < cellChars.length; unit++) {
          text += cellChars[unit];
          chars.push({ y: index + 1, x: x + 1, width });
        }
      } else {
        text += ' ';
        chars.push({ y: index + 1, x: x + 1, width });
      }
    }
  }
  return { text, chars };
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

function makeLink(scan: ScanWindow, found: TerminalLink, hooks: TerminalPathLinkHooks): ILink {
  const range = linkRange(scan, found);
  const document = found.kind === 'document';
  return {
    range,
    text: scan.text.slice(found.start, found.end),
    // Local document activation belongs exclusively to the capture gate in
    // terminal-document-links, mirroring the OSC 8 handler; any other target
    // keeps a plain Linkifier callback like the bare-URL route.
    activate: (_event, text) => {
      if (!document) hooks.open(text);
    },
    hover: (_event, text) => hooks.hover(text, range, document),
    leave: () => hooks.leave(),
  };
}

/**
 * Build the provider for one terminal.
 *
 * @param term Terminal whose buffer is read.
 * @param hooks Where hovers and clicks go.
 * @param find Asks main for the links in a text.
 */
export function createTerminalPathLinkProvider(
  term: Terminal,
  hooks: TerminalPathLinkHooks,
  find: (text: string) => Promise<TerminalLink[]>,
): ILinkProvider {
  let latest = 0;
  let previous: Promise<void> = Promise.resolve();

  const linksAt = async (y: number): Promise<ILink[] | undefined> => {
    const scan = buildWindow(term.buffer.active, y - 1);
    if (!scan || !MAY_HOLD_LINK.test(scan.text)) return undefined;
    const found = await find(scan.text);
    return found.length > 0 ? found.map((link) => makeLink(scan, link, hooks)) : undefined;
  };

  return {
    provideLinks(y, callback) {
      // One search at a time, and only for the last row asked for: a pointer
      // crossing the screen must not queue a search per row, and xterm would file
      // a late answer under the row it is on by then.
      const request = ++latest;
      previous = previous.then(async () => {
        if (request !== latest) return;
        const links = await linksAt(y).catch(() => undefined);
        if (request === latest) callback(links);
      });
    },
  };
}
