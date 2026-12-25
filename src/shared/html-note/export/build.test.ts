import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractQuestions } from '../questions';
import { buildNoteExport, type ExportedNote, type NoteExport } from './build';
import { pageFromSource } from './from-source';

const PNG = 'data:image/png;base64,AAAA';

function build(markup: string, options: Partial<NoteExport> = {}): Promise<string> {
  return buildNoteExport({
    file: '01-a.note.html',
    title: 'A note',
    markup: `<div class="html-note">${markup}</div>`,
    ownStyles: [],
    loadImage: async () => ({ problem: 'missing' }),
    ...options,
  });
}

/** The page of the export, without the head and what follows it. */
async function pageOf(markup: string, options: Partial<NoteExport> = {}): Promise<string> {
  const html = await build(markup, options);
  return /<div class="html-note">([\s\S]*)<\/div>\n<script/.exec(html)![1];
}

function exportedNote(html: string): ExportedNote {
  const data = /<script data-note="([^"]*)"/.exec(html)![1];
  const text = data
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
  return JSON.parse(text) as ExportedNote;
}

describe('buildNoteExport', () => {
  it('declares the encoding, then a policy that allows its one script', async () => {
    const html = await build('<p>x</p>');
    expect(html).toMatch(/^<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta http/);
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
    expect(html).toContain(
      `content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; ` +
        `script-src 'sha256-${hash}'; form-action 'none'; base-uri 'none'"`,
    );
  });

  it('puts the fonts last and the rules of the note after the shared ones', async () => {
    const html = await build('<p>x</p>', {
      ownStyles: [{ css: 'p { color: red } /* </style> */', media: 'print' }],
    });
    const positions = ['light-dark(', '.html-note', '<style media="print">p', '<p>x', '@font-face'];
    const found = positions.map((text) => html.indexOf(text));
    expect(found).not.toContain(-1);
    expect([...found].sort((a, b) => a - b)).toEqual(found);
    expect(html).toContain('/* <\\/style> */</style>');
  });

  it('escapes the title and keeps the language', async () => {
    const html = await buildNoteExport({
      file: 'a.note.html',
      title: 'A </title><script>"x"',
      markup: '<div class="html-note" lang="fr"></div>',
      ownStyles: [],
      loadImage: async () => ({ problem: 'missing' }),
    });
    expect(html).toContain('<html lang="fr">');
    expect(html).toContain('<title>A &lt;/title&gt;&lt;script&gt;&quot;x&quot;</title>');
  });

  it('keeps web, mail and in-page links, and turns the others into text', async () => {
    const page = await pageOf(
      '<a href="#a">1</a><a href="https://x.org/">2</a><a href="mailto:a@b.c">3</a>' +
        '<a id="k" class="c" href="../secret/plan.md" target="_blank" rel="x">4</a>' +
        '<a href="javascript:alert(1)">5</a><a href="file:///home/me/x">6</a>' +
        '<svg><a href="secret.md"><rect></rect></a><text><a xlink:href="secret.md">7</a></text></svg>',
    );
    expect(page).toBe(
      '<a href="#a">1</a><a href="https://x.org/">2</a><a href="mailto:a@b.c">3</a>' +
        '<span id="k" class="c">4</span><span>5</span><span>6</span>' +
        '<svg><g><rect></rect></g><text><tspan>7</tspan></text></svg>',
    );
  });

  it('leaves out the button of an interactive part, and keeps its picture', async () => {
    const page = await pageOf(
      '<figure><svg></svg><figcaption>Load. <a class="run" href="parts/load.html">Run</a></figcaption></figure>' +
        '<a class="run" href="parts/load.html"><svg></svg></a>' +
        '<a class="run" href="https://x.org/">Web</a>',
    );
    expect(page).toBe(
      '<figure><svg></svg><figcaption>Load. </figcaption></figure>' +
        '<span class="run"><svg></svg></span>' +
        '<a class="run" href="https://x.org/">Web</a>',
    );
  });

  it('embeds images, and names no path for one that is missing', async () => {
    const asked: string[] = [];
    const page = await pageOf(
      `<img src="a.png" alt="A"><img src="b.png" alt="B &lt;"><img src="${PNG}">` +
        '<svg><image href="a.png"></image><image xlink:href="b.png"></image></svg>',
      {
        loadImage: async (address) => {
          asked.push(address);
          return address === 'a.png' ? { data: PNG } : { problem: 'missing' };
        },
      },
    );
    expect(asked).toEqual(['a.png', 'b.png']);
    expect(page).toBe(
      `<img src="${PNG}" alt="A"><span class="condash-missing-image">Image not available: B &lt;</span>` +
        `<img src="${PNG}"><svg><image href="${PNG}"></image></svg>`,
    );
  });

  it('keeps an embedded image whose address has spaces, tabs or line breaks', async () => {
    const asked: string[] = [];
    const addresses = [` ${PNG}`, `\n${PNG}`, PNG.replace('data:', 'da\tta:\n'), `${PNG}\n`];
    const page = await pageOf(
      addresses.map((address) => `<img src="${address}">`).join('') +
        `<svg><image href="\t${PNG}"></image></svg>`,
      {
        loadImage: async (address) => {
          asked.push(address);
          return { problem: 'missing' };
        },
      },
    );
    expect(asked).toEqual([]);
    expect(page).toBe(
      addresses.map((address) => `<img src="${address}">`).join('') +
        `<svg><image href="\t${PNG}"></image></svg>`,
    );
  });

  it('keeps an SVG image that condash has loaded', async () => {
    const svg = 'data:image/svg+xml;base64,PHN2Zy8+';
    const page = await pageOf('<img src="a.svg">', { loadImage: async () => ({ data: svg }) });
    expect(page).toBe(`<img src="${svg}">`);
  });

  it('stops when the images exceed the limit together, each place counted', async () => {
    const image = `data:image/png;base64,${'A'.repeat(100_000)}`;
    const rooms: number[] = [];
    const exportOf = (markup: string, maxCharacters: number): Promise<string> =>
      buildNoteExport(
        {
          file: 'a.note.html',
          title: 'T',
          markup: `<div class="html-note">${markup}</div>`,
          ownStyles: [],
          loadImage: async (_address, room) => {
            rooms.push(room);
            return { data: image };
          },
        },
        maxCharacters,
      );
    const page = (await exportOf('', Infinity)).length;
    const twice = '<img src="a.png"><img src="a.png">';
    const enough = page + twice.length + 2 * image.length;
    await expect(exportOf(twice, enough)).resolves.toContain(image);
    rooms.length = 0;
    const limit = Math.floor(1.5 * image.length);
    await expect(exportOf(twice, limit)).rejects.toThrow('too heavy');
    await expect(exportOf('<img src="a.png"><img src="b.png">', limit)).rejects.toThrow(
      'too heavy',
    );
    // The first image of each note, then what it leaves to the second.
    expect(rooms).toHaveLength(3);
    expect(rooms[2]).toBe(rooms[1] - image.length);
    // The limit holds for the whole file, not only for its images.
    await expect(exportOf('<p>x</p>', page)).rejects.toThrow('too heavy');
  });

  it('says that an image is too heavy, not that it is missing', async () => {
    const result = build('<img src="a.png">', {
      loadImage: async () => ({ problem: 'too-large' }),
    });
    await expect(result).rejects.toThrow('too heavy');
  });

  it('drops whatever could act, should a caller let it through', async () => {
    const page = await pageOf(
      '<p onclick="a()">x</p><script>a()</script><!-- note --><iframe srcdoc="x"></iframe>' +
        '<svg><set></set><title>Kept</title></svg><base href="/x"><use href="x.svg#a"></use>',
    );
    expect(page).toBe('<p>x</p><svg><title>Kept</title></svg><use></use>');
  });

  it('keeps every line break of code and answers', async () => {
    const page = await pageOf('<pre>\n\n\na</pre><textarea>\n\nb</textarea>');
    expect(page).toBe('<pre>\n\n\na</pre><textarea disabled="">\n\nb</textarea>');
  });

  it('gives a long answer the rows that it needs', async () => {
    const lines = '1\n2\n3\n4';
    const page = await pageOf(
      `<textarea>${lines}</textarea><textarea rows="3">${lines}</textarea>` +
        `<textarea rows="9">${lines}</textarea><textarea>${'a'.repeat(141)}\nb</textarea>`,
    );
    expect([...page.matchAll(/rows="(\d+)"/g)].map(([, rows]) => rows)).toEqual([
      '4',
      '4',
      '9',
      '4',
    ]);
  });

  it('shows an undrawn diagram as code, and leaves a drawn one', async () => {
    const page = await pageOf(
      '<pre class="a mermaid">graph LR</pre><pre class="mermaid"><svg></svg></pre>',
    );
    expect(page).toBe(
      '<pre class="a language-mermaid">graph LR</pre><pre class="mermaid"><svg></svg></pre>',
    );
  });

  it('gives the script the questions that condash can save, and locks the rest', async () => {
    const html = await build(
      '<fieldset class="question" name="q"><legend>Which?</legend>' +
        '<label><input type="checkbox" value="a" checked> A</label></fieldset>' +
        '<fieldset class="question" name="locked"><textarea disabled>x</textarea></fieldset>' +
        '<fieldset class="question"><textarea>y</textarea></fieldset><input type="checkbox">',
    );
    expect(exportedNote(html)).toEqual({
      file: '01-a.note.html',
      title: 'A note',
      questions: [
        { name: 'q', legend: 'Which?', options: [{ value: 'a', label: 'A' }], answer: ['a'] },
      ],
    });
    expect(html).toContain('<textarea disabled="">y</textarea>');
    expect(html).toContain('<input type="checkbox" disabled="">');
    expect(html).toContain('<input type="checkbox" value="a" checked="">');
  });
});

describe('pageFromSource', () => {
  const SOURCE = `<!doctype html><html lang="en" class="wide"><meta charset="utf-8"><title>T</title>
<style media="print">p { margin: 0 }</style>
<body class="own" style="color: red">
<p>x</p><table><tr><td><table></table></td></tr></table>
<pre><code class="language-ts">const a = 1;</code></pre>
<pre class="language-ts"><b>const</b> a = 1;</pre>
<pre class="language-unknown">a &lt; b</pre>
<pre class="mermaid">graph LR</pre>
</html>`;

  it('makes the page that the app makes', () => {
    const { markup, ownStyles, diagramLines } = pageFromSource(SOURCE);
    expect(markup).toMatch(
      /^<div lang="en" class="html-note wide own" style="color: red">\s*<p>x<\/p><div class="table-box"><table>/,
    );
    expect(markup.match(/table-box/g)).toHaveLength(1);
    expect(markup).toContain('<code class="language-ts"><span class="hljs-keyword">const</span>');
    expect(markup).toContain('<pre class="language-ts"><b>const</b> a = 1;</pre>');
    expect(markup).toContain('<pre class="language-unknown">a &lt; b</pre>');
    expect(markup).not.toMatch(/<style|<title|<meta/);
    expect(ownStyles).toEqual([{ css: 'p { margin: 0 }', media: 'print' }]);
    expect(diagramLines).toEqual([8]);
  });

  it('keeps the questions as they were', async () => {
    const source =
      '<!doctype html><meta charset="utf-8"><fieldset class="question" name="why">' +
      '<legend>Why?</legend><textarea>\n\n a &amp; b</textarea></fieldset>';
    const page = pageFromSource(source);
    const html = await buildNoteExport({
      ...page,
      file: 'a.note.html',
      title: 'T',
      loadImage: async () => ({ problem: 'missing' }),
    });
    const [{ mode: _, ...question }] = extractQuestions(source);
    expect(exportedNote(html).questions).toEqual([question]);
    expect(question.answer).toBe('\n a & b');
  });
});
