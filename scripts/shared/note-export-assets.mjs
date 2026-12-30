// What every exported file carries: its styles, its fonts and its one script, as
// strings. Vite, esbuild and Vitest serve them as one virtual module, so the app
// and the CLI write the same file.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync, transformSync } from 'esbuild';
import { addBundledFiles, addEsbuildFiles } from './bundled-files.mjs';

const MODULE_ID = 'virtual:note-export-assets';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP_CSS = resolve(root, 'src/renderer/styles.css');
const STYLES = {
  tokenStyles: ['src/shared/html-note/export/tokens.css'],
  noteStyles: [
    'src/renderer/html-note-modal-parts/note.css',
    'src/shared/html-note/export/page.css',
  ],
  projectStyles: ['src/shared/html-note/export/project.css'],
};
const PAGE_SCRIPT = resolve(root, 'src/renderer/html-note-export/page-script.ts');

/** The first browsers with light-dark(), which the colours need anyway. */
const BROWSERS = ['chrome123', 'firefox120', 'safari17.5'];

function minifyCss(css) {
  // Without a target, or esbuild would write light-dark() in another way.
  return transformSync(css, { loader: 'css', minify: true }).code.trim();
}

/** The app's @font-face rules, with the font files inside. */
function readFonts() {
  const rules = readFileSync(APP_CSS, 'utf8').match(/@font-face\s*\{[^}]*\}/g) ?? [];
  if (rules.length === 0) throw new Error('styles.css has no @font-face rule');
  const embedded = rules.map((rule) =>
    rule.replace(/url\('([^']+)'\)/, (_, path) => {
      const fontPath = resolve(dirname(APP_CSS), path);
      const font = readFileSync(fontPath);
      addBundledFiles([fontPath]);
      return `url(data:font/woff2;base64,${font.toString('base64')})`;
    }),
  );
  return minifyCss(embedded.join('\n'));
}

function readStyles(paths) {
  return paths.map((path) => minifyCss(readFileSync(resolve(root, path), 'utf8'))).join('\n');
}

function buildPageScript() {
  const { outputFiles, metafile } = buildSync({
    entryPoints: [PAGE_SCRIPT],
    bundle: true,
    write: false,
    metafile: true,
    absWorkingDir: root,
    minify: true,
    format: 'iife',
    target: BROWSERS,
    legalComments: 'none',
    alias: { '@shared': resolve(root, 'src/shared') },
  });
  addEsbuildFiles(metafile);
  const script = outputFiles[0].text.trim();
  if (/<\/script|<!--/i.test(script)) throw new Error('the page script would end its own element');
  return script;
}

function moduleSource() {
  const pageScript = buildPageScript();
  const assets = {
    ...Object.fromEntries(Object.entries(STYLES).map(([name, paths]) => [name, readStyles(paths)])),
    fontStyles: readFonts(),
    pageScript,
    pageScriptHash: `sha256-${createHash('sha256').update(pageScript).digest('base64')}`,
  };
  return Object.entries(assets)
    .map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`)
    .join('\n');
}

/** @returns {import('vite').Plugin} */
export function viteNoteExportAssets() {
  return {
    name: 'note-export-assets',
    resolveId: (id) => (id === MODULE_ID ? `\0${MODULE_ID}` : undefined),
    load(id) {
      if (id !== `\0${MODULE_ID}`) return undefined;
      const styles = Object.values(STYLES).flat();
      for (const path of [...styles, PAGE_SCRIPT, APP_CSS]) this.addWatchFile(resolve(root, path));
      return moduleSource();
    },
  };
}

/** @returns {import('esbuild').Plugin} */
export function esbuildNoteExportAssets() {
  return {
    name: 'note-export-assets',
    setup(build) {
      build.onResolve({ filter: new RegExp(`^${MODULE_ID}$`) }, ({ path }) => ({
        path,
        namespace: 'note-export-assets',
      }));
      build.onLoad({ filter: /.*/, namespace: 'note-export-assets' }, () => ({
        contents: moduleSource(),
        loader: 'js',
      }));
    },
  };
}
