import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { findLibraries, formatNotices } from '../scripts/shared/notices.mjs';

const root = resolve(__dirname, '..');
const noticesFile = join(root, 'dist-notices/THIRD-PARTY-NOTICES.txt');
const bundleFolders = ['dist', 'dist-electron', 'dist-cli'].map((name) => join(root, name));
// CI builds first, so there a missing build is a failure.
const isBuilt = [noticesFile, ...bundleFolders].every((path) => existsSync(path));
const describeBuild = describe.skipIf(!isBuilt && !process.env.CI);
const builderRequire = createRequire(join(root, 'node_modules/electron-builder/package.json'));
const { getFileMatchers } = builderRequire('app-builder-lib/out/fileMatcher.js');

describeBuild('the notices of the last build', () => {
  let notices: string;
  let listed: Set<string>;
  let bundles: string[];

  beforeAll(() => {
    notices = readFileSync(noticesFile, 'utf8');
    listed = new Set(
      notices
        .split('\n---')[0]
        .split('\n')
        .map((line) => line.replace(/ (\(version not given\)|[\d^~]).*$/, '')),
    );
    bundles = bundleFolders
      .flatMap((folder) => readdirSync(folder, { recursive: true, withFileTypes: true }))
      .filter((entry) => /\.([cm]?js|css)$/.test(entry.name))
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));
  });

  // Found in the bundles themselves, not in what the bundlers say.
  it.each([
    ['mermaid', 'mermaidAPI'],
    ['cytoscape', 'cytoscape'],
    ['katex', 'KaTeX parse error'],
    ['dompurify', 'DOMPurify'],
    ['d3-transition', '__transition'],
    ['dayjs', '$isDayjsObject'],
    ['marked', 'marked(): input'],
    ['highlight.js', 'hljs-'],
    ['markdown-it', 'markdown-it'],
    ['@codemirror/view', 'cm-gutters'],
    ['@xterm/xterm', 'xterm-helper-textarea'],
    ['solid-js', '$DX_DELEGATE'],
    ['zod', 'ZodError'],
    ['yaml', 'YAMLParseError'],
    ['parse5', 'eof-in-element-that-can-contain-only-text'],
    ['chokidar', 'awaitWriteFinish'],
    ['simple-git', 'simple-git'],
    // Copied by their users into their own files on npm.
    ['chevrotain', 'chevrotain'],
    ['langium', 'langium'],
    ['js-yaml', 'YAMLException'],
    ['opentype.js', 'opentype'],
    ['sixel', 'sixel'],
    // The same, and only scripts/licences/licences.json tells.
    ['heap', 'pushpop'],
    ['lodash', '__lodash_hash_undefined__'],
    ['fmin', 'minErrorDelta'],
  ])('name %s', (library, mark) => {
    expect(
      bundles.some((text) => text.includes(mark)),
      `"${mark}" is in no bundle`,
    ).toBe(true);
    expect(listed).toContain(library);
  });

  it('name every font of the page', () => {
    const fonts = readdirSync(join(root, 'dist/assets')).filter((name) => /\.woff2?$/.test(name));
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) {
      const family = font.split('-latin')[0].replaceAll('-', ' ');
      expect([...listed].map((name) => name.toLowerCase())).toContain(`${family} (font)`);
    }
  });

  it('name every package that the bundlers took', () => {
    const files = ['electron', 'renderer', 'cli'].flatMap((name): string[] =>
      JSON.parse(readFileSync(join(root, `dist-notices/${name}.json`), 'utf8')),
    );
    const packages = files.flatMap(
      (file) => file.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1] ?? [],
    );
    expect(packages.length).toBeGreaterThan(0);
    expect([...new Set(packages)].filter((name) => !listed.has(name))).toEqual([]);
  });

  it('name what roughjs has copied into its bundle', () => {
    const { dependencies } = JSON.parse(
      readFileSync(join(root, 'node_modules/roughjs/package.json'), 'utf8'),
    );
    expect(Object.keys(dependencies)).toContain('hachure-fill');
    expect([...listed]).toEqual(expect.arrayContaining(Object.keys(dependencies)));
  });

  it('keep the texts of what is compiled into node-pty', () => {
    expect(notices).toContain('Christopher Jeffrey');
    expect(notices).toContain('Ryan Prichard');
    expect(notices).toContain('Node.js API collaborators');
  });

  it('name the author of heap, whose licence names nobody', () => {
    expect(notices).toMatch(/\nheap .*\n-+\n\nAuthor: Xueqiao Xu\n/);
  });
});

describe('packaging of the notices', () => {
  const config = parse(readFileSync(join(root, 'electron-builder.yml'), 'utf8'));

  it.each(['linux', 'mac', 'win'])('puts the file in the installed folder on %s', (platform) => {
    const matchers = getFileMatchers(config, 'extraFiles', '/installed', {
      defaultSrc: root,
      globalOutDir: join(root, 'release'),
      customBuildOptions: config[platform],
      macroExpander: (pattern: string) => pattern,
    });
    expect(
      matchers?.map(({ from, to }: { from: string; to: string }) => [from, to]),
    ).toContainEqual([noticesFile, resolve('/installed/THIRD-PARTY-NOTICES.txt')]);
  });

  it('writes the file at the end of every build', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(scripts['build:notices']).toBe('node scripts/build-notices.mjs');
    expect(scripts.build).toMatch(/&& npm run build:notices$/);
    expect(scripts.package).toMatch(/^npm run build && /);
  });
});

describe('finding the licences', () => {
  let repo: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'condash-notices-'));
    describeByHand({});
  });

  afterEach(() => rmSync(repo, { recursive: true }));

  function write(path: string, content: string | object) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(
      join(repo, path),
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  }
  function describeByHand(entries: object) {
    write('licences/licences.json', { files: [], copies: {}, packages: {}, ...entries });
  }
  function find(...files: string[]) {
    for (const file of files) if (!existsSync(join(repo, file))) write(file, '');
    return findLibraries({
      root: repo,
      files,
      installedModules: [],
      licencesDirectory: join(repo, 'licences'),
    });
  }

  it('lists two versions of a library, with a text that they share written once', () => {
    for (const [directory, version] of [
      ['node_modules/one', '1.0.0'],
      ['node_modules/two/node_modules/one', '2.0.0'],
    ]) {
      write(`${directory}/package.json`, { name: 'one', version, license: 'MIT' });
      write(`${directory}/LICENSE`, 'Permission is granted\n');
      write(`${directory}/NOTICE.txt`, `Notice of ${version}\n`);
    }
    const text = formatNotices(
      find(
        'node_modules/one/a.js',
        'node_modules/one/b.js',
        'node_modules/two/node_modules/one/a.js',
      ),
    );
    expect(text).toContain('one 1.0.0 (MIT)\none 2.0.0 (MIT)\n\n---');
    expect(text.match(/Permission is granted/g)).toHaveLength(1);
    expect(text).toContain('Notice of 1.0.0');
    expect(text).toContain('Notice of 2.0.0');
  });

  it('names the licence and the author of a library without a text', () => {
    write('node_modules/bare/package.json', {
      name: 'bare',
      version: '1.0.0',
      license: 'ISC',
      author: 'Ada <ada@example.org> (https://example.org)',
    });
    expect(formatNotices(find('node_modules/bare/a.js'))).toMatch(
      /\nbare 1\.0\.0 \(ISC\), by Ada\n$/,
    );
  });

  it('refuses a library with neither a text nor a licence name', () => {
    write('node_modules/unknown/package.json', { name: 'unknown', version: '1.0.0' });
    expect(() => find('node_modules/unknown/a.js')).toThrow('unknown@1.0.0');
    describeByHand({ packages: { unknown: { licence: 'MIT' } } });
    expect(formatNotices(find('node_modules/unknown/a.js'))).toContain('\nunknown 1.0.0 (MIT)\n');
  });

  it('refuses a vendored file that nothing describes', () => {
    expect(() => find('src/vendor/new-font.woff2')).toThrow('src/vendor/new-font.woff2');
  });

  it('finds the libraries that a published file contains', () => {
    write('node_modules/big/package.json', {
      name: 'big',
      version: '1.0.0',
      license: 'MIT',
      devDependencies: { mapped: '^3.0.0' },
    });
    write(
      'node_modules/big/dist.js',
      '// ../node_modules/.pnpm/@scope+inner@4.5.6_peer@1.0.0/node_modules/@scope/inner/index.js\n',
    );
    write('node_modules/big/dist.js.map', {
      sources: ['../src/own.ts', '../node_modules/mapped/index.js'],
    });
    expect(() => find('node_modules/big/dist.js')).toThrow('@scope/inner@4.5.6, inside big 1.0.0');
    describeByHand({
      packages: { '@scope/inner': { licence: 'MIT' }, mapped: { licence: 'ISC' } },
    });
    const text = formatNotices(find('node_modules/big/dist.js'));
    expect(text).toContain('@scope/inner 4.5.6 (MIT), inside big 1.0.0');
    expect(text).toContain('mapped ^3.0.0 (ISC), inside big 1.0.0');
  });

  it('lists all that a library depends on, as Node finds it', () => {
    for (const [directory, version, dependencies] of [
      ['node_modules/top', '1.0.0', { middle: '^1.0.0' }],
      ['node_modules/middle', '1.0.0', { deep: '^2.0.0', top: '^1.0.0' }],
      ['node_modules/middle/node_modules/deep', '2.0.0', {}],
      ['node_modules/deep', '1.0.0', {}],
    ] as const) {
      const name = directory.split('/').at(-1);
      write(`${directory}/package.json`, { name, version, license: 'MIT', dependencies });
      write(`${directory}/LICENSE`, `Copyright of ${name} ${version}`);
    }
    const text = formatNotices(find('node_modules/top/a.js'));
    expect(text).toContain('\n\ndeep 2.0.0 (MIT)\nmiddle 1.0.0 (MIT)\ntop 1.0.0 (MIT)\n\n---');
    expect(text).toContain('Copyright of deep 2.0.0');
  });

  it('refuses a dependency that is not installed', () => {
    write('node_modules/top/package.json', {
      name: 'top',
      version: '1.0.0',
      license: 'MIT',
      dependencies: { gone: '^1.0.0' },
    });
    expect(() => find('node_modules/top/a.js')).toThrow('gone is not installed');
  });

  it('lists the copies that only licences.json names', () => {
    write('node_modules/big/package.json', {
      name: 'big',
      version: '1.0.0',
      license: 'MIT',
      devDependencies: { ranged: '^3.0.0' },
    });
    const copies = { big: [{ name: 'ranged' }, { name: 'patched', version: '0.0.4' }] };
    describeByHand({ copies });
    expect(() => find('node_modules/big/a.js')).toThrow('patched@0.0.4, inside big 1.0.0');
    describeByHand({
      copies,
      packages: { ranged: { licence: 'ISC' }, patched: { licence: 'MIT' } },
    });
    const text = formatNotices(find('node_modules/big/a.js'));
    expect(text).toContain('ranged ^3.0.0 (ISC), inside big 1.0.0');
    expect(text).toContain('patched 0.0.4 (MIT), inside big 1.0.0');
  });

  it('reads the licences in the subfolders of a package, not those of its own packages', () => {
    write('node_modules/one/package.json', { name: 'one', version: '1.0.0', license: 'MIT' });
    write('node_modules/one/dist/LICENSES.txt', 'Licence of a copy');
    write('node_modules/one/node_modules/two/LICENSE', 'Licence of two');
    const text = formatNotices(find('node_modules/one/a.js'));
    expect(text).toContain('Licence of a copy');
    expect(text).not.toContain('Licence of two');
  });
});
