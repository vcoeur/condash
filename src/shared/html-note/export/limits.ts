/** How much an export may hold, and what each part of condash says about it. */

/**
 * Most characters of an exported file. Its images are in it, a third larger than their files.
 * parse5 takes about 50 times their size in memory: far above this, Node runs out of heap.
 */
export const MAX_EXPORT_CHARACTERS = 30_000_000;

/** An image to embed, as a `data:` address, or why there is none. */
export type NoteImage = { data: string } | { problem: 'missing' | 'too-large' };

/** The export would exceed `MAX_EXPORT_CHARACTERS`. */
export class ExportTooHeavyError extends Error {
  constructor(what: 'note' | 'project' = 'note') {
    super(`the file would be larger than 30 MB: the images of the ${what} are too heavy`);
  }
}
