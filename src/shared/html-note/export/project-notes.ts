/** What both exporters of a project read and prepare. */
import type { NoteStyle } from './html';
import { frontMatterTitle, pageFromMarkdown, pageFromText } from './from-markdown';
import { pageFromSource } from './from-source';
import type { NoteImage } from './limits';

/** A project as it is on the disk at one moment. Nothing in it comes from `local/`. */
export interface ProjectSource {
  /** Folder of the project, from the conception: `projects/2026-01/2026-01-31-example`. */
  folder: string;
  /** The README, then the notes by file name. */
  notes: ProjectNoteSource[];
  leftOut: LeftOutNote[];
  /** Every other file, by its path from the project folder. */
  files: string[];
}

export interface ProjectNoteSource {
  /** Path from the project folder, such as `notes/01-design.md`. */
  file: string;
  content: string;
  isUtf8: boolean;
}

/** A note that the export does not hold, and why. */
export interface LeftOutNote {
  file: string;
  reason: string;
}

/** `local`: in a `local/` folder, which an export never reads. */
export type ProjectImage =
  | { data: string; isOutside: boolean }
  | { problem: Extract<NoteImage, { problem: string }>['problem'] | 'local' };

/** A note ready for the export. */
export interface ProjectPage {
  file: string;
  title: string | null;
  /** One element with the whole note in it. Addresses are relative to the note. */
  markup: string;
  ownStyles: readonly NoteStyle[];
  /** The page brings all of its styles, and must not get those of the notes. */
  hasAllStyles?: boolean;
  /** What the reader of the file will miss. */
  warnings: string[];
}

export const MERMAID_AS_TEXT =
  'Mermaid diagrams are left as text: export from the app to draw them';
const MDX_AS_TEXT = 'shown as its source text: export from the app to draw it';

/**
 * Prepare a note without a browser.
 *
 * @param title of an HTML note, from its check, which must have found no error
 */
export function pageWithoutBrowser(note: ProjectNoteSource, title: string | null): ProjectPage {
  const { file, content } = note;
  if (/\.mdx$/i.test(file)) return textPage(note, MDX_AS_TEXT);
  if (/\.note\.html$/i.test(file)) {
    const { markup, ownStyles, diagramLines } = pageFromSource(content);
    const warnings = diagramLines.length > 0 ? [MERMAID_AS_TEXT] : [];
    return { file, title, markup, ownStyles, warnings };
  }
  const page = pageFromMarkdown(content);
  return {
    file,
    title: page.title,
    markup: page.markup,
    ownStyles: [],
    warnings: [...page.warnings, ...(page.hasDiagrams ? [MERMAID_AS_TEXT] : [])],
  };
}

/** A note shown as its source, with the reason. */
export function textPage({ file, content }: ProjectNoteSource, reason: string): ProjectPage {
  const title = frontMatterTitle(content);
  return { file, title, markup: pageFromText(content), ownStyles: [], warnings: [reason] };
}
