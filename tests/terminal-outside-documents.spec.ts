import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { bootApp } from './fixtures/electron-app';
import { barEntries, chooseInBar, saveButton } from './fixtures/note-bar';

/** A document outside the conception, clicked in a terminal (issue #690): it opens
 *  read-only, says so, and gives the page access to nothing else. */

const MENTION = 'Outside the conception, read-only.';
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/p7Q3LQAAAABJRU5ErkJggg==',
  'base64',
);
const FORM =
  '<QuestionForm id="choice" questions={[{ id: "next", title: "Next step", mode: "single", options: [{ id: "test", label: "Run checks" }] }, { id: "why", title: "Why", mode: "freeform" }]} />';
/** Would hide the mention if it were drawn. */
const COVER =
  '<Columns><Column><HtmlBlock html={"<p class=\\"cover\\">Cover</p>"} css={".cover { position: fixed; inset: 0; background: red }"} /></Column></Columns>';
const NOTE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Outside note</title></head><body>
<p>Text of the outside note.</p>
<fieldset class="question" name="colour"><legend>Colour</legend>
<label><input type="radio" name="colour" value="red"> Red</label></fieldset>
<fieldset class="question" name="why"><legend>Why</legend><textarea name="why"></textarea></fieldset>
<p><a href="other.md">other file</a></p>
<p><img src="picture.png" alt="relative"><img src="INSIDE" alt="inside">
<img src="data:image/png;base64,${PIXEL.toString('base64')}" alt="embedded"></p>
<figure><svg viewBox="0 0 100 50" role="img" aria-label="A box"><rect width="100" height="50"/>
<image href="INSIDE" width="20" height="20"/></svg></figure>
</body></html>
`;

const DIAGRAM_MENTION = 'Diagram not drawn: this document is outside the conception.';

/** Two Mermaid diagrams that name an image file. */
function diagramsWithImage(image: string): string[] {
  return [
    `flowchart LR\n  A@{ img: "${image}", label: "Node", w: 60, h: 60 } --> B`,
    `sequenceDiagram\n  participant A\n  participant B\n  properties A: {"icon": "${image}"}\n  A->>B: Hello`,
  ];
}

interface Fixture {
  app: ElectronApplication;
  window: Page;
  conception: string;
  outside: string;
  /** Click the path of a file outside, as the terminal prints it.
   *  @param beforePress Runs once the link is under the pointer. */
  click: (name: string, beforePress?: () => Promise<void>) => Promise<void>;
}

async function withOutsideDocuments(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'outside-')));
  let conception = '';
  const booted = await bootApp({
    globalConfig: {
      layout: { terminal: true },
      terminal: { shell: '/bin/bash', memory: { enabled: false } },
    },
    prepare: async (root) => {
      conception = await realpath(root);
      await mkdir(join(root, 'resources'));
      await writeFile(join(root, 'resources', 'inside.md'), '# Inside');
      await writeFile(join(root, 'resources', 'inside.png'), PIXEL);
    },
  });
  try {
    const insideImage = relative(outside, join(conception, 'resources', 'inside.png'));
    await writeFile(join(outside, 'picture.png'), PIXEL);
    await writeFile(join(outside, 'other.md'), '# Another file');
    await writeFile(
      join(outside, 'guide.md'),
      [
        '# Outside guide',
        '![relative](picture.png)',
        `![absolute](${join(outside, 'picture.png')})`,
        `![inside](${insideImage})`,
        '![other computer](//localhost/share/picture.png)',
        `![embedded](data:image/png;base64,${PIXEL.toString('base64')})`,
        '[other file](other.md)',
        `[inside file](${join(conception, 'resources', 'inside.md')})`,
        '[some folder](folder)',
        '[[some-project]]',
      ].join('\n\n'),
    );
    await writeFile(
      join(outside, 'form.mdx'),
      `# Outside form\n\n[other file](other.md)\n\n![relative](picture.png)\n\n${COVER}\n\n${FORM}`,
    );
    await writeFile(join(outside, 'note.note.html'), NOTE.replaceAll('INSIDE', insideImage));
    const diagrams = diagramsWithImage(join(outside, 'picture.png'));
    const fences = diagrams.map((source) => `\`\`\`mermaid\n${source}\n\`\`\``).join('\n\n');
    await writeFile(join(outside, 'drawn.md'), `# Diagrams\n\n${fences}`);
    await writeFile(
      join(outside, 'drawn.mdx'),
      `# Diagrams\n\n${fences}\n\n<Mermaid source={${JSON.stringify(diagrams[0])}} caption="A caption" />`,
    );
    await writeFile(
      join(outside, 'drawn.note.html'),
      `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Diagrams</title></head><body>
<h1>Diagrams</h1>${diagrams.map((source) => `<pre class="mermaid">${source.replaceAll('>', '&gt;')}</pre>`).join('\n')}
<figure><svg viewBox="0 0 100 50" role="img" aria-label="Stored drawing"><rect width="100" height="50"/></svg></figure>
</body></html>`,
    );
    await writeFile(join(outside, 'large.md'), 'x'.repeat(2 * 1024 * 1024 + 1));

    const { app, window } = booted;
    await window.setViewportSize({ width: 1400, height: 1000 });
    await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { openedPaths?: string[] }).openedPaths = opened;
      shell.openPath = async (path) => {
        opened.push(path);
        return '';
      };
    });
    const names = [
      ...['guide.md', 'form.mdx', 'note.note.html', 'large.md', 'gone.md'],
      ...['drawn.md', 'drawn.mdx', 'drawn.note.html'],
    ];
    await writeFile(join(outside, 'gone.md'), '# Gone');
    const list = join(outside, 'list.txt');
    await writeFile(list, names.map((name) => `${join(outside, name)}\n`).join(''));
    const { id } = await window.evaluate(
      ({ cwd, list }) =>
        window.condash.termSpawn({ side: 'my', cwd, command: `cat '${list}'; exec sleep 600` }),
      { cwd: conception, list },
    );
    const click: Fixture['click'] = async (name, beforePress) => {
      const text = join(outside, name);
      // The terminal repaints itself after a viewer closes, which moves the link and drops
      // the hover: wait until the link stays where it is and no repaint is running.
      let cell: Awaited<ReturnType<typeof cellOf>> = null;
      await expect(async () => {
        cell = await cellOf(window, id, text);
        expect(cell).not.toBeNull();
        await window.waitForTimeout(500);
        expect(await cellOf(window, id, text)).toEqual(cell);
        const repaints = await window.evaluate(() => window.__condashRepaints);
        expect(repaints?.settled).toBe(repaints?.started);
      }).toPass({ timeout: 20_000 });
      const { x, y } = cell!;
      await window.mouse.move(x, y);
      await expect(window.locator('.xterm-screen.xterm-cursor-pointer')).toHaveCount(1);
      await beforePress?.();
      await window.mouse.down();
      await window.mouse.up();
    };
    await run({ app, window, conception, outside, click });
  } finally {
    await booted.cleanup();
    await rm(outside, { recursive: true, force: true });
  }
}

function cellOf(window: Page, id: string, text: string) {
  return window.evaluate(
    ({ id, text }) => {
      const term = window.__condashXterms?.get(id);
      const screen = term?.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!term || !screen) return null;
      for (let row = 0; row < term.rows; row++) {
        const line = term.buffer.active.getLine(term.buffer.active.viewportY + row);
        const column = line?.translateToString().indexOf(text) ?? -1;
        if (column < 0) continue;
        return {
          x: screen.left + ((column + 1.5) / term.cols) * screen.width,
          y: screen.top + ((row + 0.5) / term.rows) * screen.height,
        };
      }
      return null;
    },
    { id, text },
  );
}

/** Fills up with the image files that the page asks for. */
function recordFileRequests(window: Page): string[] {
  const requests: string[] = [];
  window.on('request', (request) => {
    if (request.resourceType() === 'image' && !request.url().startsWith('data:'))
      requests.push(request.url());
  });
  return requests;
}

/** Keep what the app would print, which `exportsOf` reads. */
async function keepPrintedPage(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('exportNotePdf');
    ipcMain.handle('exportNotePdf', (_event, _path: string, html: string) => {
      (globalThis as { printed?: string }).printed = html;
      return 'printed.pdf';
    });
  });
}

/** The page printed for the PDF, then the HTML file where the viewer exports one. */
async function exportsOf(
  app: ElectronApplication,
  modal: Locator,
  target: string,
): Promise<string[]> {
  await chooseInBar(modal, 'Export as PDF…');
  await expect(modal.getByText('PDF exported', { exact: true })).toBeVisible();
  const exported = [await app.evaluate(() => (globalThis as { printed?: string }).printed!)];
  if ((await barEntries(modal)).includes('Export as HTML…')) {
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as never;
    }, target);
    await chooseInBar(modal, 'Export as HTML…');
    await expect(modal.getByText('HTML exported', { exact: true })).toBeVisible();
    exported.push(await readFile(target, 'utf8'));
  }
  return exported;
}

const openedPaths = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as { openedPaths?: string[] }).openedPaths);

test('Markdown opens read-only, says so, and leads to no other file', async () => {
  test.setTimeout(90_000);
  await withOutsideDocuments(async ({ app, window, outside, click }) => {
    const guide = join(outside, 'guide.md');
    const before = await readFile(guide, 'utf8');
    await click('guide.md');
    const note = window.locator('.note-modal');
    await expect(note).toContainText('Outside guide');
    await expect(note.locator('.outside-banner')).toContainText(MENTION);
    await window.screenshot({ path: test.info().outputPath('outside-markdown.png') });

    for (const name of ['Edit', 'Save', 'Reload'])
      await expect(note.getByRole('button', { name, exact: true })).toHaveCount(0);
    expect(await barEntries(note)).toEqual(['Export as PDF…', 'Open in editor', 'Copy path']);
    await window.keyboard.press('Control+e');
    await window.keyboard.press('Control+s');
    await expect(note.locator('.cm-host')).toHaveCount(0);

    for (const name of ['other file', 'inside file', 'some folder', '[[some-project]]']) {
      await note.getByRole('link', { name, exact: true }).click();
      await expect(window.locator('.toast')).toContainText('outside the conception');
      await window.locator('.toast').click();
      await expect(note).toContainText('Outside guide');
    }
    expect(await openedPaths(app)).toEqual([]);
    await expect(note.locator('img')).toHaveCount(1);
    await expect(note.locator('img')).toHaveAttribute('src', /^data:/);
    for (const name of ['relative', 'absolute', 'inside', 'other computer'])
      await expect(note).toContainText(`[image not shown: ${name}]`);

    // The page knows the path, and main still gives it nothing for it.
    const refusals = await window.evaluate(async (path) => {
      const attempts = [
        window.condash.readNote(path),
        window.condash.writeNote(path, '', 'changed'),
        window.condash.pdfToFileUrl(path),
      ];
      return (await Promise.allSettled(attempts)).map(({ status }) => status);
    }, guide);
    expect(refusals).toEqual(['rejected', 'rejected', 'rejected']);
    expect(await readFile(guide, 'utf8')).toBe(before);

    await chooseInBar(note, 'Open in editor');
    await expect.poll(() => openedPaths(app)).toEqual([guide]);
    await window.keyboard.press('Escape');
    await expect(note).toHaveCount(0);
  });
});

test('visual notes open with their questions locked', async () => {
  test.setTimeout(90_000);
  await withOutsideDocuments(async ({ window, click }) => {
    for (const { name, viewer } of [
      { name: 'form.mdx', viewer: '.mdx-modal' },
      { name: 'note.note.html', viewer: '.html-note-modal' },
    ]) {
      await test.step(name, async () => {
        await click(name);
        const modal = window.locator(viewer);
        await expect(modal.locator('.outside-banner')).toContainText(MENTION);
        await expect(modal.getByRole('radio')).toBeDisabled();
        await expect(modal.getByRole('textbox')).toBeDisabled();
        await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
        if (name === 'form.mdx') {
          await expect(modal).toContainText('[custom-html not shown');
          await expect(modal.locator('.cover')).toHaveCount(0);
        }
        await expect(saveButton(modal)).toHaveCount(0);
        // The default application of an HTML file is a browser, which runs its scripts.
        expect(await barEntries(modal)).toEqual(
          name === 'form.mdx'
            ? ['Show source', 'Export as PDF…', 'Open in editor', 'Copy path']
            : ['Show source', 'Export as PDF…', 'Export as HTML…', 'Copy path'],
        );
        await modal.getByRole('link', { name: 'other file' }).click();
        await expect(window.locator('.toast')).toContainText('outside the conception');
        await window.locator('.toast').click();
        await chooseInBar(modal, 'Show source');
        await expect(modal.locator('.outside-banner')).toContainText(MENTION);
        await window.keyboard.press('Escape');
        await expect(modal).toHaveCount(0);
      });
    }
  });
});

test('an HTML note shows its own images only, and says where it stands in full screen', async () => {
  test.setTimeout(90_000);
  await withOutsideDocuments(async ({ window, click }) => {
    const requests = recordFileRequests(window);
    await click('note.note.html');
    const note = window.locator('.html-note-modal');
    for (const name of ['relative', 'inside'])
      await expect(note.locator('.html-note')).toContainText(`[image not shown: ${name}]`);
    await expect(note.locator('.html-note img')).toHaveCount(1);
    await expect(note.locator('.html-note img')).toHaveAttribute('alt', 'embedded');
    await expect(note.locator('.html-note svg image')).toHaveCount(0);
    await expect(note.locator('.html-note svg text')).toHaveText('[image not shown]');

    await note.locator('.html-note figure svg').click();
    const drawing = window.locator('.html-note-lightbox');
    await expect(drawing.locator('.outside-banner')).toContainText(MENTION);
    await window.screenshot({ path: test.info().outputPath('outside-full-screen.png') });
    expect(requests).toEqual([]);
  });
});

test('an export asks for no image file and names each one', async () => {
  test.setTimeout(120_000);
  await withOutsideDocuments(async ({ app, window, outside, click }) => {
    await keepPrintedPage(app);
    for (const { name, viewer, images } of [
      {
        name: 'guide.md',
        viewer: '.note-modal',
        images: ['relative', 'absolute', 'inside', 'other computer'],
      },
      { name: 'form.mdx', viewer: '.mdx-modal', images: ['relative'] },
      { name: 'note.note.html', viewer: '.html-note-modal', images: ['relative', 'inside'] },
    ]) {
      await test.step(name, async () => {
        await click(name);
        const modal = window.locator(viewer);
        await expect(modal).toContainText('[image not shown: relative]');
        const requests = recordFileRequests(window);
        const exported = await exportsOf(app, modal, join(outside, 'exported.html'));
        expect(requests).toEqual([]);
        for (const html of exported) {
          for (const image of images) expect(html).toContain(`[image not shown: ${image}]`);
          expect(html).not.toMatch(/<ima?ge?\s(?![^>]*data:image)/);
        }
        await window.keyboard.press('Escape');
        await expect(modal).toHaveCount(0);
      });
    }
  });
});

test('a Mermaid diagram stays as its source, in the view and in the exports', async () => {
  test.setTimeout(120_000);
  await withOutsideDocuments(async ({ app, window, outside, click }) => {
    await keepPrintedPage(app);
    for (const { name, viewer, diagrams, exports } of [
      { name: 'drawn.md', viewer: '.note-modal', diagrams: 2, exports: 1 },
      { name: 'drawn.mdx', viewer: '.mdx-modal', diagrams: 3, exports: 1 },
      { name: 'drawn.note.html', viewer: '.html-note-modal', diagrams: 2, exports: 2 },
    ]) {
      await test.step(name, async () => {
        const requests = recordFileRequests(window);
        await click(name);
        const modal = window.locator(viewer);
        await expect(modal.getByRole('heading', { name: 'Diagrams', level: 1 })).toBeVisible();
        // Soft, so that a failure also says which image files were asked for.
        const mentions = modal.getByText(DIAGRAM_MENTION);
        await expect.soft(mentions).toHaveCount(diagrams);
        for (const mention of await mentions.all()) await expect(mention).toBeVisible();
        for (const source of ['flowchart LR', 'sequenceDiagram'])
          await expect.soft(modal.locator('pre', { hasText: source }).first()).toBeVisible();
        await expect.soft(modal.locator('pre svg')).toHaveCount(0);
        if (name === 'drawn.note.html')
          await expect(modal.getByRole('img', { name: 'Stored drawing' })).toBeVisible();
        await window.screenshot({ path: test.info().outputPath(`${name}.png`) });

        const exported = await exportsOf(app, modal, join(outside, 'drawn-export.html'));
        expect(exported).toHaveLength(exports);
        for (const html of exported) {
          expect.soft(html.split(DIAGRAM_MENTION)).toHaveLength(diagrams + 1);
          for (const source of ['flowchart LR', 'sequenceDiagram'])
            expect.soft(html).toContain(source);
          expect.soft(html).not.toContain('aria-roledescription');
        }
        expect.soft(requests).toEqual([]);
        await window.keyboard.press('Escape');
        await expect(modal).toHaveCount(0);
      });
    }
  });
});

test('a file that is gone or too large is refused in plain words', async () => {
  test.setTimeout(90_000);
  await withOutsideDocuments(async ({ window, outside, click }) => {
    const toast = window.locator('.toast');
    await click('large.md');
    await expect(toast).toHaveText(
      `Cannot open terminal document: The document is larger than 2 MB: ${join(outside, 'large.md')}`,
    );
    await toast.click();
    await click('gone.md', () => rm(join(outside, 'gone.md')));
    await expect(toast).toContainText('Cannot open terminal');
    await expect(toast).not.toContainText('remote method');
    await expect(window.locator('.outside-banner')).toHaveCount(0);
  });
});

test('a change of conception closes it without a question', async () => {
  test.setTimeout(90_000);
  const other = await mkdtemp(join(tmpdir(), 'other-conception-'));
  await mkdir(join(other, 'projects'));
  await mkdir(join(other, 'knowledge'));
  try {
    await withOutsideDocuments(async ({ app, window, click }) => {
      await click('form.mdx');
      await expect(window.locator('.outside-banner')).toBeVisible();
      await app.evaluate(
        ({ BrowserWindow }, target) =>
          BrowserWindow.getAllWindows()[0].webContents.send('menu-open-recent', target),
        other,
      );
      await expect
        .poll(() => window.evaluate(() => window.condash.getConceptionPath()))
        .toBe(other);
      await expect(window.locator('.outside-banner')).toHaveCount(0);
      await expect(window.getByRole('alertdialog')).toHaveCount(0);
    });
  } finally {
    await rm(other, { recursive: true, force: true });
  }
});
