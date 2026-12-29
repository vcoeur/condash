import { createResource, createSignal, Show } from 'solid-js';
import { Modal } from './modal';
import { Button } from './actions';
import { createDiskState, DiskNotice, isBeingWritten, readDisk } from './disk-state';
import { GuestPage, reloadGuestPage } from './guest-page';
import { highlightCode, pathToCondashFileUrl } from './markdown';
import type { TreeEvent } from '@shared/types';
import { RenderedHtml } from './note-modal-parts/rendered-html';
import { followPath } from './path-changes';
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
 *
 * Both follow the file. The page is loaded again at the same place, but what was typed
 * in it is lost.
 */
export function HtmlModal(props: {
  path: string;
  treeEvents?: readonly TreeEvent[];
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

  const [diskState, setDiskState] = createDiskState(() => props.path);
  // Read before the page loads, to tell later whether the page is out of date.
  const [source, { mutate: setSource }] = createResource(
    () => props.path,
    async (path) => {
      const text = await readDisk(path);
      if (path === props.path && text === null) setDiskState('deleted');
      return text;
    },
  );
  let isReloadAsked = false;
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    const isAsked = isReloadAsked;
    isReloadAsked = false;
    const text = await readDisk(path);
    if (path !== props.path) return;
    if (text === null) {
      setDiskState('deleted');
      return;
    }
    if (!isAsked && isBeingWritten(text, source() ?? undefined)) {
      setDiskState('changed');
      return;
    }
    setDiskState('same');
    if (text !== undefined && text === source()) return;
    setSource(text);
    if (preview.isStopped()) preview.restart();
    else if (page?.isConnected) void reloadGuestPage(page);
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    path: () => props.path,
    mayRead: () => !source.loading,
    read: followDisk,
  });

  const reload = (): void => {
    isReloadAsked = true;
    markOutOfDate();
  };

  // highlight.js is lazy-loaded (out of the boot chunk); resource, not memo.
  const [sourceHtml] = createResource(
    () => (mode() === 'source' && !source.loading ? (source() ?? '') : null),
    (text) => highlightCode(text, props.path),
  );

  return (
    <Modal
      class="html-modal"
      ariaLabel={`HTML: ${filename()}`}
      title={filename()}
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => page}
      shows={source.loading ? undefined : url()}
      headExtra={
        <>
          <DiskNotice state={diskState()} onReload={reload} />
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
          fallback={
            <div class="html-source">
              <RenderedHtml class="md-rendered raw-code" html={sourceHtml() ?? ''} />
            </div>
          }
        >
          <Show when={preview.isStopped()}>
            <StoppedPreview>
              Source still shows its code. Rendered starts the page again.
            </StoppedPreview>
          </Show>
          <Show keyed when={!preview.isStopped() && !source.loading && url()}>
            {(src) => (
              // Deliberately NO `partition` — same lesson as the PDF viewer
              // (3.19.4): a custom partition runs in a non-default session.
              // Worse here, the `condash-file://` protocol handler is registered
              // on the *default* session, so a partitioned webview can't resolve
              // the document or its relative assets at all (blank). The page is
              // isolated by the content policy of the protocol answer instead,
              // and main asks before a link leaves for the system browser.
              <GuestPage
                ref={(element) => {
                  page = element;
                  preview.setWebview(element);
                }}
                src={src}
                class="html-webview"
              />
            )}
          </Show>
        </Show>
      </div>
    </Modal>
  );
}
