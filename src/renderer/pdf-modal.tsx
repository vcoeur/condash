import { createResource, Show } from 'solid-js';
import { Modal } from './modal';
import { Button } from './actions';
import type { ContentMark, TreeEvent } from '@shared/types';
import { createDiskState, DiskNotice } from './disk-state';
import { GuestPage, hasPdfEdits, reloadPdf } from './guest-page';
import { followPath } from './path-changes';
import { createStoppedPreview, StoppedPreview } from './stopped-preview';
import './pdf-modal.css';

export function PdfModal(props: {
  path: string;
  treeEvents?: readonly TreeEvent[];
  onClose: () => void;
  onOpenInOs: (path: string) => void;
  onReveal: (path: string) => void;
}) {
  /** The `contentMark` of what is on show. */
  let shownMark: ContentMark = null;
  // Build the `file://` URL in main via `pathToFileURL`. That's the only
  // path-to-URL conversion that handles Windows drive letters and percent-
  // encoding correctly across all three OSes — doing it in the renderer
  // would either require a Node module (not available in the sandbox) or
  // re-implementing the rules by hand.
  const [resolved] = createResource(
    () => props.path,
    async (path) => {
      // Before the page loads, to tell later whether it is out of date.
      const mark = await window.condash.contentMark(path);
      if (path === props.path) shownMark = mark;
      return window.condash.pdfToFileUrl(path);
    },
  );
  let page: HTMLElement | undefined;
  const preview = createStoppedPreview(() => resolved()?.url);

  const [diskState, setDiskState] = createDiskState(() => props.path);
  let isReloadAsked = false;
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    const isAsked = isReloadAsked;
    isReloadAsked = false;
    const mark = await window.condash.contentMark(path);
    if (path !== props.path) return;
    if (mark === null) {
      setDiskState('deleted');
      return;
    }
    // It cannot be read now, so what is on show stays.
    if (mark === undefined) {
      setDiskState('changed');
      return;
    }
    if (mark !== shownMark && page?.isConnected && !isAsked && (await hasPdfEdits(page))) {
      if (path === props.path) setDiskState('changed');
      return;
    }
    if (path !== props.path) return;
    setDiskState('same');
    if (mark === shownMark) return;
    shownMark = mark;
    if (preview.isStopped()) preview.restart();
    else if (page?.isConnected) await reloadPdf(page, resolved()!.url);
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    path: () => props.path,
    mayRead: () => resolved.state === 'ready',
    read: followDisk,
  });
  const reload = (): void => {
    isReloadAsked = true;
    markOutOfDate();
  };

  return (
    <Modal
      class="pdf-modal"
      ariaLabel={`PDF: ${resolved()?.filename ?? 'document'}`}
      title={resolved()?.filename ?? ''}
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => page}
      shows={resolved()?.url}
      headExtra={
        <>
          <DiskNotice state={diskState()} onReload={reload} />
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
            title="Open in OS default viewer"
          >
            ↗
          </Button>
        </>
      }
    >
      <div class="pdf-body">
        <Show when={preview.isStopped()}>
          <StoppedPreview>The ↗ button opens it in the default viewer.</StoppedPreview>
        </Show>
        <Show keyed when={!preview.isStopped() && resolved()?.url}>
          {(url) => (
            // Deliberately NO `partition`: Chromium's built-in PDF
            // viewer is a component extension registered only in the
            // default session, so a custom partition loads the viewer
            // chrome (scrollbars) but never paints the pages — a blank
            // PDF. The webview only ever loads a local, path-validated
            // `file://` PDF that sets no cookies or localStorage, so a
            // partition would isolate nothing while breaking rendering.
            <GuestPage
              ref={(element) => {
                page = element;
                preview.setWebview(element);
              }}
              src={url}
              class="pdf-webview"
            />
          )}
        </Show>
      </div>
    </Modal>
  );
}
