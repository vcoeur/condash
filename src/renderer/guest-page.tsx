import { onCleanup } from 'solid-js';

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
