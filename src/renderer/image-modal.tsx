import { batch, createComputed, createSignal, on, Show } from 'solid-js';
import type { TreeEvent } from '@shared/types';
import { Modal } from './modal';
import { NoteBar } from './note-bar';
import { createDiskState, DiskNotice, isMissing } from './disk-state';
import { pathToCondashFileUrl } from './markdown';
import { followPath } from './path-changes';
import './image-modal.css';

/**
 * In-app preview for a local image (raster or SVG). Mirrors `PdfModal` /
 * `HtmlModal`: the image is served over the conception-sandboxed
 * `condash-file://` protocol and shown fit-to-window. The menu of the bar
 * opens it elsewhere.
 *
 * An image that resolves outside the conception tree is rejected by the
 * protocol handler (the same constraint as the HTML / PDF viewers); the
 * `onError` fallback points the user at that menu.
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
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => body}
      headLeading={
        <NoteBar
          title={filename()}
          path={props.path}
          diskNotice={<DiskNotice state={diskState()} onReload={markOutOfDate} />}
          actions={{
            openInDefaultApp: { run: () => props.onOpenInOs(props.path) },
            showInFolder: { run: () => props.onReveal(props.path) },
          }}
        />
      }
    >
      <div class="image-body" ref={body} tabindex={0}>
        <Show
          when={!errored()}
          fallback={
            <div class="image-error">
              Could not load this image in-app. It may live outside the conception tree — use “Open
              in default app” in the menu.
            </div>
          }
        >
          <img class="image-view" src={url()} alt={filename()} onError={() => setErrored(true)} />
        </Show>
      </div>
    </Modal>
  );
}
