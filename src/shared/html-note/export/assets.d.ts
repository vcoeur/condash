/** Made at build time by `scripts/shared/note-export-assets.mjs`. */
declare module 'virtual:note-export-assets' {
  /** Colours, the shared stylesheet of notes, then the page around the note. */
  export const pageStyles: string;
  /** The app's `@font-face` rules, with the fonts inside. */
  export const fontStyles: string;
  /** Full-screen diagrams and copied answers, in one classic script. */
  export const pageScript: string;
  /** Its hash, as a content policy names it. */
  export const pageScriptHash: string;
}
