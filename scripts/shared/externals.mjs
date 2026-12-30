// Modules kept external to every esbuild bundle (main + preload + CLI): esbuild
// does not inline them, so the runtime resolves them when the bundle loads.
// Everything else is inlined, here or by Vite for the renderer.

/** Provided by the Electron runtime, never installed with the app. The CLI guards
 *  its use of `electron`, which plain Node cannot load. */
const ELECTRON_MODULES = ['electron', 'original-fs'];

/** Loaded from `node_modules` by the installed app: native modules, whose `.node`
 *  files must be on disk so that `electron-rebuild` can match them to the Electron
 *  ABI. electron-builder installs what `dependencies` lists, so these are the only
 *  packages allowed there (tests/package-dependencies.test.ts). */
export const INSTALLED_MODULES = ['node-pty'];

export const SHARED_EXTERNALS = [...ELECTRON_MODULES, ...INSTALLED_MODULES];
