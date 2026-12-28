import type { RawConfig } from './data';

/** What Settings holds of a file it has read. */
export interface ReadyFile {
  status: 'ready';
  path?: string;
  text: string;
  config: RawConfig;
}

/** What Settings knows of a file. Only a ready one is edited, merged or written: without its
 *  content, a draft would replace everything the file holds. */
export type FileState = { status: 'reading' } | ReadyFile | { status: 'unreadable'; error: string };

/** The state of a file that holds `text`; empty when there is no file yet.
 *
 * @throws SyntaxError when the text is not valid JSON. */
export function readyFile(text: string, path?: string): ReadyFile {
  return { status: 'ready', path, text, config: text ? (JSON.parse(text) as RawConfig) : {} };
}
