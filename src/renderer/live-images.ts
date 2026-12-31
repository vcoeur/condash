import { createEffect, createSignal, mapArray, onCleanup } from 'solid-js';
import type { ContentMark, TreeEvent } from '@shared/types';
import { followPath } from './path-changes';

const ADDRESSES = ['src', 'href', 'xlink:href'];
/** A program that replaces a file can take it away first. */
const GONE_AFTER_MS = 300;

/** What each image holds, for as long as the app runs: the browser keeps by its address an
 *  image that it has shown. So one that changed gets another address, for good. */
const versions = new Map<string, { mark: ContentMark; isChanged: boolean }>();

interface LocalImage {
  element: Element;
  attribute: string;
  /** Without our version. */
  address: string;
  path: string;
}

/** @returns The path of the file that an address of the page names, null for another one. */
function pathOf(address: string): string | null {
  try {
    const plain = /^condash-file:/i.test(address)
      ? address
      : new URL(address, document.baseURI).href;
    const [, path] = /^(?:condash-file|file):\/\/(\/[^?#]*)/i.exec(plain) ?? [];
    return path ? decodeURIComponent(path).replace(/^\/(?=[a-z]:)/i, '') : null;
  } catch {
    return null;
  }
}

/** Before the fragment, which the browser does not count as another address. */
export const withVersion = (address: string, version: string): string =>
  address.replace(/(?=#|$)/, `?v=${version}`);

/** An address as the document has it. */
export const withoutVersion = (address: string): string =>
  address.replace(/\?v=[\w.-]+(?=#|$)/, '');

function imagesIn(root: ParentNode): LocalImage[] {
  return [...root.querySelectorAll('img, image')].flatMap((element) =>
    ADDRESSES.flatMap((attribute) => {
      const address = element.getAttribute(attribute);
      const path = address && pathOf(address);
      return path ? [{ element, attribute, address: withoutVersion(address), path }] : [];
    }),
  );
}

const addressNow = ({ address, path }: LocalImage): string => {
  const version = versions.get(path);
  return version?.isChanged ? withVersion(address, version.mark ?? 'missing') : address;
};

const showNow = (image: LocalImage): void => {
  const address = addressNow(image);
  if (image.element.getAttribute(image.attribute) !== address)
    image.element.setAttribute(image.attribute, address);
};

const isWhole = (address: string): Promise<boolean> => {
  const image = new Image();
  image.src = address;
  return image.decode().then(
    () => true,
    () => false,
  );
};

/**
 * Keep the images of a document as they are on disk. Only the image that changed is touched,
 * so the text, the answers and the place in the document stay.
 *
 * @param document.root What holds the document. Its images can come and go.
 */
export function followImages(document: {
  events: () => readonly TreeEvent[] | undefined;
  root: () => HTMLElement | ShadowRoot | undefined;
}): void {
  const [paths, setPaths] = createSignal<string[]>([]);
  createEffect(() => {
    const root = document.root();
    if (!root) return;
    const look = (): void => {
      const images = imagesIn(root);
      // Before they are painted, for those that the document has just drawn again.
      images.forEach(showNow);
      setPaths([...new Set(images.map(({ path }) => path))]);
    };
    const observer = new MutationObserver(look);
    observer.observe(root, { subtree: true, childList: true, attributeFilter: ADDRESSES });
    look();
    onCleanup(() => {
      observer.disconnect();
      setPaths([]);
    });
  });

  const follow = (path: string): void => {
    const read = async (): Promise<void> => {
      let mark = await window.condash.contentMark(path);
      if (versions.has(path) && versions.get(path)!.mark !== null && mark === null) {
        await new Promise((resolve) => setTimeout(resolve, GONE_AFTER_MS));
        mark = await window.condash.contentMark(path);
      }
      const known = versions.get(path);
      if (!known) versions.set(path, { mark, isChanged: false });
      // One that cannot be read now stays as it is.
      if (!known || mark === undefined) return;
      const images = (): LocalImage[] =>
        imagesIn(document.root() ?? new DocumentFragment()).filter((image) => image.path === path);
      if (known.mark === mark) {
        // Another document that shows it may have been first to see the change.
        images().forEach(showNow);
        return;
      }
      const [first] = images();
      // Ready before it is shown: no flash, and half a file does not replace the image.
      if (first && mark !== null && !(await isWhole(withVersion(first.address, mark)))) return;
      versions.set(path, { mark, isChanged: true });
      images().forEach(showNow);
    };
    const markOutOfDate = followPath({
      events: document.events,
      path: () => path,
      mayRead: () => true,
      read,
    });
    // It may have changed since it was last on screen.
    markOutOfDate();
  };
  createEffect(mapArray(paths, follow));
}
