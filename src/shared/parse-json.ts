/**
 * `JSON.parse` for a text that can hold a secret, which its own errors quote.
 *
 * @param text The JSON text.
 * @param file What the error names, when nothing around it does.
 * @throws Error that gives the place of the mistake when it is known, and no text.
 */
export function parseJson(text: string, file?: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    // An editor hides it, so the place alone would show nothing wrong.
    const mark = text.startsWith('\uFEFF') ? ' (the file starts with a byte order mark)' : '';
    const place = /\((line \d+ column \d+)\)$/.exec((err as Error).message)?.[1];
    throw new Error(`${file ? `${file}: ` : ''}invalid JSON${place ? `, ${place}` : ''}${mark}`);
  }
}
