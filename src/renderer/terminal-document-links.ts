import type { IBufferRange, ILinkHandler, ILinkProvider, Terminal } from '@xterm/xterm';
import { terminalDocumentPath } from '@shared/terminal-document-uri';
import type { TerminalLink } from '@shared/types';
import { linkedSlugsOf } from './link-store';
import { createTerminalPathLinkProvider } from './terminal-path-links';

export const TERMINAL_DOCUMENT_EVENT = 'condash-terminal-document';
export const TERMINAL_LINK_EVENT = 'condash-terminal-link';

/**
 * Find the links in a terminal's plain text, as things stand now.
 *
 * @param sessionId The terminal the text was printed in.
 * @param text The printed text.
 * @param fresh Whether the disk must be looked at again, as for a click.
 */
export function findTerminalLinks(
  sessionId: string,
  text: string,
  fresh: boolean,
): Promise<TerminalLink[]> {
  return window.condash.termFindLinks(sessionId, text, linkedSlugsOf(sessionId), fresh);
}

const ADDRESS_CHARACTER = '[^\\s"\'!*(){}|\\\\^<>`]';
const IN_PARENTHESES = `\\(${ADDRESS_CHARACTER}*\\)`;

/**
 * A web address in plain text: the pattern of the WebLinksAddon, which stops at any
 * parenthesis, with those that the address opens and closes itself.
 */
export const PLAIN_WEB_ADDRESS = new RegExp(
  `(https?|HTTPS?)://(?!\\()(?:${ADDRESS_CHARACTER}|${IN_PARENTHESES})*` +
    `(?:[^\\s"':,.!?{}|\\\\^~\\[\\]\`()<>]|${IN_PARENTHESES})`,
);

/**
 * The target of a labelled link without the end of the sentence around it: some programs
 * label every address they print, and take what follows it too. Only a bracket that the
 * target does not open tells such a cut, so any other target stays as sent.
 */
function withoutSentenceEnd(uri: string): string {
  const count = (mark: string): number => uri.split(mark).length;
  const unopened: Record<string, number> = {
    ')': count(')') - count('('),
    ']': count(']') - count('['),
    '}': count('}') - count('{'),
  };
  let end = uri.length;
  let isCut = false;
  for (; end > 0; end--) {
    const last = uri[end - 1];
    if (unopened[last] > 0) {
      unopened[last]--;
      isCut = true;
    } else if (!`.,;:!?'"`.includes(last)) break;
  }
  return isCut ? uri.slice(0, end) : uri;
}

interface HoveredLink {
  uri: string;
  range: IBufferRange;
  /** 'osc' arrives through the linkHandler (OSC 8), 'text' through the plain
   *  text provider; it picks the open route on release. */
  kind: 'osc' | 'text';
  /** Opens in a viewer of condash: the gate owns even its plain click. */
  document: boolean;
  /** Whether what was hovered is still printed there. */
  onScreen(): boolean;
}

function sameDocumentLink(current: HoveredLink, previous: HoveredLink): boolean {
  return (
    current.uri === previous.uri &&
    current.range.start.x === previous.range.start.x &&
    current.range.start.y === previous.range.start.y &&
    current.range.end.x === previous.range.end.x &&
    current.range.end.y === previous.range.end.y
  );
}

/** How long a click waits for the link that main is still looking for. */
const MAX_EARLY_CLICK_MS = 1000;

const externalLink = (uri: string): boolean => /^(https?|mailto):/i.test(uri);

/** Decide which clicks open a link, of every kind, and own document and modified
 * reporting-mode clicks before PTY reporting; replay drags.
 * `pathProvider` must be registered AFTER the WebLinksAddon so OSC 8 and bare
 * URLs keep their priority (xterm orders providers by registration).
 * `isHeldShort` tells whether a repaint holds the terminal one row short. */
export function terminalDocumentLinks(
  term: Terminal,
  host: HTMLElement,
  sessionId: string,
  isHeldShort: () => boolean = () => false,
): {
  handler: ILinkHandler;
  pathProvider: ILinkProvider;
  /** A click that xterm reports on an address in plain text. */
  openBareUrl(event: MouseEvent, uri: string): void;
  dispose(): void;
} {
  let hovered: HoveredLink | null = null;
  let pending: {
    link: HoveredLink;
    down: MouseEvent;
    target: EventTarget;
  } | null = null;
  let replaying = false;
  /** The last left press. `captured` ones never open through xterm, `opened` covers the
   *  whole double or triple click, and `held` ones began or ended on a terminal held short.
   *  One that began there opens nothing, so the program gets it. One captured just before
   *  and released there is lost. */
  let press = { x: 0, y: 0, dragged: false, opened: false, captured: false, held: false };
  /** Where the mouse is over the terminal, if it is. */
  let pointer: { x: number; y: number } | null = null;
  /** A click that came before main had said what its text names, with that row's text. */
  let early: { event: MouseEvent; row: string; released: boolean } | null = null;

  /** The one rule for which clicks open a link; every route ends here. A terminal held short
   *  can show its text one row away from its place: the click would open the wrong link. */
  const openOnClick = (event: MouseEvent, open: () => void): void => {
    if (event.button !== 0 || press.dragged || press.opened || press.held) return;
    press.opened = true;
    open();
  };
  /** The same for a release that xterm reports, which may follow a captured press. */
  const openFromXterm = (event: MouseEvent, open: () => void): void => {
    if (!press.captured) openOnClick(event, open);
  };

  // main.tsx resolves the text again and opens it, so that a click never follows
  // an answer older than the terminal's folder, and a refusal shows as a toast.
  const openText = (text: string): void => {
    window.dispatchEvent(new CustomEvent(TERMINAL_LINK_EVENT, { detail: { sessionId, text } }));
  };
  /** The cell under a mouse event, 1-based, its row counted from the top of the buffer. */
  const cellOf = (event: MouseEvent): { x: number; y: number } | null => {
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen) return null;
    const bounds = screen.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * term.cols) + 1;
    const viewportRow = Math.floor(((event.clientY - bounds.top) / bounds.height) * term.rows) + 1;
    if (x < 1 || x > term.cols || viewportRow < 1 || viewportRow > term.rows) return null;
    return { x, y: viewportRow + term.buffer.active.viewportY };
  };
  const contains = (event: MouseEvent, link: HoveredLink): boolean => {
    const cell = cellOf(event);
    if (!cell) return false;
    const { x, y } = cell;
    const { start, end } = link.range;
    return (
      y >= start.y && y <= end.y && (y !== start.y || x >= start.x) && (y !== end.y || x <= end.x)
    );
  };
  const rowText = (event: MouseEvent): string =>
    term.buffer.active.getLine((cellOf(event)?.y ?? 0) - 1)?.translateToString() ?? '';
  /** Open the link of an early click, now that it is known: only what was there to click. */
  const openEarly = (): void => {
    if (!early?.released || hovered?.kind !== 'text' || !contains(early.event, hovered)) return;
    const { event, row } = early;
    const { uri } = hovered;
    early = null;
    if (performance.now() - event.timeStamp > MAX_EARLY_CLICK_MS || rowText(event) !== row) return;
    openOnClick(event, () => openText(uri));
  };
  /**
   * Have xterm look for the link under the pointer. It drops the link when the terminal is
   * resized or the pointer leaves, and looks again only once the pointer reaches another
   * cell, reading the text anew only on another row: so it is told of a visit to the next
   * row and back. These events do not bubble, so xterm never reports them to the program.
   */
  const lookAgain = (): void => {
    if (!pointer) return;
    const { x, y } = pointer;
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen?.contains(document.elementFromPoint(x, y))) return;
    const { top, height } = screen.getBoundingClientRect();
    const row = height / term.rows;
    const nextRow = y - top < row ? y + row : y - row;
    replaying = true;
    try {
      for (const clientY of [nextRow, y])
        screen.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY }));
    } finally {
      replaying = false;
    }
  };
  const consume = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  /** Any first press in the window ends the double click that opened a link. */
  const firstPress = (event: MouseEvent): void => {
    if (!replaying && event.detail <= 1) press.opened = false;
  };
  /** The viewer a link opened may already be under the rest of a double click,
   *  which would close it by its backdrop. */
  const restOfDoubleClick = (event: MouseEvent): void => {
    if (event.detail > 1 && press.opened) consume(event);
  };
  const down = (event: MouseEvent): void => {
    if (replaying) return;
    early = null;
    if (event.button !== 0) return;
    press = {
      x: event.clientX,
      y: event.clientY,
      dragged: false,
      opened: press.opened,
      captured: false,
      held: isHeldShort(),
    };
    pointer = press;
    if (!hovered) lookAgain();
    if (!hovered && !event.shiftKey) early = { event, row: rowText(event), released: false };
    if (press.held || event.shiftKey || !hovered || !contains(event, hovered)) return;
    if (
      !hovered.document &&
      (term.modes.mouseTrackingMode === 'none' || (!event.ctrlKey && !event.metaKey))
    )
      return;
    if (!hovered.onScreen()) return;
    pending = { link: hovered, down: event, target: event.target ?? host };
    press.captured = true;
    consume(event);
    term.focus();
  };
  const followPointer = (event: MouseEvent): void => {
    if (!replaying) pointer = { x: event.clientX, y: event.clientY };
  };
  const enter = (event: MouseEvent): void => {
    followPointer(event);
    lookAgain();
  };
  const move = (event: MouseEvent): void => {
    if (replaying) return;
    if (press.dragged || Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) return;
    press.dragged = true;
    if (!pending) return;
    // Delay only the potential click. Once it is a drag, restore its original
    // down position before xterm receives the current move and eventual release.
    replaying = true;
    try {
      pending.target.dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: pending.down.clientX,
          clientY: pending.down.clientY,
          button: 0,
          buttons: 1,
          detail: pending.down.detail,
          ctrlKey: pending.down.ctrlKey,
          metaKey: pending.down.metaKey,
          altKey: pending.down.altKey,
          shiftKey: pending.down.shiftKey,
        }),
      );
    } finally {
      replaying = false;
    }
  };
  const up = (event: MouseEvent): void => {
    if (event.button === 0 && isHeldShort()) press.held = true;
    if (early && event.button === 0) {
      early.released = true;
      openEarly();
    }
    if (!pending || event.button !== 0) return;
    const gesture = pending;
    pending = null;
    if (press.dragged) return;
    consume(event);
    if (
      event.shiftKey ||
      !hovered ||
      !sameDocumentLink(hovered, gesture.link) ||
      !contains(event, hovered) ||
      !gesture.link.onScreen()
    )
      return;
    openOnClick(event, () => {
      const { kind, uri, document } = gesture.link;
      if (kind === 'text') openText(uri);
      else if (document) {
        window.dispatchEvent(
          new CustomEvent(TERMINAL_DOCUMENT_EVENT, { detail: { sessionId, uri } }),
        );
      } else void window.condash.openExternal(uri);
    });
  };
  const clear = (): void => {
    hovered = null;
  };
  /** The mouse is over something else, or out of the window. */
  const leave = (): void => {
    clear();
    pointer = null;
  };
  const blur = (): void => {
    pending = null;
    early = null;
  };
  window.addEventListener('mousedown', firstPress, true);
  window.addEventListener('click', restOfDoubleClick, true);
  host.addEventListener('mousedown', down, true);
  window.addEventListener('mousemove', move, true);
  window.addEventListener('mouseup', up, true);
  window.addEventListener('blur', blur);
  host.addEventListener('mouseenter', enter);
  host.addEventListener('mousemove', followPointer, true);
  host.addEventListener('mouseleave', leave);
  const resized = term.onResize(() => {
    clear();
    // xterm drops its own link after this call.
    queueMicrotask(lookAgain);
  });
  const scrolled = term.onScroll(clear);

  const pathProvider = createTerminalPathLinkProvider(
    term,
    {
      hover: (text, range, document, onScreen) => {
        hovered = {
          uri: text,
          range: { start: { ...range.start }, end: { ...range.end } },
          kind: 'text',
          document,
          onScreen,
        };
        openEarly();
      },
      leave: clear,
      open: (event, text) => openFromXterm(event, () => openText(text)),
    },
    (text) => findTerminalLinks(sessionId, text, false),
    () => linkedSlugsOf(sessionId).join(' '),
  );

  return {
    handler: {
      allowNonHttpProtocols: true,
      activate(event, sent) {
        const uri = withoutSentenceEnd(sent);
        // Local activation belongs exclusively to the capture gate, including
        // after a drag or Shift-selection; never replay it from Linkifier.
        // Linkifier can retain a prior down-link after capture or blur. Original
        // ownership survives fallback until the next genuine (not replayed) down.
        if (terminalDocumentPath(uri) !== null) return;
        if (externalLink(uri) && !event.shiftKey) {
          // A mouse-reporting TUI owns the plain OSC-link gesture. Advertising
          // OSC 8 must not add a second browser launch beside its own opener.
          // Ctrl/Meta belongs exclusively to capture, including cancelled clicks
          // and replayed drags. Keep the existing Alt-only fallback with xterm.
          if (
            term.modes.mouseTrackingMode !== 'none' &&
            (event.ctrlKey || event.metaKey || !event.altKey)
          )
            return;
          event.preventDefault();
          openFromXterm(event, () => void window.condash.openExternal(uri));
        }
      },
      hover(_event, sent, range) {
        const uri = withoutSentenceEnd(sent);
        const document = terminalDocumentPath(uri) !== null;
        hovered =
          !document && !externalLink(uri)
            ? null
            : {
                uri,
                range: { start: { ...range.start }, end: { ...range.end } },
                kind: 'osc',
                document,
                onScreen: () => true,
              };
      },
      leave: clear,
    },
    pathProvider,
    openBareUrl(event, uri) {
      event.preventDefault();
      openFromXterm(event, () => void window.condash.openExternal(uri));
    },
    dispose() {
      pending = null;
      early = null;
      window.removeEventListener('mousedown', firstPress, true);
      window.removeEventListener('click', restOfDoubleClick, true);
      host.removeEventListener('mousedown', down, true);
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      window.removeEventListener('blur', blur);
      host.removeEventListener('mouseenter', enter);
      host.removeEventListener('mousemove', followPointer, true);
      host.removeEventListener('mouseleave', leave);
      resized.dispose();
      scrolled.dispose();
    },
  };
}
