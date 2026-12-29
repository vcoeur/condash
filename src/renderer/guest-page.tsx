import { onCleanup } from 'solid-js';

interface WebviewElement extends HTMLElement {
  executeJavaScript(code: string): Promise<unknown>;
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

/**
 * Load the page of a webview again, at the same place. One reload after the other: during
 * one, the page has lost its place. The page is not trusted: one that does not tell its
 * place loads again at its top.
 */
export function reloadGuestPage(page: HTMLElement): Promise<void> {
  const reload = (lastReloads.get(page) ?? Promise.resolve())
    .then(() => reloadAtPlace(page as WebviewElement))
    .catch((error) => console.error('could not load the page again', error));
  lastReloads.set(page, reload);
  return reload;
}

async function reloadAtPlace(page: WebviewElement): Promise<void> {
  const readPlace = async (): Promise<unknown> =>
    page.executeJavaScript('(() => { try { return [+scrollX, +scrollY] } catch { return [] } })()');
  // It throws while the first page is not there: that one may already be out of date.
  const place = await inTime(readPlace().catch(() => nextEvent(page, 'dom-ready').then(readPlace)));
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
