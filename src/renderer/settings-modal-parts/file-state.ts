import { parseJson } from '@shared/parse-json';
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
 * @throws Error when the text is not a JSON object. */
export function readyFile(text: string, path?: string): ReadyFile {
  const config: unknown = text ? parseJson(text) : {};
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('it is not a JSON object');
  }
  return { status: 'ready', path, text, config: config as RawConfig };
}
