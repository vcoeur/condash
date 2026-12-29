import { createResource, Show } from 'solid-js';
import { Modal } from './modal';
import { Button } from './actions';
import type { TreeEvent } from '@shared/types';
import { createDiskState, DiskNotice, isMissing, readDisk } from './disk-state';
import { GuestPage, reloadGuestPage } from './guest-page';
import { followPath } from './path-changes';
import { createStoppedPreview, StoppedPreview } from './stopped-preview';
import './pdf-modal.css';

/** The watcher does not name a PDF of `knowledge/`: it only says that something changed. */
const isUnnamed = (path: string): boolean => /[/\\]knowledge[/\\]/.test(path);

export function PdfModal(props: {
  path: string;
  treeEvents?: readonly TreeEvent[];
  onClose: () => void;
  onOpenInOs: (path: string) => void;
  onReveal: (path: string) => void;
}) {
  /** What the file of a PDF in `knowledge/` holds, as text: good enough to compare. */
  let shownText: string | null | undefined;
  // Build the `file://` URL in main via `pathToFileURL`. That's the only
  // path-to-URL conversion that handles Windows drive letters and percent-
  // encoding correctly across all three OSes — doing it in the renderer
  // would either require a Node module (not available in the sandbox) or
  // re-implementing the rules by hand.
  const [resolved] = createResource(
    () => props.path,
    async (path) => {
      // Before the page loads, to tell later whether it is out of date.
      const text = isUnnamed(path) ? await readDisk(path) : undefined;
      if (path === props.path) shownText = text;
      return window.condash.pdfToFileUrl(path);
    },
  );
  let page: HTMLElement | undefined;
  const preview = createStoppedPreview(() => resolved()?.url);

  const [diskState, setDiskState] = createDiskState(() => props.path);
  const loadAgain = (): void => {
    if (preview.isStopped()) preview.restart();
    else if (page?.isConnected) void reloadGuestPage(page);
  };
  const checkIsThere = async (): Promise<void> => {
    const { path } = props;
    const isGone = await isMissing(path);
    if (path !== props.path) return;
    if (!isGone && diskState() === 'deleted') loadAgain();
    setDiskState(isGone ? 'deleted' : 'same');
  };
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    // The check loads a file that is back.
    const isBack = diskState() === 'deleted';
    if (isUnnamed(path)) {
      const text = await readDisk(path);
      if (path !== props.path || text === null) return;
      // One that is too large to be read as text loads again each time.
      const isSame = text !== undefined && text === shownText;
      shownText = text;
      if (isSame) return;
    } else if (await isMissing(path)) return;
    if (!isBack && path === props.path) loadAgain();
  };
  const isResolved = (): boolean => !resolved.loading;
  followPath({
    events: () => props.treeEvents,
    path: () => props.path,
    mayRead: isResolved,
    read: checkIsThere,
  });
  // The viewer goes back to page 1, so only for a change of this file.
  followPath({
    events: () =>
      props.treeEvents?.filter(
        (event) => 'path' in event || (event.kind === 'unknown' && isUnnamed(props.path)),
      ),
    path: () => props.path,
    mayRead: isResolved,
    read: followDisk,
    isCheckedOnFocus: false,
  });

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
          <DiskNotice state={diskState()} onReload={loadAgain} />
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
