#!/usr/bin/env node
// esbuild build for the CLI, in ES modules so that a command loads only its own
// code: esbuild cuts a piece at each `import()` of src/cli/ and src/main/.
//
//   dist-cli/condash.cjs   the file that the launchers name; loads the rest
//   dist-cli/cli.mjs       the first piece
//   dist-cli/*-<hash>.mjs  the other pieces
//
// The pieces stay beside condash.cjs: the code finds conception-template/ from
// `__dirname`, which is the folder of the piece it is in. No piece may import
// `electron` statically: it stays external, and loading the piece would fail
// outside the Electron runtime.
//
// `--outdir <folder>` builds elsewhere and touches neither dist-cli/ nor
// dist-notices/, for a test that runs while others read them.

import { execSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { addEsbuildFiles, saveBundledFiles } from './shared/bundled-files.mjs';
import { SHARED_EXTERNALS } from './shared/externals.mjs';
import { esbuildNoteExportAssets } from './shared/note-export-assets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

// The committed version is a placeholder 0.0.0 — the real version is the git
// tag, injected by CI via `npm pkg set version` before building. A source
// build would otherwise bake `condash 0.0.0` into the define below (making the
// runtime `?? 'dev'` fallback unreachable), so derive something useful from
// git instead, falling back to the literal 'dev' when git is unavailable.
function resolveCliVersion() {
  if (pkg.version !== '0.0.0') return pkg.version;
  try {
    const described = execSync('git describe --tags', {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    if (described) return described;
  } catch {
    // No git / no tags — fall through.
  }
  return 'dev';
}

const cliVersion = resolveCliVersion();

const watchMode = process.argv.includes('--watch');
const devMode = watchMode || process.argv.includes('--dev');

const outdirFlag = process.argv.indexOf('--outdir');
const isAppBuild = outdirFlag === -1;
const outdir = isAppBuild ? resolve(root, 'dist-cli') : resolve(process.argv[outdirFlag + 1]);
const launcherEntry = resolve(outdir, 'condash.cjs');
// The names of the pieces change with their content, so a former build would stay.
if (isAppBuild) rmSync(outdir, { recursive: true, force: true });

const { metafile } = await build({
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  splitting: true,
  entryPoints: { cli: resolve(root, 'src/cli/index.ts') },
  outdir,
  outExtension: { '.js': '.mjs' },
  external: SHARED_EXTERNALS,
  plugins: [esbuildNoteExportAssets()],
  sourcemap: devMode ? 'inline' : false,
  minify: !devMode,
  // What an ES module lacks and the bundled CommonJS packages and src/ use.
  banner: {
    js: [
      "import { createRequire as condashCreateRequire } from 'node:module';",
      'const require = condashCreateRequire(import.meta.url);',
      'const __dirname = import.meta.dirname;',
    ].join('\n'),
  },
  define: {
    'process.env.CONDASH_CLI_VERSION': JSON.stringify(cliVersion),
  },
  logLevel: 'info',
  absWorkingDir: root,
  metafile: true,
});
if (isAppBuild) {
  addEsbuildFiles(metafile);
  saveBundledFiles('cli');
}

writeFileSync(
  launcherEntry,
  `#!/usr/bin/env node
// condash CLI ${cliVersion} — built ${new Date().toISOString()}
import('./cli.mjs');
`,
);
chmodSync(launcherEntry, 0o755);

console.log(`[esbuild] cli built → ${launcherEntry}`);
