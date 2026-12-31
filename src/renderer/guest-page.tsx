import { onCleanup } from 'solid-js';
import type { PdfPlace, ShownPdf } from '@shared/types';

interface WebviewElement extends HTMLElement {
  executeJavaScript(code: string): Promise<unknown>;
  getWebContentsId(): number;
  loadURL(address: string): Promise<void>;
  reloadIgnoringCache(): void;
}

/** How long a page may take to answer or to load before it is left alone. */
const PATIENCE_MS = 5000;

/** Undefined when it fails or takes too long. */
const inTime = <T,>(work: Promise<T>): Promise<T | undefined> =>
  Promise.race([
    work.catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(resolve, PATIENCE_MS)),
  ]);

const nextEvent = (page: HTMLElement, name: string): Promise<unknown> =>
  new Promise((resolve) => page.addEventListener(name, resolve, { once: true }));

const lastReloads = new WeakMap<HTMLElement, Promise<void>>();

/** One reload after the other: during one, the page has lost its place. */
function afterLastReload(page: HTMLElement, load: () => Promise<void>): Promise<void> {
  const reload = (lastReloads.get(page) ?? Promise.resolve())
    .then(load)
    .catch((error) => console.error('could not load the page again', error));
  lastReloads.set(page, reload);
  return reload;
}

/**
 * Load the page of a webview again, at the same place. The page is not trusted: one that
 * does not tell its place loads again at its top.
 *
 * @param mayLoad Asked last, since the page can take seconds to tell its place.
 */
export const reloadGuestPage = (
  page: HTMLElement,
  mayLoad: () => Promise<boolean>,
): Promise<void> => afterLastReload(page, () => reloadAtPlace(page as WebviewElement, mayLoad));

const lastPdfPlaces = new WeakMap<HTMLElement, PdfPlace>();

async function readPdf(page: HTMLElement): Promise<ShownPdf | null> {
  try {
    const pdf = await window.condash.readPdfPlace((page as WebviewElement).getWebContentsId());
    if (pdf?.place) lastPdfPlaces.set(page, pdf.place);
    return pdf;
  } catch {
    // The webview has no page yet.
    return null;
  }
}

/** Whether a reload would lose what the reader filled in a form of the PDF. Also true when
 *  the viewer does not tell. */
export const hasPdfEdits = async (page: HTMLElement): Promise<boolean> =>
  Boolean((await readPdf(page))?.hasEdits);

/**
 * Load the PDF of a webview again, at the same page, place and zoom. The viewer takes them
 * from the address, and shows the last page when that one is no longer there.
 *
 * @param address The PDF, without a place.
 */
export const reloadPdf = (page: HTMLElement, address: string): Promise<void> =>
  afterLastReload(page, async () => {
    await readPdf(page);
    // The last one, when a file that was half written has no place to give.
    const place = lastPdfPlaces.get(page);
    const fragment = place
      ? `#page=${place.page}&zoom=${place.zoom},${place.left},${place.top}`
      : '';
    const loaded = nextEvent(page, 'did-stop-loading');
    // Another address, or it would only move in the PDF on show.
    void (page as WebviewElement)
      .loadURL(`${address}?v=${Date.now()}${fragment}`)
      .catch(() => undefined);
    await inTime(loaded);
  });

/** What a script fills in is not trusted, and does not count. */
const NOTE_TYPING = `addEventListener('input', ({ isTrusted }) => {
  if (isTrusted) window.__condashTypedIn = true;
}, true)`;
const IS_TYPED_IN = 'window.__condashTypedIn === true';

/** Have a page tell later whether the reader typed something in it. */
export function noteTyping(page: HTMLElement): void {
  page.addEventListener('dom-ready', () => {
    void (page as WebviewElement).executeJavaScript(NOTE_TYPING).catch(() => undefined);
  });
}

/** Whether a reload may lose something that the reader typed or chose in the page, but not in
 *  a frame inside it, nor after a `document.open()` without its `close()`. Also true when the
 *  page does not tell in time. */
export async function isTypedIn(page: HTMLElement): Promise<boolean> {
  let answer: Promise<unknown>;
  try {
    answer = (page as WebviewElement).executeJavaScript(IS_TYPED_IN);
  } catch {
    // The webview has no page yet.
    return false;
  }
  return (await inTime(answer)) !== false;
}

/**
 * Load again some style sheets of a page, and nothing else of it. The old one stays until the
 * new one is there.
 *
 * @returns False when the page does not link to each of them itself.
 */
export async function reloadStyleSheets(page: HTMLElement, addresses: string[]): Promise<boolean> {
  const code = `(() => {
    const plain = (address) => address.replace(/[?#].*$/, '');
    const links = [...document.querySelectorAll('link[rel~="stylesheet" i]')];
    const wanted = ${JSON.stringify(addresses)}.map((address) => plain(new URL(address).href));
    const linksTo = (address) => links.filter(({ href }) => plain(href) === address);
    if (!wanted.every((address) => linksTo(address).length > 0)) return false;
    for (const link of wanted.flatMap(linksTo)) {
      const next = link.cloneNode();
      next.href = plain(link.href) + '?v=' + Date.now();
      next.onload = () => link.remove();
      next.onerror = () => next.remove();
      link.after(next);
    }
    return true;
  })()`;
  return (await inTime((page as WebviewElement).executeJavaScript(code))) === true;
}

async function reloadAtPlace(page: WebviewElement, mayLoad: () => Promise<boolean>): Promise<void> {
  const readPlace = async (): Promise<unknown> =>
    page.executeJavaScript('(() => { try { return [+scrollX, +scrollY] } catch { return [] } })()');
  // It throws while the first page is not there: that one may already be out of date.
  const place = await inTime(readPlace().catch(() => nextEvent(page, 'dom-ready').then(readPlace)));
  if (!(await mayLoad())) return;
  const loaded = nextEvent(page, 'did-stop-loading');
  page.reloadIgnoringCache();
  await inTime(loaded);
  const [left, top] = Array.isArray(place) ? place.map(Number) : [];
  if (left || top) await inTime(page.executeJavaScript(`scrollTo(${left || 0}, ${top || 0})`));
}

/**
 * The `<webview>` of a window, with its keyboard. Every webview goes through here.
 *
 * A window focuses its page as it opens, before the page has come. The page then arrives
 * in another process, and Chromium often keeps the webview as the active element with no
 * frame to hear the keys: they go to the app behind. So the focus is given again as soon
 * as a page is there, the first time and each time it loads again.
 *
 * The app does not hear what is pressed in the page. Main passes on the keys with Ctrl,
 * Alt or Cmd, and they are pressed again here on the webview, where every shortcut of the
 * app hears them, those the user has set included.
 *
 * Hardened here and again by `will-attach-webview` in main: no Node, an isolated context,
 * the OS sandbox. Never add a `partition`: each window says what it would break.
 */
export function GuestPage(props: { src: string; class: string; ref: (page: HTMLElement) => void }) {
  let webview: HTMLElement | undefined;
  const takeKeys = (event: Event): void => {
    const page = event.currentTarget as HTMLElement;
    // The user may have moved it since.
    if (page !== document.activeElement) return;
    // Without the blur, Chromium takes the focus for already given.
    page.blur();
    page.focus();
  };
  onCleanup(
    window.condash.onPageKey((key) => {
      if (!key) window.dispatchEvent(new Event('blur'));
      else if (webview === document.activeElement)
        webview.dispatchEvent(
          new KeyboardEvent(key.type, { ...key, bubbles: true, cancelable: true }),
        );
    }),
  );
  return (
    <webview
      ref={(page) => {
        webview = page;
        page.addEventListener('did-navigate', takeKeys);
        props.ref(page);
      }}
      src={props.src}
      class={props.class}
      webpreferences="contextIsolation=true,nodeIntegration=false,sandbox=true"
    />
  );
}
