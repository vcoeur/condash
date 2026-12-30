// The text of THIRD-PARTY-NOTICES.txt, from the files that are in the app.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const LICENCE_FILE = /^(licen[cs]e|copying|notice|third-?party-?(notice|licen[cs]e))/i;
const CODE_FILE = /\.([cm]?[jt]s|json|map)$/i;
const RULE = '-'.repeat(80);

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** In subfolders too: a package keeps there the licences of what it has copied. */
function licenceTexts(directory) {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(({ name }) => LICENCE_FILE.test(name) && !CODE_FILE.test(name))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !relative(directory, path).includes('node_modules'))
    .sort()
    .map((path) => readFileSync(path, 'utf8'));
}

/** `license` was once an object, and `licenses` a list. */
function licenceName({ license, licenses }) {
  const names = [license ?? licenses ?? []].flat().map((entry) => entry.type ?? entry);
  return names.join(' OR ').replace(/^\(([^()]*)\)$/, '$1');
}

function authorName({ author }) {
  return (author?.name ?? author ?? '').replace(/\s*[<(].*$/, '');
}

function readPackage(directory) {
  const manifest = readJson(join(directory, 'package.json'));
  return {
    name: manifest.name,
    version: manifest.version,
    licence: licenceName(manifest),
    author: authorName(manifest),
    texts: licenceTexts(directory),
  };
}

/** The directory of the package that holds a file, or undefined for our own code. */
function packageDirectory(path) {
  return path.match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
}

/** Finds a package as Node would from `directory`. */
function findInstalled(name, directory) {
  for (let current = directory; current !== dirname(current); current = dirname(current)) {
    const candidate = join(current, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
  }
  return undefined;
}

/** The libraries that a published file already contains, as its source map and the
 *  comments that esbuild leaves above each module name them. pnpm gives the version. */
function librariesInside(path) {
  const source = readFileSync(path, 'utf8');
  const origins = [...source.matchAll(/^\/\/ (\S*node_modules\/\S+)$/gm)].map((match) => match[1]);
  if (existsSync(`${path}.map`)) origins.push(...readJson(`${path}.map`).sources);
  const libraries = new Map();
  for (const origin of origins) {
    const name = origin?.match(/.*node_modules\/((?:@[^/]+\/)?[^/.][^/]*)\//)?.[1];
    if (!name) continue;
    const pnpmDirectory = origin.match(/\/\.pnpm\/([^/]+)\//)?.[1];
    const version = pnpmDirectory?.slice(name.length + 1).split(/[_(]/)[0];
    libraries.set(`${name}@${version}`, { name, version });
  }
  return [...libraries.values()];
}

/**
 * Describes each library of the app once per version: those that the bundles took, those
 * copied inside them, and all that these depend on. A library can hold the code of its
 * dependencies without a trace, so a name too many is better than a missing licence.
 *
 * @param {object} input
 * @param {string} input.root the repo
 * @param {string[]} input.files what the bundles contain, as paths from the repo
 * @param {string[]} input.installedModules packages shipped whole, with what is compiled in them
 * @param {string} input.licencesDirectory where `licences.json` and the texts that npm does not give are
 */
export function findLibraries({ root, files, installedModules, licencesDirectory }) {
  const added = readJson(join(licencesDirectory, 'licences.json'));
  const libraries = new Map();
  const problems = [];

  function add(library) {
    const key = `${library.name}@${library.version}`;
    if (!library.licence && library.texts.length === 0) {
      problems.push(`${key}${library.inside ? `, inside ${library.inside}` : ''}`);
    }
    if (!libraries.has(key) || !library.inside) libraries.set(key, library);
  }
  function readAdded({ texts = [], ...entry }) {
    return {
      ...entry,
      texts: texts.map((file) => readFileSync(join(licencesDirectory, file), 'utf8')),
    };
  }

  const visited = new Set();
  function addPackage(directory) {
    if (visited.has(directory)) return;
    visited.add(directory);
    const library = readPackage(directory);
    const isUnlicensed = !library.licence && library.texts.length === 0;
    const entry = isUnlicensed && added.packages[library.name];
    add(entry ? { ...library, ...readAdded(entry) } : library);
    addDependencies(directory);
  }
  function addDependencies(directory) {
    const { dependencies = {} } = readJson(join(directory, 'package.json'));
    for (const name of Object.keys(dependencies)) {
      const installed = findInstalled(name, directory);
      if (!installed) throw new Error(`${name} is not installed, and ${directory} depends on it`);
      addPackage(installed);
    }
  }

  for (const name of installedModules) addPackage(join(root, 'node_modules', name));
  const packages = new Map();
  for (const file of files) {
    const path = join(root, file).replaceAll('\\', '/');
    const directory = packageDirectory(path);
    if (directory) {
      packages.set(directory, [...(packages.get(directory) ?? []), path]);
    } else if (file.includes('/vendor/')) {
      const entry = added.files.find(({ start }) => file.startsWith(start));
      if (entry) add(readAdded(entry));
      else problems.push(file);
    }
  }
  for (const [directory, paths] of packages) {
    addPackage(directory);
    const container = readJson(join(directory, 'package.json'));
    const ranges = { ...container.devDependencies, ...container.dependencies };
    const copies = [...paths.flatMap(librariesInside), ...(added.copies[container.name] ?? [])];
    for (const { name, version } of copies) {
      if (name === container.name) continue;
      const installed = findInstalled(name, directory);
      const known = added.packages[name]
        ? readAdded(added.packages[name])
        : installed
          ? readPackage(installed)
          : { texts: [] };
      add({
        ...known,
        name,
        version: version ?? ranges[name] ?? '(version not given)',
        inside: `${container.name} ${container.version}`,
      });
      if (installed) addDependencies(installed);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `No licence found for:\n  ${problems.join('\n  ')}\n` +
        `Add each one to ${relative(root, join(licencesDirectory, 'licences.json'))}.`,
    );
  }
  return [...libraries.values()].sort(
    (a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'),
  );
}

function title({ name, version, licence, inside }) {
  return `${name} ${version}${licence ? ` (${licence})` : ''}${inside ? `, inside ${inside}` : ''}`;
}

/** Writes a text once, under the names of all the libraries that have it. */
export function formatNotices(libraries) {
  const sections = new Map();
  for (const library of libraries) {
    for (const text of library.texts) {
      const key = text.replace(/\s+/g, ' ').trim();
      const lines = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
      const section = sections.get(key) ?? { titles: [], text: lines.replace(/^\n+|\s+$/g, '') };
      section.titles.push(title(library));
      sections.set(key, section);
    }
  }
  const withoutText = libraries.filter(({ texts }) => texts.length === 0);
  const parts = [
    `condash contains the libraries and fonts listed here, ${libraries.length} with those that they depend on.\nThe text of each licence follows the list, under the names of the libraries that it covers.`,
    libraries.map(title).join('\n'),
    ...[...sections.values()].map(
      ({ titles, text }) => `${RULE}\n${titles.join('\n')}\n${RULE}\n\n${text}`,
    ),
  ];
  if (withoutText.length > 0) {
    const names = withoutText.map(
      (library) => title(library) + (library.author ? `, by ${library.author}` : ''),
    );
    parts.push(
      `${RULE}\nPublished with the name of a licence and without its text\n${RULE}\n\n${names.join('\n')}`,
    );
  }
  return `${parts.join('\n\n')}\n`;
}
