#!/usr/bin/env node
// Writes dist-notices/THIRD-PARTY-NOTICES.txt, which electron-builder puts in the
// installed folder: the licence of every library whose code is in the app. The
// bundles hold that code without its licence files. Runs after the three builds,
// which save the lists of files that this script reads.
//
// npm gives most of the texts. scripts/licences/ holds the others: those of the fonts
// in src/renderer/vendor/, and of the libraries that a package on npm has copied
// into its own files. The script fails for a library with no text and no licence name.
// It finds a copy by the source map or the comments of its container, or else by the
// `dependencies` of this one; `copies` in licences.json names those that neither shows.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTICES_DIR } from './shared/bundled-files.mjs';
import { INSTALLED_MODULES } from './shared/externals.mjs';
import { findLibraries, formatNotices } from './shared/notices.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(NOTICES_DIR, 'THIRD-PARTY-NOTICES.txt');

const files = ['electron', 'renderer', 'cli'].flatMap((bundleName) =>
  JSON.parse(readFileSync(join(NOTICES_DIR, `${bundleName}.json`), 'utf8')),
);
const libraries = findLibraries({
  root,
  files: [...new Set(files)],
  installedModules: INSTALLED_MODULES,
  licencesDirectory: join(root, 'scripts/licences'),
});
writeFileSync(outfile, formatNotices(libraries));
console.log(`[notices] ${libraries.length} libraries → ${outfile}`);
