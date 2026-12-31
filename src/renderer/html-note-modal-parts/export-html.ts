import { buildNoteExport } from '@shared/html-note/export/build';
import type { NoteImage } from '@shared/html-note/export/limits';
import { withoutVersion } from '../live-images';
import { copyAnswers } from './copy-answers';
import { drawDiagramsForExport } from './draw-for-export';
import type { OpenedNote } from './open-note';

export const LOCAL_FILE = 'condash-file://';

/**
 * Save a note as one HTML file, with the answers as they stand on screen.
 *
 * @returns false when the reader cancelled
 */
export async function exportNoteHtml(opened: OpenedNote, title: string): Promise<boolean> {
  const page = opened.page.cloneNode(true) as HTMLElement;
  copyAnswers(opened.page, page);
  await drawDiagramsForExport(page);
  forgetViewer(page);

  const missingImages = new Set<string>();
  const loadImage = async (address: string, room: number): Promise<NoteImage> => {
    // Never take another kind of address for a path: a message would show it.
    if (!address.startsWith(LOCAL_FILE)) return { problem: 'missing' };
    const path = decodeURIComponent(withoutVersion(address).slice(LOCAL_FILE.length));
    const image = await window.condash.readNoteImage(path, room);
    if ('problem' in image && image.problem === 'missing') missingImages.add(path);
    return image;
  };
  const [, ...ownStyles] = opened.styles;
  const html = await buildNoteExport({
    file: opened.path.slice(opened.path.lastIndexOf('/') + 1),
    title,
    markup: page.outerHTML,
    ownStyles: ownStyles.map((style) => ({
      css: style.textContent ?? '',
      media: style.getAttribute('media'),
    })),
    loadImage,
  });
  return (await window.condash.exportNoteHtml(opened.path, html, [...missingImages])) !== null;
}

/** Take out what only the viewer needs, and keep what the markup would lose. */
export function forgetViewer(page: HTMLElement): void {
  for (const diagram of page.querySelectorAll('svg[tabindex]')) diagram.removeAttribute('tabindex');
  for (const block of page.querySelectorAll<HTMLElement>('pre.mermaid')) {
    delete block.dataset.mermaidSource;
    delete block.dataset.processed;
  }
  keepFirstLineBreaks(page);
}

/** To call once before each time the markup is read back. */
export function keepFirstLineBreaks(page: HTMLElement): void {
  for (const element of page.querySelectorAll('pre, textarea')) {
    // Read back, HTML ignores one line break at the start of these.
    const start = element.firstChild;
    if (start instanceof Text && start.data.startsWith('\n')) start.data = `\n${start.data}`;
  }
}
