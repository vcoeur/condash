import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { describe, expect, it } from 'vitest';
import { describeExportList } from './export-list';
import { buildProjectExport, type ProjectExportList } from './project';
import {
  pageWithoutBrowser,
  type ProjectImage,
  type ProjectPage,
  type ProjectSource,
} from './project-notes';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

const FOLDER = 'projects/2026-01/2026-01-31-example';
const PNG = 'data:image/png;base64,AAAA';

interface Built {
  html: string;
  list: ProjectExportList;
  document: Node;
  /** What is in the shadow root of each note, by file. */
  notes: Record<string, string>;
}

async function build(
  files: Record<string, string>,
  options: Partial<ProjectSource> & {
    images?: Record<string, ProjectImage>;
    max?: number;
    /** Pages that the app drew, by file. */
    drawn?: Record<string, Partial<ProjectPage>>;
    pause?: () => Promise<void>;
  } = {},
): Promise<Built> {
  const { images = {}, max, drawn = {}, pause, ...rest } = options;
  const source: ProjectSource = {
    folder: FOLDER,
    notes: Object.entries(files).map(([file, content]) => ({ file, content, isUtf8: true })),
    leftOut: [],
    files: [],
    ...rest,
  };
  const pages = source.notes.map((note) => ({
    ...pageWithoutBrowser(note, null),
    ...drawn[note.file],
  }));
  const loadImage = async (path: string): Promise<ProjectImage> =>
    images[path] ?? { problem: 'missing' };
  const { html, list } = await buildProjectExport({ source, pages, loadImage, pause }, max);
  const document = parse(html);
  const templates = elements(document).filter(({ tagName }) => tagName === 'template');
  return {
    html,
    list,
    document,
    notes: Object.fromEntries(
      templates.map((template, index) => [
        source.notes[index].file,
        serialize((template as DefaultTreeAdapterTypes.Template).content),
      ]),
    ),
  };
}

/** The elements that the page holds outside of the shadow roots. */
function elements(root: Node): Element[] {
  return ('childNodes' in root ? root.childNodes : []).flatMap((child) => [
    ...('tagName' in child ? [child] : []),
    ...elements(child),
  ]);
}

function attributeOf(element: Element, name: string): string | undefined {
  return element.attrs.find((attribute) => attribute.name === name)?.value;
}

function bodyOf(note: string): string {
  return note.replace(/<style[^>]*>[\s\S]*?<\/style>/g, '').trim();
}

const htmlNote = (body: string, head = ''): string =>
  `<!doctype html><html><head><meta charset="utf-8"><title>T</title>${head}</head><body>${body}</body></html>`;

describe('buildProjectExport', () => {
  it('holds the README, then the notes, and a policy without any script', async () => {
    const { html, document, notes } = await build({
      'README.md': '---\nstatus: now\n---\n\n# The *example* `x`\n\nHello.\n',
      'notes/01-a.md': '# First\n',
      'notes/02-b.note.html': htmlNote('<p>Second</p>'),
    });
    expect(Object.keys(notes)).toEqual(['README.md', 'notes/01-a.md', 'notes/02-b.note.html']);
    expect(html).toContain("default-src 'none'; script-src 'none'; img-src data:");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('<title>The example x</title>');
    expect(notes['README.md']).toContain('<p>Hello.</p>');
    expect(html).not.toContain('status: now');
    const links = elements(document).filter(({ tagName }) => tagName === 'a');
    const ids = elements(document).flatMap((element) => attributeOf(element, 'id') ?? []);
    for (const link of links) expect(ids).toContain(attributeOf(link, 'href')!.slice(1));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('exports a project that has only a README', async () => {
    const { list, notes } = await build({ 'README.md': 'No heading.\n' });
    expect(Object.keys(notes)).toEqual(['README.md']);
    expect(list.title).toBe('2026-01-31-example');
    expect(describeExportList(list)).toEqual([
      { title: 'Notes in the file', lines: ['README.md: 2026-01-31-example'] },
    ]);
  });

  it('lists front matter in one line, after what matters more', async () => {
    const content = '---\nstatus: now\n---\n\n# T\n';
    const linesFor = async (count: number): Promise<string[] | undefined> => {
      const names = Array.from({ length: count }, (_, index) => `notes/${index}.md`);
      const files = Object.fromEntries(names.map((name) => [name, content]));
      const { list } = await build({ ...files, 'notes/plan.mdx': '# P\n' });
      return describeExportList(list).find(({ title }) => title.startsWith('Not shown'))?.lines;
    };
    const mdxLine = expect.stringMatching(/^notes\/plan\.mdx: /);
    expect(await linesFor(0)).toEqual([mdxLine]);
    expect(await linesFor(3)).toEqual([
      mdxLine,
      'Front matter left out of notes/0.md, notes/1.md, notes/2.md',
    ]);
    expect(await linesFor(4)).toEqual([mdxLine, 'Front matter left out of 4 notes']);
  });

  it('tells two notes with the same title apart by their files', async () => {
    const { html } = await build({
      'README.md': '# R\n',
      'notes/01-a.md': '# Same\n',
      'notes/02-b.md': '# Same\n',
    });
    expect(html).toContain('<a href="#note-1">Same<small>01-a.md</small></a>');
    expect(html).toContain('<a href="#note-2">Same<small>02-b.md</small></a>');
  });

  it.each([
    ['README.md', '</template></section><script>a()</script> `</template>`\n\n    </template>\n'],
    ['notes/a.md', '# </template><img src=x onerror=a()>\n\n[</template>](</template>)\n'],
    ['notes/a.mdx', '<Callout>\n</template></pre><script>a()</script>\n</Callout>\n'],
    [
      'notes/a.note.html',
      htmlNote(
        '<p title="</template>">&lt;/template&gt;</p><!-- </template> --><template><b>x</b></template>' +
          '<textarea></template></textarea><noembed></template><i>x</i></noembed></template></div></div><b>out</b>',
        '<style>p::before { content: "</template></section>" }</style>',
      ),
    ],
  ])('keeps hostile text of %s inside its note', async (file, content) => {
    const files = { 'README.md': '# R\n', 'notes/z.md': '# Last\n', [file]: content };
    const { document, notes, html } = await build(files);
    expect(Object.keys(notes)).toHaveLength(Object.keys(files).length);
    expect(html).not.toMatch(/<script|<img/i);
    const outside = elements(document).map(({ tagName }) => tagName);
    expect(outside.filter((name) => name === 'section')).toHaveLength(Object.keys(files).length);
    const known =
      'html head meta title style body nav p ul li a small main section span div template';
    expect(known.split(' ')).toEqual(expect.arrayContaining(outside));
  });

  it('keeps the rules, ids and class names of each note to itself', async () => {
    const { html, notes } = await build({
      'README.md': '# R\n',
      'notes/1.note.html': htmlNote('<p id="a" class="x">1</p>', '<style>.x{color:red}</style>'),
      'notes/2.note.html': htmlNote('<p id="a" class="x">2</p>', '<style>.x{color:blue}</style>'),
    });
    expect(notes['notes/1.note.html']).toContain('.x{color:red}');
    expect(notes['notes/1.note.html']).not.toContain('.x{color:blue}');
    expect(notes['notes/2.note.html']).toContain('.x{color:blue}');
    expect(html.replace(/<template[\s\S]*?<\/template>/g, '')).not.toMatch(/\.x\{|id="a"/);
  });

  it('opens included notes and their headings, and keeps web and mail links', async () => {
    const { notes, html, list } = await build({
      'README.md':
        '# R\n\n[a](notes/x%20y.md) [b](notes/x%20y.md#second-part) [c](notes/%C3%A9t%C3%A9%231.md#nowhere)\n' +
        '[d](https://x.org/#a) [e](mailto:a@b.c) [f](#r) [g](#gone) [h](notes/plan.pdf)\n',
      'notes/x y.md': '# X\n\n[up](../README.md) [self](#second-part)\n\n## Second part\n',
      'notes/e\u0301te\u0301#1.md': `# É\n\n[x](../../2026-01-31-example/notes/x%20y.md)\n`,
    });
    expect(bodyOf(notes['README.md'])).toContain(
      '<a href="#note-1">a</a> <a href="#note-1-1">b</a> <a href="#note-2">c</a>\n' +
        '<a href="https://x.org/#a">d</a> <a href="mailto:a@b.c">e</a> <a href="#readme-1">f</a> ' +
        '<span>g</span> <span>h</span>',
    );
    expect(notes['README.md']).toContain('<h1 id="r" tabindex="-1"><slot name="readme-1"></slot>R');
    expect(notes['notes/x y.md']).toContain(
      '<a href="#readme">up</a> <a href="#note-1-1">self</a>',
    );
    expect(notes['notes/x y.md']).toContain('<slot name="note-1-1"></slot>Second part');
    expect(html).toContain('</template>\n<span id="note-1-1" slot="note-1-1"></span>');
    expect(notes['notes/e\u0301te\u0301#1.md']).toContain('<a href="#note-1">x</a>');
    expect(list.notes.flatMap(({ outsideLinks }) => outsideLinks)).toEqual([]);
  });

  it('finds a heading with accents, and a place inside a table or a drawing', async () => {
    const { notes } = await build({
      'README.md':
        '# R\n\n[a](#été) [b](notes/1.note.html#row) [c](notes/1.note.html#box)\n\n## Été\n',
      'notes/1.note.html': htmlNote(
        '<table><tr id="row"><td>1</td></tr></table><svg><rect id="box"></rect></svg>',
      ),
    });
    expect(notes['README.md']).toContain('<a href="#readme-1">a</a>');
    expect(notes['README.md']).toContain('<slot name="readme-1"></slot>Été');
    expect(bodyOf(notes['notes/1.note.html'])).toBe(
      '<div class="html-note"><div class="table-box"><slot name="note-1-1"></slot><table><tbody>' +
        '<tr id="row"><td>1</td></tr></tbody></table></div><slot name="note-1-2"></slot>' +
        '<svg><rect id="box"></rect></svg></div>',
    );
  });

  it('turns links out of the project into text, and lists them', async () => {
    const { notes, list, html } = await build({
      'README.md':
        '# R\n\n[a](../../2026-02/2026-02-01-other/README.md) [b](/home/me/x.md) [[other]] [[example]]\n',
      'notes/1.note.html': htmlNote('<a href="../../../../../x.md">c</a><a href="local/x">d</a>'),
    });
    expect(bodyOf(notes['README.md'])).toMatch(
      /<span>a<\/span> <span>b<\/span> <span[^>]*>\[\[other\]\]<\/span> <a [^>]*href="#readme">/,
    );
    expect(html).not.toContain('2026-02-01-other');
    expect(list.notes.map(({ outsideLinks }) => outsideLinks)).toEqual([
      ['projects/2026-02/2026-02-01-other/README.md', '/home/me/x.md', '[[other]]'],
      ['../x.md'],
    ]);
  });

  it('embeds images, and says which ones are missing, outside or in local/', async () => {
    const { notes, list, html } = await build(
      {
        'README.md': '# R\n\n![](notes/in.png) ![](local/secret.png) ![](https://x.org/a.png)\n',
        'notes/a.md': '![](../../other/out%20side.png) ![gone](gone.png)\n',
      },
      {
        files: ['notes/in.png', 'notes/plan.pdf'],
        images: {
          [`${FOLDER}/notes/in.png`]: { data: PNG, isOutside: false },
          [`${FOLDER}/local/secret.png`]: { problem: 'local' },
          'projects/2026-01/other/out side.png': { data: PNG, isOutside: true },
        },
      },
    );
    expect(notes['README.md']).toContain(`<img src="${PNG}" alt="">`);
    expect(notes['notes/a.md']).toContain('Image not available: gone');
    expect(html).not.toMatch(/secret|x\.org|out side/);
    expect(html).toContain('<summary>Files not included</summary>\n<ul>\n<li>notes/plan.pdf</li>');
    expect(list.attachedFiles).toEqual(['notes/plan.pdf']);
    expect(list.notes[0].missingImages).toEqual([
      { path: `${FOLDER}/local/secret.png`, problem: 'local' },
      { path: 'https://x.org/a.png', problem: 'address' },
    ]);
    expect(list.notes[1].outsideImages).toEqual(['projects/2026-01/other/out side.png']);
    expect(list.notes[1].missingImages).toEqual([
      { path: `${FOLDER}/notes/gone.png`, problem: 'missing' },
    ]);
  });

  it('lists the absolute paths of each note, wherever they are written', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><!-- saved in /home/me/draw.svg --></svg>`;
    const { list } = await build(
      {
        'README.md':
          '# R\n\nIn /home/me/a b, (~/notes/x.md), file:///srv/y.\n\n```sh\ncat "/etc/hosts" C:\\Users\\me\n```\n\n' +
          'Not file:// or https://x.org/home/me, /api/users, and/or, src/home/x.ts or a~/b.\n\n![](d.svg)\n',
        'notes/1.note.html': htmlNote(
          '<p title="/tmp/title">x</p><p>/home</p><p>/me</p>',
          '<style>/* from /opt/css */</style>',
        ),
        'notes/2.mdx': '<Code file="/var/log/x" />\n',
      },
      {
        images: {
          [`${FOLDER}/d.svg`]: {
            data: `data:image/svg+xml;base64,${btoa(svg)}`,
            isOutside: false,
          },
        },
      },
    );
    expect(list.notes.map(({ absolutePaths }) => [...absolutePaths].sort())).toEqual([
      [
        '/etc/hosts',
        '/home/me/a',
        '/home/me/draw.svg',
        '/home/x.ts',
        'C:\\Users\\me',
        'file:///srv/y',
        '~/notes/x.md',
      ],
      ['/opt/css', '/tmp/title'],
      ['/var/log/x'],
    ]);
  });

  it('searches titles, and the parts of an MDX note that the app drew', async () => {
    const html = htmlNote('<p>x</p>').replace('<title>T', '<title>Of /home/me/title');
    const markup =
      '<div class="page"><h1>Plan</h1><div class="plan-code-head"><span>/home/me/a.sh</span><span>bash</span></div>' +
      '<pre class="hljs"><code>cat <span>/home/me</span>/b.txt</code></pre></div>';
    const { list } = await build(
      { 'README.md': '# R\n', 'notes/1.note.html': html, 'notes/2.mdx': '' },
      {
        drawn: {
          'notes/1.note.html': { title: 'Of /home/me/title' },
          'notes/2.mdx': { title: 'In /srv/title', markup, hasAllStyles: true },
        },
      },
    );
    expect(list.notes.map(({ absolutePaths }) => absolutePaths)).toEqual([
      [],
      ['/home/me/title'],
      ['/srv/title', '/home/me/a.sh', '/home/me/b.txt'],
    ]);
  });

  it('lists the links that became text, and why', async () => {
    const { list } = await build(
      {
        'README.md':
          '# R\n\n[a](notes/plan.pdf) [b](notes/gone.md) [c](#gone) [d](local/x.md) [e](notes/big.md) [f](notes/) [g](img) [h](.)\n',
      },
      { files: ['notes/plan.pdf', 'img/a.png'], leftOut: [{ file: 'notes/big.md', reason: 'x' }] },
    );
    const section = describeExportList(list).find(({ title }) => title.startsWith('Links to what'));
    expect(section?.lines.map((line) => line.replace('README.md: ', ''))).toEqual([
      'notes/plan.pdf (not in the file)',
      'notes/gone.md (not found)',
      '#gone (not found)',
      'local/x.md (in local/, which an export never reads)',
      'notes/big.md (a note left out)',
      'notes (not in the file)',
      'img (not in the file)',
      './ (not in the file)',
    ]);
  });

  it('leaves out the button of an interactive part, and lists its file', async () => {
    const run = (href: string, content = 'Run'): string =>
      `<a class="run" href="${href}">${content}</a>`;
    const figure = (link: string): string =>
      `<figure><svg></svg><figcaption>Load. ${link}</figcaption></figure>`;
    const { notes, list } = await build(
      {
        'README.md': '# R\n',
        'notes/1.note.html': htmlNote(
          ['1/load.html', 'gone.html', '../local/x.html', '../../other/x.html']
            .map((href) => figure(run(href)))
            .join('') +
            run('1/load.html', '<svg></svg>') +
            run('1/load.html', '<img src="a.png">') +
            run('https://x.org/', 'Web') +
            run('2.md', 'Note'),
        ),
        'notes/2.md': '# Two\n',
      },
      {
        files: ['notes/1/load.html', 'notes/a.png'],
        images: { [`${FOLDER}/notes/a.png`]: { data: PNG, isOutside: false } },
      },
    );
    expect(bodyOf(notes['notes/1.note.html'])).toBe(
      `<div class="html-note">${figure('').repeat(4)}` +
        `<span class="run"><svg></svg></span><span class="run"><img src="${PNG}"></span>` +
        `${run('https://x.org/', 'Web')}${run('#note-2', 'Note')}</div>`,
    );
    const sections = describeExportList(list).filter(({ title }) => title.startsWith('Links'));
    expect(sections).toEqual([
      {
        title: 'Links out of the project, not kept as links',
        lines: ['notes/1.note.html: projects/2026-01/other/x.html'],
      },
      {
        title: 'Links to what the file does not hold, not kept as links',
        lines: [
          'notes/1.note.html: notes/1/load.html (not in the file)',
          'notes/1.note.html: notes/gone.html (not found)',
          'notes/1.note.html: local/x.html (in local/, which an export never reads)',
        ],
      },
    ]);
  });

  it('shows the title of a note that has no heading of its own', async () => {
    const { notes } = await build({
      'README.md': 'Text\n',
      'notes/1.md': '## Part\n',
      'notes/2.md': '# Own\n',
      'notes/3.note.html': htmlNote('<p>x</p>'),
    });
    const heading = '<h1 class="condash-note-title">';
    expect(bodyOf(notes['README.md'])).toContain(`${heading}2026-01-31-example</h1>`);
    expect(notes['notes/1.md']).toContain(`${heading}1.md</h1>`);
    expect(notes['notes/2.md']).not.toContain(heading);
    expect(notes['notes/3.note.html']).not.toContain(heading);
  });

  it('takes the first image of a set, through the same reader', async () => {
    const { notes, html } = await build(
      {
        'README.md': '# R\n',
        'notes/1.mdx': '',
      },
      {
        drawn: {
          'notes/1.mdx': {
            markup:
              '<div><img srcset="a.png 1x, b.png 2x"><img src="a.png" srcset="local/s.png"></div>',
          },
        },
        images: { [`${FOLDER}/notes/a.png`]: { data: PNG, isOutside: false } },
      },
    );
    expect(notes['notes/1.mdx'].split(`<img src="${PNG}">`)).toHaveLength(3);
    expect(html).not.toContain('srcset');
  });

  it('stops between two notes', async () => {
    let calls = 0;
    const pause = async (): Promise<void> => {
      calls += 1;
      if (calls === 2) throw new Error('stopped');
    };
    const files = { 'README.md': '# R\n', 'notes/1.md': '# 1\n', 'notes/2.md': '# 2\n' };
    await expect(build(files, { pause })).rejects.toThrow('stopped');
    expect(calls).toBe(2);
  });

  it('locks every answer and says what stays as text', async () => {
    const { notes, list } = await build({
      'README.md': '# R\n\n- [x] done\n\n```mermaid\ngraph LR\n```\n',
      'notes/1.note.html': htmlNote(
        '<fieldset class="question" name="q"><legend>Q</legend><textarea>Yes</textarea></fieldset>',
      ),
      'notes/2.mdx': '---\ntitle: The plan\n---\n\n# Plan\n\n<Callout>\nHi\n</Callout>\n',
    });
    expect(notes['notes/1.note.html']).toContain('<textarea disabled="">Yes</textarea>');
    expect(notes['README.md']).toContain('<pre class="language-mermaid">graph LR');
    expect(notes['notes/2.mdx']).toContain('&lt;Callout&gt;');
    expect(list.notes.map(({ warnings }) => warnings.length)).toEqual([1, 0, 1]);
    expect(list.notes[2].title).toBe('The plan');
  });

  it('warns about a file that is not UTF-8', async () => {
    const { list } = await build(
      {},
      { notes: [{ file: 'README.md', content: '# R\ufffd', isUtf8: false }] },
    );
    expect(list.notes[0].warnings).toEqual(['not valid UTF-8: some characters are lost']);
  });

  it('counts the images of every note in the size of the file', async () => {
    const data = `data:image/png;base64,${'A'.repeat(200_000)}`;
    const images = { [`${FOLDER}/a.png`]: { data, isOutside: false } };
    const files = { 'README.md': '![](a.png)', 'notes/1.md': '![](../a.png)' };
    const { html } = await build(files, { images });
    await expect(build(files, { images, max: html.length })).resolves.toBeTruthy();
    await expect(build(files, { images, max: html.length - 1 })).rejects.toThrow(
      'the images of the project are too heavy',
    );
  });
});
