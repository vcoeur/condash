import { createResource, createSignal, Show } from 'solid-js';
import { Modal } from './modal';
import { Button } from './actions';
import { highlightCode, pathToCondashFileUrl } from './markdown';
import { createStoppedPreview, StoppedPreview } from './stopped-preview';
import './html-modal.css';

type HtmlMode = 'rendered' | 'source';

/**
 * In-app preview for a local HTML file. Two modes via the header toggle:
 *   - Rendered — a sandboxed `<webview>` loading the page over the
 *     conception-sandboxed `condash-file://` protocol, so relative references
 *     (`<img src="sibling.jpg">`, relative CSS/JS) resolve against the file's
 *     own directory. The page is untrusted: main answers with a content policy
 *     under which its scripts run without network, and it loads files only from
 *     its own folder and below. Remote assets, files of other folders
 *     (`../shared/logo.png`) and root-absolute (`/assets/…`) paths do not load;
 *     the open-in-OS button is the fallback.
 *   - Source — the raw markup, syntax-highlighted (read via `readNote`, which
 *     is conception-bounded like every file the tree surfaces).
 *
 * The header also reveals the file in the OS file manager and opens it in the
 * OS default browser.
 */
export function HtmlModal(props: {
  path: string;
  onClose: () => void;
  onOpenInOs: (path: string) => void;
  onReveal: (path: string) => void;
}) {
  let page: HTMLElement | undefined;
  const [mode, setMode] = createSignal<HtmlMode>('rendered');
  const preview = createStoppedPreview(() => props.path);
  const showRendered = (): void => {
    preview.restart();
    setMode('rendered');
  };

  const filename = (): string => props.path.split('/').pop() ?? props.path;
  const url = (): string => pathToCondashFileUrl(props.path);

  // Only read the source when the Source tab is active.
  const [source] = createResource(
    () => (mode() === 'source' ? props.path : null),
    (path) => window.condash.readNote(path),
  );
  // highlight.js is lazy-loaded (out of the boot chunk); resource, not memo.
  const [sourceHtml] = createResource(source, async (text) =>
    text == null ? '' : highlightCode(text, props.path),
  );

  return (
    <Modal
      class="html-modal"
      ariaLabel={`HTML: ${filename()}`}
      title={filename()}
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => page}
      headExtra={
        <>
          <div class="modal-seg" role="tablist" aria-label="HTML view mode">
            <Button
              type="button"
              role="tab"
              variant="default"
              classList={{ active: mode() === 'rendered' }}
              aria-selected={mode() === 'rendered'}
              onClick={showRendered}
            >
              Rendered
            </Button>
            <Button
              type="button"
              role="tab"
              variant="default"
              classList={{ active: mode() === 'source' }}
              aria-selected={mode() === 'source'}
              onClick={() => setMode('source')}
            >
              Source
            </Button>
          </div>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onReveal(props.path)}
            title="Reveal in file manager"
          >
            ⤷
          </Button>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onOpenInOs(props.path)}
            title="Open in OS default browser"
          >
            ↗
          </Button>
        </>
      }
    >
      <div class="html-body">
        <Show
          when={mode() === 'rendered'}
          fallback={<div class="html-source md-rendered raw-code" innerHTML={sourceHtml() ?? ''} />}
        >
          <Show
            keyed
            when={!preview.isStopped() && url()}
            fallback={
              <StoppedPreview>
                Source still shows its code. Rendered starts the page again.
              </StoppedPreview>
            }
          >
            {(src) => (
              // Hardened webview: Node off, context isolated, OS-sandboxed. The
              // `will-attach-webview` handler in main/index.ts re-applies these
              // if the attribute is ever dropped.
              //
              // Deliberately NO `partition` — same lesson as the PDF viewer
              // (3.19.4): a custom partition runs in a non-default session.
              // Worse here, the `condash-file://` protocol handler is registered
              // on the *default* session, so a partitioned webview can't resolve
              // the document or its relative assets at all (blank). The page is
              // isolated by the content policy of the protocol answer instead,
              // and main asks before a link leaves for the system browser.
              <webview
                ref={(element) => {
                  page = element;
                  preview.setWebview(element);
                }}
                src={src}
                class="html-webview"
                webpreferences="contextIsolation=true,nodeIntegration=false,sandbox=true"
              />
            )}
          </Show>
        </Show>
      </div>
    </Modal>
  );
}
