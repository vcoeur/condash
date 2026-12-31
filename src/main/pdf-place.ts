import type { WebContents } from 'electron';
import type { ShownPdf } from '../shared/types';

/** The page of the viewer that Chromium has for PDF files. */
const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

/** No answer ever comes from a viewer that a new load replaces meanwhile. */
const PATIENCE_MS = 5000;

/**
 * Read the place in the viewer, and whether a form is filled in. It draws each page with a
 * margin, which its addresses do not count: 5 pixels at the left and 3 above, before the zoom.
 */
const READ_VIEWER = `(() => {
  // Nobody has typed in it yet.
  if (document.readyState !== 'complete') return null;
  const { viewport, hasEdits_, formFieldFocus_ } = document.querySelector('pdf-viewer');
  const readPlace = () => {
    const zoom = viewport.getZoom();
    const topOf = (page) => viewport.getPageScreenRect(page).y / zoom - 3;
    let page = viewport.getMostVisiblePage();
    while (page > 0 && topOf(page) > 1) page -= 1;
    const isPlain = viewport.getClockwiseRotations() === 0 && !viewport.twoUpViewEnabled();
    return {
      page: page + 1,
      zoom: zoom * 100,
      left: isPlain ? Math.max(0, 5 - viewport.getPageScreenRect(page).x / zoom) : 0,
      top: isPlain ? Math.max(0, -topOf(page)) : 0,
    };
  };
  let place = null;
  // It throws until the file is loaded, and for one that is half written.
  try { place = readPlace(); } catch {}
  // The viewer counts the text of a form field only once the field is left.
  const isUntouched = hasEdits_ === false && typeof formFieldFocus_ === 'string' &&
    formFieldFocus_ !== 'text';
  return { place, hasEdits: !isUntouched };
})()`;

/**
 * @returns Null when the page shows no PDF, or not yet. A viewer that does not answer, or
 *   that a new Chromium has changed, counts as filled in: nothing typed is lost.
 */
export async function readPdfPlace(webview: WebContents): Promise<ShownPdf | null> {
  const viewer = webview.mainFrame.framesInSubtree.find(({ url }) => url.startsWith(VIEWER));
  if (!viewer) return null;
  const answer = await Promise.race([
    (viewer.executeJavaScript(READ_VIEWER) as Promise<ShownPdf | null>).catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(resolve, PATIENCE_MS)),
  ]);
  // What was typed in one that is gone is gone too.
  if (answer === null || viewer.isDestroyed()) return null;
  const place = answer?.place;
  const isWhole =
    place &&
    [place.page, place.zoom, place.left, place.top].every((value) => Number.isFinite(value));
  return { place: isWhole ? place : null, hasEdits: answer?.hasEdits !== false };
}
