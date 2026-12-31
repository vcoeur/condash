import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTerminalDocument, terminalDocumentPath } from '../shared/terminal-document-uri';
import type { TerminalDocument } from '../shared/types';
import { locatePath, requirePathUnder } from './path-bounds';

const NOT_A_DOCUMENT = 'Terminal document link must resolve to a Markdown file or a visual note';

/** Instructions and what is compiled from them: an edit of a compiled copy is lost at
 *  the next launch. Tested on a path relative to the conception. */
const AGENT_FILES = /^(?:(?:AGENTS|CLAUDE)\.md$|\.[^\\/]+[\\/])/;

/** Keeps ordinary text to a few seconds of drawing. It promises nothing for other
 *  text: what matters there is how the document is made, not its size. */
export const MAX_OUTSIDE_DOCUMENT_BYTES = 2 * 1024 * 1024;

/**
 * Resolve a link from the folder of its terminal. A document of the conception is
 * read and written later, through the bounded note verbs. One outside of it is read
 * here, once: its path opens nothing afterwards, so no access outlives the click.
 */
export async function resolveTerminalDocument(
  uri: string,
  cwd: string,
  conceptionPath: string,
): Promise<TerminalDocument> {
  const pathname = terminalDocumentPath(uri);
  if (pathname === null) throw new Error('Not a local Markdown or visual note link');
  const nativePath = /^file:/i.test(uri) ? fileURLToPath(uri) : pathname;
  const requested = resolve(cwd, nativePath);
  if ((await locatePath(requested, conceptionPath)) === 'outside') {
    return readOutsideDocument(requested);
  }
  const real = await requirePathUnder(requested, conceptionPath);
  if (!isTerminalDocument(real) || !(await stat(real)).isFile()) throw new Error(NOT_A_DOCUMENT);
  const inConception = relative(await realpath(conceptionPath), real);
  return AGENT_FILES.test(inConception) ? { path: real, readOnly: true } : { path: real };
}

async function readOutsideDocument(requested: string): Promise<TerminalDocument> {
  const path = await realpath(requested);
  // Before opening: a device may act on being opened.
  if (!isTerminalDocument(path) || !(await stat(path)).isFile()) throw new Error(NOT_A_DOCUMENT);
  // What was checked may have been replaced: follow no link, wait for no pipe. Windows
  // has neither flag.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const file = await open(path, flags);
  try {
    if (!(await file.stat()).isFile()) throw new Error(NOT_A_DOCUMENT);
    const chunks: Buffer[] = [];
    // One byte over the limit tells, whatever size the file claims or grows to.
    const stream = file.createReadStream({ end: MAX_OUTSIDE_DOCUMENT_BYTES, autoClose: false });
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const content = Buffer.concat(chunks);
    if (content.length > MAX_OUTSIDE_DOCUMENT_BYTES) {
      throw new Error(`The document is larger than 2 MB: ${path}`);
    }
    return { path, outsideText: content.toString('utf8') };
  } finally {
    await file.close();
  }
}
