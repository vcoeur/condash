/**
 * One note as one HTML file, which works offline and names no other file. The
 * app and the CLI both prepare the page their own way, then build it here: no
 * DOM and no Node in this folder.
 */
import {
  fontStyles,
  noteStyles,
  pageScript,
  pageScriptHash,
  tokenStyles,
} from 'virtual:note-export-assets';
import { cleanMarkup, type ExportedQuestion, type LoadImage } from './clean-markup';
import { attribute, escapeHtml, styleElement, type NoteStyle } from './html';
import { ExportTooHeavyError, MAX_EXPORT_CHARACTERS } from './limits';

export interface NoteExport {
  /** File name of the note, without its folder. */
  file: string;
  /** Title of the note, or its file name when it has none. */
  title: string;
  /** The `.html-note` element, with everything in it. */
  markup: string;
  ownStyles: readonly NoteStyle[];
  loadImage: LoadImage;
}

/** What the page script knows of the note. */
export interface ExportedNote {
  file: string;
  title: string;
  questions: ExportedQuestion[];
}

const CONTENT_POLICY = [
  "default-src 'none'",
  'img-src data:',
  'font-src data:',
  "style-src 'unsafe-inline'",
  `script-src '${pageScriptHash}'`,
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/**
 * Build the file.
 *
 * @param maxCharacters most characters of the document
 * @returns the whole document
 * @throws when the markup has no form that every browser reads alike, or when
 *   the document would be too large
 */
export async function buildNoteExport(
  note: NoteExport,
  maxCharacters = MAX_EXPORT_CHARACTERS,
): Promise<string> {
  const { markup, lang, questions } = await cleanMarkup(note.markup, note.loadImage, {
    maxCharacters,
  });
  const exported: ExportedNote = { file: note.file, title: note.title, questions };
  const html = [
    '<!DOCTYPE html>',
    `<html${attribute('lang', lang)}>`,
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy"${attribute('content', CONTENT_POLICY)}>`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(note.title)}</title>`,
    styleElement({ css: `${tokenStyles}\n${noteStyles}`, media: null }),
    ...note.ownStyles.map(styleElement),
    '</head>',
    '<body>',
    markup,
    `<script${attribute('data-note', JSON.stringify(exported))}>${pageScript}</script>`,
    // Last, so that the page shows before all of the fonts are read.
    styleElement({ css: fontStyles, media: null }),
    '</body>',
    '</html>',
    '',
  ].join('\n');
  if (html.length > maxCharacters) throw new ExportTooHeavyError();
  return html;
}
