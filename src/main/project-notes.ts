import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { categorise } from '../shared/file-category';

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
  const notesDir = join(itemDir, 'notes');
  let names: string[];
  try {
    names = await fs.readdir(notesDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const notes: ProjectNote[] = [];
  for (const name of names.sort()) {
    const category = categorise(name);
    if (!['markdown', 'mdx', 'html-note'].includes(category)) continue;
    const isHtml = category === 'html-note';
    const source = await fs.readFile(join(notesDir, name), 'utf8');
    const content = isHtml ? await visibleText(source) : source;
    notes.push({ relPath: `notes/${name}`, content, isHtml });
  }
  return notes;
}

/** Its table of entities is large, so it loads with the first HTML note only. */
async function visibleText(source: string): Promise<string> {
  const { htmlNoteText } = await import('./search/html-note-text');
  return htmlNoteText(source);
}
