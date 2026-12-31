import { createSignal, onCleanup, type JSX } from 'solid-js';

interface WebviewElement extends HTMLElement {
  getWebContentsId(): number;
}

/**
 * Follow whether main ended the page of a webview for overloading the app.
 *
 * @param source What the webview shows: the stop holds for that source only,
 *   since another file can open in the same window. Give each source a webview
 *   of its own (a keyed `<Show>`), or a late stop would hit the next one.
 */
export function createStoppedPreview(source: () => string | undefined): {
  isStopped: () => boolean;
  /** Forget the stop, so the page can start again. */
  restart: () => void;
  /** Whether a webview, given as its `getWebContentsId`, is this one. */
  shows: (webContentsId: number) => boolean;
  /** `ref` of the webview. */
  setWebview: (webview: HTMLElement) => void;
} {
  const [stoppedSource, setStoppedSource] = createSignal<string>();
  let webview: WebviewElement | undefined;
  const shows = (webContentsId: number): boolean => {
    try {
      return webview?.getWebContentsId() === webContentsId;
    } catch {
      // It throws while the webview has no page yet, or no longer has one.
      return false;
    }
  };
  onCleanup(
    window.condash.onPreviewStopped((webContentsId) => {
      if (shows(webContentsId)) setStoppedSource(source());
    }),
  );
  return {
    isStopped: () => stoppedSource() !== undefined && stoppedSource() === source(),
    restart: () => setStoppedSource(undefined),
    shows,
    setWebview: (element) => (webview = element as WebviewElement),
  };
}

/** Stands in place of a page that main ended; `children` says what to do next. */
export function StoppedPreview(props: { children: JSX.Element }) {
  return (
    <div class="empty" role="alert">
      <p>condash stopped this page because it sent too much and slowed the app down.</p>
      <p>{props.children}</p>
    </div>
  );
}
