// The files that esbuild and Vite really copied into the app. Each build saves its
// list in dist-notices/, and scripts/build-notices.mjs finds the libraries in them.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const NOTICES_DIR = join(root, 'dist-notices');

const bundledFiles = new Set();

/** @param {string[]} paths absolute paths */
export function addBundledFiles(paths) {
  for (const path of paths) bundledFiles.add(relative(root, path).replaceAll('\\', '/'));
}

/** Leaves out what esbuild read and then dropped. Its paths start from the repo. */
export function addEsbuildFiles({ outputs }) {
  for (const { inputs } of Object.values(outputs)) {
    const kept = Object.entries(inputs).filter(([, { bytesInOutput }]) => bytesInOutput > 0);
    addBundledFiles(kept.map(([path]) => resolve(root, path)));
  }
}

export function saveBundledFiles(bundleName) {
  mkdirSync(NOTICES_DIR, { recursive: true });
  const list = JSON.stringify([...bundledFiles].sort(), null, 2);
  writeFileSync(join(NOTICES_DIR, `${bundleName}.json`), `${list}\n`);
}

/** For the page and for its workers, which Vite builds apart and first: the last
 *  save has the files of both.
 *  @returns {import('vite').Plugin} */
export function viteBundledFiles() {
  let pageRoot;
  return {
    name: 'bundled-files',
    apply: 'build',
    configResolved(config) {
      pageRoot = config.root;
    },
    generateBundle(_options, bundle) {
      // Rollup sees a stylesheet as an empty module, and its imports as watched files.
      const ids = [...this.getModuleIds(), ...this.getWatchFiles()].filter((id) =>
        /\.css(\?|$)/.test(id),
      );
      for (const output of Object.values(bundle)) {
        if (output.type === 'asset') {
          ids.push(...output.originalFileNames.map((name) => resolve(pageRoot, name)));
          continue;
        }
        for (const [id, { renderedLength }] of Object.entries(output.modules)) {
          if (renderedLength > 0) ids.push(id);
        }
      }
      const paths = ids.map((id) => id.replace(/^\0/, '').replace(/\?.*$/, ''));
      addBundledFiles(paths.filter((path) => isAbsolute(path)));
      saveBundledFiles('renderer');
    },
  };
}
