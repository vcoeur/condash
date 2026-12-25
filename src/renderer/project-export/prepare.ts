import { describeExportList, type ListSection } from '@shared/html-note/export/export-list';
import { pageFromMarkdown } from '@shared/html-note/export/from-markdown';
import { buildProjectExport } from '@shared/html-note/export/project';
import { type ProjectNoteSource, type ProjectPage } from '@shared/html-note/export/project-notes';
import { categorise } from '@shared/file-category';
import {
  drawDiagramsForExport,
  warnOfUndrawnDiagrams,
} from '../html-note-modal-parts/draw-for-export';
import { forgetViewer, LOCAL_FILE } from '../html-note-modal-parts/export-html';
import { openNote } from '../html-note-modal-parts/open-note';
import { drawMdx } from './draw-mdx';

/**
 * The notes are drawn as if the conception was here, where there is nothing: the
 * app would load their images, those of `local/` too. `loadImage` reads them.
 */
const NOWHERE = '/condash-project-export';

export interface PreparedExport {
  html: string;
  sections: ListSection[];
}

/**
 * Build the file of a project, and the list to read before it is saved.
 *
 * @param readmePath absolute path of the project's README
 * @param signal stops the work
 */
export async function prepareProjectExport(
  readmePath: string,
  signal: AbortSignal,
): Promise<PreparedExport> {
  // The window answers and paints between two notes, and two images.
  const pause = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
  };
  const source = await window.condash.readProjectForExport(readmePath);
  const pages: ProjectPage[] = [];
  // One by one: Mermaid draws one note at a time.
  for (const note of source.notes) {
    await pause();
    pages.push(
      await drawNote(note, `${NOWHERE}/${source.folder}/${note.file}`).catch((error: unknown) => {
        throw new Error(`${note.file}: ${(error as Error).message}`);
      }),
    );
  }
  const { html, list } = await buildProjectExport({
    source,
    pages,
    loadImage: (path, room) => window.condash.readProjectImage(readmePath, path, room),
    pause,
  });
  return { html, sections: describeExportList(list) };
}

function drawNote(note: ProjectNoteSource, path: string): Promise<ProjectPage> {
  switch (categorise(path)) {
    case 'html-note':
      return drawHtmlNote(note, path);
    case 'mdx':
      return drawMdx(note, path);
    default:
      return drawMarkdown(note);
  }
}

async function drawMarkdown({ file, content }: ProjectNoteSource): Promise<ProjectPage> {
  const { title, markup, hasDiagrams, warnings } = pageFromMarkdown(content);
  const page: ProjectPage = { file, title, markup, ownStyles: [], warnings };
  if (!hasDiagrams) return page;
  // In a document of its own, so that no image is loaded.
  const parsed = new DOMParser().parseFromString(markup, 'text/html');
  const element = parsed.body.firstElementChild as HTMLElement;
  warnings.push(...(await drawDiagrams(element)));
  return { ...page, markup: element.outerHTML };
}

async function drawHtmlNote(
  { file, content }: ProjectNoteSource,
  path: string,
): Promise<ProjectPage> {
  const { title, issues, styles, page } = await openNote(path, content);
  const warnings = await drawDiagrams(page);
  for (const image of page.querySelectorAll('img, image')) {
    for (const attribute of image.attributes) {
      if (!attribute.value.startsWith(LOCAL_FILE)) continue;
      const target = decodeURIComponent(attribute.value.slice(LOCAL_FILE.length));
      attribute.value = relativeAddress(path, target);
    }
  }
  const errors = issues.filter(({ severity }) => severity === 'error').length;
  if (errors > 0) {
    warnings.push(`the check of this note finds ${errors} error(s): parts of it may be missing`);
  }
  const [, ...ownStyles] = styles;
  return {
    file,
    title,
    markup: page.outerHTML,
    ownStyles: ownStyles.map((style) => ({
      css: style.textContent ?? '',
      media: style.getAttribute('media'),
    })),
    warnings,
  };
}

/** @returns a warning when some of them stay as text */
async function drawDiagrams(page: HTMLElement): Promise<string[]> {
  await drawDiagramsForExport(page);
  forgetViewer(page);
  return warnOfUndrawnDiagrams(page);
}

/** The address of `target` as the note at `notePath` would write it. */
function relativeAddress(notePath: string, target: string): string {
  const from = notePath.split('/').slice(0, -1);
  const to = target.split('/');
  let shared = 0;
  while (shared < from.length && from[shared] === to[shared]) shared += 1;
  return [
    ...from.slice(shared).map(() => '..'),
    ...to.slice(shared).map((segment) => encodeURIComponent(segment)),
  ].join('/');
}
