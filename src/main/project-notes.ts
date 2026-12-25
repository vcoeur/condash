import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { categorise, isHtmlNote } from '../shared/file-category';

export interface ProjectNote {
  /** Path from the item folder, such as `notes/01-design.md`. */
  relPath: string;
  /** The file as written, or what a reader sees of an HTML visual note, one line for each block. */
  content: string;
  isHtml: boolean;
}

/**
 * Read the notes of a project item: Markdown, MDX and HTML visual notes placed
 * directly in its `notes/` folder.
 *
 * @param itemDir absolute path of the item
 * @returns the notes by file name; none when the folder does not exist
 */
export async function readProjectNotes(itemDir: string): Promise<ProjectNote[]> {
  const notes: ProjectNote[] = [];
  for (const name of await listNoteNames(itemDir)) {
    const isHtml = isHtmlNote(name);
    const source = await fs.readFile(join(itemDir, 'notes', name), 'utf8');
    const content = isHtml ? await visibleText(source) : source;
    notes.push({ relPath: `notes/${name}`, content, isHtml });
  }
  return notes;
}

/** File names of the notes placed directly in the `notes/` folder of an item, sorted. */
export async function listNoteNames(itemDir: string): Promise<string[]> {
  try {
    const names = await fs.readdir(join(itemDir, 'notes'));
    return names
      .filter((name) => ['markdown', 'mdx', 'html-note'].includes(categorise(name)))
      .sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

/** Its table of entities is large, so it loads with the first HTML note only. */
async function visibleText(source: string): Promise<string> {
  const { htmlNoteText } = await import('./search/html-note-text');
  return htmlNoteText(source);
}
