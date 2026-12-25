/** Made at build time by `scripts/shared/note-export-assets.mjs`. */
declare module 'virtual:note-export-assets' {
  /** The colours and font names, for light and dark. */
  export const tokenStyles: string;
  /** The shared stylesheet of notes, then the page around one note. */
  export const noteStyles: string;
  /** The page of a whole project: the list of notes, and one note at a time. */
  export const projectStyles: string;
  /** The app's `@font-face` rules, with the fonts inside. */
  export const fontStyles: string;
  /** Full-screen diagrams and copied answers, in one classic script. */
  export const pageScript: string;
  /** Its hash, as a content policy names it. */
  export const pageScriptHash: string;
}
