import { batch, createComputed, createSignal, on, Show } from 'solid-js';
import type { TreeEvent } from '@shared/types';
import { Modal } from './modal';
import { Button } from './actions';
import { createDiskState, DiskNotice, isMissing } from './disk-state';
import { pathToCondashFileUrl } from './markdown';
import { followPath } from './path-changes';
import './image-modal.css';

/**
 * In-app preview for a local image (raster or SVG). Mirrors `PdfModal` /
 * `HtmlModal`: the image is served over the conception-sandboxed
 * `condash-file://` protocol and shown fit-to-window. The header carries
 * reveal-in-file-manager + open-in-OS escape hatches.
 *
 * An image that resolves outside the conception tree is rejected by the
 * protocol handler (the same constraint as the HTML / PDF viewers); the
 * `onError` fallback points the user at the open-externally button.
 */
export function ImageModal(props: {
  path: string;
  treeEvents?: readonly TreeEvent[];
  onClose: () => void;
  onOpenInOs: (path: string) => void;
  onReveal: (path: string) => void;
}) {
  let body: HTMLDivElement | undefined;
  const filename = (): string => props.path.split('/').pop() ?? props.path;
  /** Another address each time, or the browser gives the image it has in memory. */
  const freshUrl = (): string => `${pathToCondashFileUrl(props.path)}?v=${Date.now()}`;
  const [url, setUrl] = createSignal(freshUrl());
  const [errored, setErrored] = createSignal(false);
  const [diskState, setDiskState] = createDiskState(() => props.path);
  const show = (address: string): void => {
    batch(() => {
      setUrl(address);
      setErrored(false);
    });
  };
  createComputed(
    on(
      () => props.path,
      () => show(freshUrl()),
      { defer: true },
    ),
  );

  const followDisk = async (): Promise<void> => {
    const { path } = props;
    if (await isMissing(path)) {
      if (path === props.path) setDiskState('deleted');
      return;
    }
    // Ready before it is shown: no flash, and half a file does not replace the image.
    const image = new Image();
    image.src = freshUrl();
    const isWhole = await image.decode().then(
      () => true,
      () => false,
    );
    if (path !== props.path) return;
    setDiskState(isWhole ? 'same' : 'changed');
    if (isWhole) show(image.src);
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    path: () => props.path,
    mayRead: () => true,
    read: followDisk,
  });

  return (
    <Modal
      class="image-modal"
      ariaLabel={`Image: ${filename()}`}
      title={filename()}
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => body}
      headExtra={
        <>
          <DiskNotice state={diskState()} onReload={markOutOfDate} />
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
      <div class="image-body" ref={body} tabindex={0}>
        <Show
          when={!errored()}
          fallback={
            <div class="image-error">
              Could not load this image in-app. It may live outside the conception tree — use “open
              in OS default viewer” above.
            </div>
          }
        >
          <img class="image-view" src={url()} alt={filename()} onError={() => setErrored(true)} />
        </Show>
      </div>
    </Modal>
  );
}
