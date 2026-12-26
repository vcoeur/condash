/** Pieces of HTML that both exports write. */

/** Rules that a note brings, with the `media` of their `<style>`. */
export interface NoteStyle {
  css: string;
  media: string | null;
}

export function styleElement({ css, media }: NoteStyle): string {
  // A CSS escape: the browser reads the same rule, and the element goes on.
  return `<style${attribute('media', media)}>${css.replace(/<\/(?=style)/gi, '<\\/')}</style>`;
}

/** The attribute with a space before it, or nothing when it has no value. */
export function attribute(name: string, value: string | null): string {
  return value === null ? '' : ` ${name}="${escapeHtml(value)}"`;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
