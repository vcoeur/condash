/**
 * The index keeps one lowercased text per file and reads the hits again for their
 * snippets. The answers must be those of a search that holds every original text,
 * which `expectedResults` computes, from the index and from the disk scan alike.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { toPosix } from '../../shared/path';
import type { SearchHighlight, SearchHit, SearchResults } from '../../shared/types';
import { usedMemory } from '../used-memory';
import { htmlNoteText } from './html-note-text';
import { search, searchProjectReadmes } from './index';
import { clearSearchIndex, rebuildSearchIndex, searchIndex } from './index-cache';
import { toLowerCaseSameLength } from './lowercase';
import { extractFirstHeadingOrLine } from './match';
import { parseQuery } from './query';
import { buildRegions } from './regions';
import { scoreOccurrences, type ScorerOccurrence } from './scorer';
import { buildSnippets } from './snippets';

const ALPHA = 'projects/2026-07/2026-07-01-alpha';
const BETA = 'projects/2026-07/2026-07-02-beta';
const filler = (count: number): string => 'Über naïve façade 🎉 text. '.repeat(count);

const FILES: Record<string, string> = {
  [`${ALPHA}/README.md`]:
    '# Alpha Écran\n\n**Status**: now\n**Apps**: `#needle`\n\n## Goal\n\n' +
    `${filler(20)}The needle is in the hay stack.\n\n### Needle again\n\n${filler(9)}needle\n`,
  [`${ALPHA}/notes/01-needle-in-path.md`]: '# Only the path\n\nNothing else.\n',
  [`${ALPHA}/notes/02-empty.md`]: '',
  [`${ALPHA}/notes/03-look.note.html`]:
    '<!doctype html><title>Look at the needle</title><style>.haystack {}</style>' +
    `<h2>Part &amp; needle</h2><p class="hidden">${filler(12)}hay&nbsp;<b>stack</b> É</p>`,
  [`${BETA}/README.md`]:
    '---\r\ntitle: needle\r\nstatus: now\r\n---\r\n\r\n# Beta project with a long title\r\n\r\n' +
    `Body with a NEEDLE\r\nand hay\r\n\r\n## Écran 🎉\r\n\r\n${filler(15)}hay stack\r\n`,
  'knowledge/dotted.md': `${'İ'.repeat(40)} 🎉\n# İstanbul needle\n\n${'İ '.repeat(80)}ISTANBUL hay\n`,
  'knowledge/no-heading.md': `\uFEFFplain needle line\n${filler(4)}\n    needle, hay\n`,
  'knowledge/topics/other.md': '# Other\n\nemoji 🎉🎉 and 日本語 needles\n',
  'resources/list.txt': 'hay\nneedle\nstack\n',
  '.agents/skills/tool/SKILL.md': '---\nname: tool\n---\n\n# Tool\n\n"hay stack" of `needle`s\n',
};
for (let index = 0; index < 130; index += 1) {
  FILES[`knowledge/many/${String(index).padStart(3, '0')}.md`] =
    `# Many ${index}\n\n${'crowd '.repeat(1 + (index % 7))}\n`;
}

const QUERIES = [
  ...['needle', 'NEEDLE hay', 'hay needle', '"hay stack"', '"hay stack" needle', 'needle needle'],
  ...['écran', '🎉', '日本語', 'istanbul', 'İstanbul', 'i', 'e', 'crowd', 'crowd many', '#'],
  ...['needle-in-path', '2026-07', 'readme alpha', 'look', 'haystack', 'hidden', '&', 'absent'],
  ...['needle absent', 'title', '**', 'long title'],
];

const sourceOf = (relPath: string): SearchHit['source'] => {
  if (relPath.startsWith('projects/')) return 'project';
  if (relPath.startsWith('knowledge/')) return 'knowledge';
  return relPath.startsWith('resources/') ? 'resources' : 'skills';
};
const modifiedAt = (relPath: string): number => 1_780_000_000 + (relPath.length % 5);

function placesOf(value: string, text: string): number[] {
  const places: number[] = [];
  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) {
    places.push(at);
  }
  return places;
}

function expectedResults(root: string, query: string): SearchResults {
  const terms = parseQuery(query);
  const matched: { hit: SearchHit; mtimeMs: number }[] = [];
  const titleOf = (relPath: string, text: string): string =>
    extractFirstHeadingOrLine(text) ?? relPath;
  for (const [relPath, content] of Object.entries(FILES)) {
    const text = relPath.endsWith('.html') ? htmlNoteText(content) : content;
    const source = sourceOf(relPath);
    const regions = buildRegions(text, source);
    const occurrences: ScorerOccurrence[] = [];
    const pathMatches: SearchHighlight[] = [];
    for (const { value, index: tokenIndex } of terms) {
      for (const offset of placesOf(value, toLowerCaseSameLength(text))) {
        occurrences.push({ tokenIndex, offset, region: regions.regionAt(offset) });
      }
      for (const start of placesOf(value, relPath.toLowerCase())) {
        occurrences.push({ tokenIndex, offset: start, region: 'path' });
        pathMatches.push({ tokenIndex, start, length: value.length });
      }
    }
    if (terms.some((term) => !occurrences.some((found) => found.tokenIndex === term.index))) {
      continue;
    }
    const project = source === 'project' ? relPath.split('/').slice(0, 3).join('/') : undefined;
    matched.push({
      mtimeMs: modifiedAt(relPath) * 1000,
      hit: {
        path: toPosix(join(root, relPath)),
        relPath,
        title: titleOf(relPath, text),
        source,
        score: scoreOccurrences(occurrences, terms),
        matchCount: occurrences.length,
        snippets: buildSnippets(text, terms, regions),
        pathMatches: pathMatches.length > 0 ? pathMatches : undefined,
        projectPath: project && toPosix(join(root, project)),
        projectTitle: project && titleOf(project, FILES[`${project}/README.md`]),
      },
    });
  }
  matched.sort(
    (a, b) =>
      b.hit.score - a.hit.score || b.mtimeMs - a.mtimeMs || a.hit.path.localeCompare(b.hit.path),
  );
  return {
    hits: matched.slice(0, 100).map(({ hit }) => hit),
    terms,
    totalBeforeCap: matched.length,
    truncated: matched.length > 100,
  };
}

describe('search', () => {
  let root: string;
  const write = async (relPath: string, content: string): Promise<void> => {
    const path = join(root, relPath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    await utimes(path, modifiedAt(relPath), modifiedAt(relPath));
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'condash-search-'));
    clearSearchIndex();
  });
  afterEach(async () => {
    clearSearchIndex();
    await rm(root, { recursive: true, force: true });
  });

  it.each(['the index', 'the disk'])(
    'answers from %s as if it held every original text',
    async (from) => {
      for (const [relPath, content] of Object.entries(FILES)) await write(relPath, content);
      if (from === 'the index') await rebuildSearchIndex(root);
      expect(searchIndex(root, parseQuery('needle'), () => true) !== null).toBe(
        from === 'the index',
      );
      let hitCount = 0;
      for (const query of QUERIES) {
        const expected = expectedResults(root, query);
        expect(await search(root, query), query).toEqual(expected);
        hitCount += expected.hits.length;
      }
      expect(hitCount).toBeGreaterThan(200);
      expect(expectedResults(root, 'crowd').totalBeforeCap).toBe(130);
    },
  );

  // Searching bytes for such a text ends the process: a failure here is a lost worker.
  it.each(['the index', 'the disk'])('answers from %s to half of an emoji', async (from) => {
    await write(`${ALPHA}/README.md`, '# Alpha 🎉\n\nneedle\n');
    await write('knowledge/party.md', '# Party 🎉\n\nneedle\n');
    if (from === 'the index') await rebuildSearchIndex(root);
    for (const half of [
      '\ud83c',
      '\udf89',
      '"\ud83c"',
      'needle \ud83c',
      '"needle \udf89',
      'a\ud83cb',
    ]) {
      expect((await search(root, half)).hits, JSON.stringify(half)).toEqual([]);
      expect(await searchProjectReadmes(root, half), JSON.stringify(half)).toEqual([]);
    }
    expect((await search(root, '🎉')).hits).toHaveLength(2);
    expect(await searchProjectReadmes(root, '🎉')).toHaveLength(1);
  });

  it('quotes a file that changed since it was indexed as it is now, or not at all', async () => {
    await write('knowledge/moved.md', '# Moved\n\nneedle\n');
    await write('knowledge/without.md', '# Without\n\nneedle\n');
    await write('knowledge/gone.md', '# Gone\n\nneedle\n');
    await rebuildSearchIndex(root);
    await write('knowledge/moved.md', `# Moved\n\n${filler(30)}a needle there\n`);
    await write('knowledge/without.md', '# Without\n\nNothing.\n');
    await rm(join(root, 'knowledge/gone.md'));

    const { hits } = await search(root, 'needle');
    const snippetsOf = (name: string) =>
      hits.find((hit) => hit.relPath === `knowledge/${name}.md`)!.snippets;
    expect(hits).toHaveLength(3);
    expect(snippetsOf('gone')).toEqual([]);
    expect(snippetsOf('without')).toEqual([]);
    const [{ text, matches }] = snippetsOf('moved');
    expect(text).toContain('a needle there');
    expect(matches.map(({ start, length }) => text.slice(start, start + length))).toEqual([
      'needle',
    ]);
  });

  // Small ones too: Node puts small buffers together in blocks, and a block lives, with its
  // unused end, as long as one of them.
  it.each([
    { size: 'large', count: 40, lines: 7000 },
    { size: 'small', count: 1500, lines: 39 },
  ])('keeps one text per file in memory, for $size files', async ({ count, lines }) => {
    const line = 'Some text that is long enough to be seen in the memory of the process.\n';
    let written = 0;
    for (let index = 0; index < count; index += 1) {
      const text = `# A title long enough to be a part of the text ${index}\n\n${line.repeat(lines)}`;
      written += text.length;
      await write(`knowledge/${index}.md`, text);
    }
    const before = await usedMemory();
    await rebuildSearchIndex(root);
    const kept = (await usedMemory()) - before;
    expect(kept / written).toBeGreaterThan(0.7);
    expect(kept / written).toBeLessThan(1.4);
  });
});
