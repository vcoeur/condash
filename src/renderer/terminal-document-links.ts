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

const externalLink = (uri: string): boolean => /^(https?|mailto):/i.test(uri);

/** Decide which clicks open a link, of every kind, and own document and modified
 * reporting-mode clicks before PTY reporting; replay drags.
 * `pathProvider` must be registered AFTER the WebLinksAddon so OSC 8 and bare
 * URLs keep their priority (xterm orders providers by registration). */
export function terminalDocumentLinks(
  term: Terminal,
  host: HTMLElement,
  sessionId: string,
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
  /** The last left press. `captured` ones never open through xterm, and `opened`
   *  covers the whole double or triple click. */
  let press = { x: 0, y: 0, dragged: false, opened: false, captured: false };

  /** The one rule for which clicks open a link; every route ends here. */
  const openOnClick = (event: MouseEvent, open: () => void): void => {
    if (event.button !== 0 || press.dragged || press.opened) return;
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
  const contains = (event: MouseEvent, link: HoveredLink): boolean => {
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen) return false;
    const bounds = screen.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return false;
    const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * term.cols) + 1;
    const viewportRow = Math.floor(((event.clientY - bounds.top) / bounds.height) * term.rows) + 1;
    if (x < 1 || x > term.cols || viewportRow < 1 || viewportRow > term.rows) return false;
    const y = viewportRow + term.buffer.active.viewportY;
    const { start, end } = link.range;
    return (
      y >= start.y && y <= end.y && (y !== start.y || x >= start.x) && (y !== end.y || x <= end.x)
    );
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
    if (replaying || event.button !== 0) return;
    press = {
      x: event.clientX,
      y: event.clientY,
      dragged: false,
      opened: press.opened,
      captured: false,
    };
    if (event.shiftKey || !hovered || !contains(event, hovered)) return;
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
  const move = (event: MouseEvent): void => {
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
  const blur = (): void => {
    pending = null;
  };
  window.addEventListener('mousedown', firstPress, true);
  window.addEventListener('click', restOfDoubleClick, true);
  host.addEventListener('mousedown', down, true);
  window.addEventListener('mousemove', move, true);
  window.addEventListener('mouseup', up, true);
  window.addEventListener('blur', blur);
  host.addEventListener('mouseleave', clear);
  const resized = term.onResize(clear);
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
      activate(event, uri) {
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
      hover(_event, uri, range) {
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
      window.removeEventListener('mousedown', firstPress, true);
      window.removeEventListener('click', restOfDoubleClick, true);
      host.removeEventListener('mousedown', down, true);
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      window.removeEventListener('blur', blur);
      host.removeEventListener('mouseleave', clear);
      resized.dispose();
      scrolled.dispose();
    },
  };
}
