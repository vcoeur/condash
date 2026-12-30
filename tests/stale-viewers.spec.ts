import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TreeEvent } from '../src/shared/types';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { breakFolderWatch } from './fixtures/folder-watch';
import { holdFirstCalls } from './fixtures/ipc-hold';
import { hideFocus, leaveAndComeBack } from './fixtures/window-focus';

/** The windows on visual notes, web pages, PDF and images follow their file by themselves. */

const lines = (count: number, word = 'line'): string =>
  Array.from({ length: count }, (_, index) => `<p>${word} number ${index}.</p>`).join('\n');

const NOTE = ({ intro = 'the old text', why = '' } = {}): string => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>A visual note</title>
<h1>A visual note</h1>
<p>${intro}</p>
<figure><pre class="mermaid">graph LR; Draft-->Review</pre><figcaption>Flow</figcaption></figure>
${lines(60)}
<fieldset class="question" name="parts">
  <legend>Which parts?</legend>
  <label><input type="checkbox" value="viewer"> Viewer</label>
  <label><input type="checkbox" value="export"> Export</label>
</fieldset>
<fieldset class="question" name="why">
  <legend>Why?</legend>
  <textarea>${why}</textarea>
</fieldset>
${lines(60, 'last')}
</html>
`;

const PLAN = ({ intro = 'the old text', why = '' } = {}): string => `---
title: A plan
kind: plan
---

# A plan

${intro}

\`\`\`mermaid
graph LR; Draft-->Review
\`\`\`

${Array.from({ length: 60 }, (_, index) => `line number ${index}.\n`).join('\n')}

<Svg id="drawing" caption="Drawing">

\`\`\`svg
<svg viewBox="0 0 40 20"><rect width="40" height="20" fill="#cde"/></svg>
\`\`\`

</Svg>

<QuestionForm id="form" questions={[{ id: "why", title: "Why", mode: "freeform"${why && `, answer: "${why}"`} }]} />

${Array.from({ length: 60 }, (_, index) => `last number ${index}.\n`).join('\n')}
`;

const PAGE = (title: string): string =>
  `<!doctype html><meta charset="utf-8"><h1>${title}</h1>${lines(200)}`;

const IMAGE = (width: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="40"><rect width="${width}" height="40" fill="#48c"/></svg>`;

/** One page of a single colour, given as red, green and blue from 0 to 1. */
function PDF(colour: string): string {
  const drawing = `${colour} rg 0 0 600 800 re f`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R >>',
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const start = text.length;
  return (
    `${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
  );
}

const FILES = {
  'visual.note.html': NOTE(),
  'plan.mdx': PLAN(),
  'page.html': PAGE('old page'),
  'drawing.svg': IMAGE(100),
  'sheet.pdf': PDF('1 0 0'),
};
type FileName = keyof typeof FILES;
const WINDOWS: Record<FileName, string> = {
  'visual.note.html': '.html-note-modal',
  'plan.mdx': '.mdx-modal',
  'page.html': '.html-modal',
  'drawing.svg': '.image-modal:not(.svg-lightbox)',
  'sheet.pdf': '.pdf-modal',
};

/** @param folder Where the files are, in `resources`. */
function withApp(
  body: (booted: BootedApp, fileOf: (name: FileName) => string) => Promise<void>,
  { folder = '.', files = {} }: { folder?: string; files?: Partial<typeof FILES> } = {},
): () => Promise<void> {
  return async () => {
    let directory = '';
    const booted = await bootApp({
      globalConfig: { autoSync: { enabled: false } },
      prepare: async (root) => {
        directory = join(root, 'resources', folder);
        await mkdir(directory, { recursive: true });
        for (const [name, content] of Object.entries({ ...FILES, ...files })) {
          await writeFile(join(directory, name), content);
        }
      },
    });
    try {
      await booted.window.setViewportSize({ width: 1280, height: 900 });
      await sendMenu(booted.app, 'show-resources');
      if (folder !== '.') {
        await booted.window.locator('.tree-dir-header', { hasText: folder }).click();
      }
      await body(booted, (name) => join(directory, name));
    } finally {
      await booted.cleanup();
    }
  };
}

async function open(page: Page, name: FileName): Promise<Locator> {
  await page
    .locator('.resources-card', { hasText: name })
    .locator('.resources-card-body')
    .first()
    .click();
  const modal = page.locator(WINDOWS[name]);
  await expect(modal).toBeVisible();
  return modal;
}

const notice = (modal: Locator, text: string): Locator =>
  modal.locator('.modal-head').getByText(text, { exact: true });
const reloadButton = (modal: Locator): Locator =>
  modal.locator('.modal-head').getByRole('button', { name: 'Reload', exact: true });

/** Run a script in the page of a preview. A page that hangs never answers. */
const inPreview = (app: ElectronApplication, script: string): Promise<unknown> =>
  app.evaluate(
    ({ webContents }, code) =>
      Promise.race([
        webContents
          .getAllWebContents()
          .find((contents) => contents.getType() === 'webview')
          ?.executeJavaScript(code)
          .catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]),
    script,
  );
const heading = (app: ElectronApplication): Promise<unknown> =>
  inPreview(app, `document.querySelector('h1')?.textContent`);

/** The colour in the middle of the window. */
const colourShown = (app: ElectronApplication): Promise<string> =>
  app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
    const { width, height } = image.getSize();
    const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    const [blue, green, red] = image.toBitmap().subarray(at, at + 3);
    return `${red},${green},${blue}`;
  });

/** Count from now on how often the page of a preview starts to load. */
async function countLoads(app: ElectronApplication): Promise<() => Promise<number>> {
  await app.evaluate(({ webContents }) => {
    const slot = globalThis as unknown as { loads: number };
    slot.loads = 0;
    webContents
      .getAllWebContents()
      .find((contents) => contents.getType() === 'webview')!
      .on('did-start-loading', () => (slot.loads += 1));
  });
  return () => app.evaluate(() => (globalThis as unknown as { loads: number }).loads);
}

const settled = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

const placeOf = async (modal: Locator, text: string): Promise<number> =>
  Math.round((await modal.getByText(text, { exact: true }).boundingBox())!.y);

/** Mark the page when the header of a window says anything about the disk. */
const watchNotices = (page: Page): Promise<void> =>
  page.evaluate(() => {
    new MutationObserver(() => {
      if (/on disk/.test(document.querySelector('.modal-head')?.textContent ?? '')) {
        document.documentElement.dataset.flashed = 'yes';
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });

/** Wait for the events of a file, from now on. */
async function eventsOf(page: Page, path: string): Promise<{ arrived: () => Promise<void> }> {
  await page.evaluate((wanted) => {
    delete document.documentElement.dataset.changed;
    const stop = window.condash.onTreeEvents((events) => {
      if (!events.some((event) => 'path' in event && event.path === wanted)) return;
      stop();
      document.documentElement.dataset.changed = 'yes';
    });
  }, path);
  return { arrived: () => page.locator('html[data-changed]').waitFor({ state: 'attached' }) };
}

for (const {
  name,
  content,
  scroller,
  field,
  saved,
  more,
  drawing,
  fullScreen,
  part,
  link,
  atTheEnd,
} of [
  {
    name: 'visual.note.html' as const,
    content: NOTE,
    scroller: '.html-note-frame',
    field: 'textarea',
    saved: '<textarea>mine</textarea>',
    more: 'more</p><p>more</p><p>the new text',
    drawing: 'pre.mermaid svg',
    fullScreen: '.html-note-lightbox',
    part: '<details><summary>More</summary><p>inside</p></details>',
    link: '<a href="https://example.com/x">a link</a>',
    atTheEnd: '</p><p>added at the end',
  },
  {
    name: 'plan.mdx' as const,
    content: PLAN,
    scroller: '.mdx-body',
    field: '.plan-answer-text',
    saved: 'answer: "mine"',
    // Another block moves those after it, whose ids are their position.
    more: 'more\n\n<Callout tone="info">\n\nmore\n\n</Callout>\n\nthe new text',
    drawing: '.plan-svg-card',
    fullScreen: '.svg-lightbox',
    part: '<Endpoint method="GET" path="/a" summary="More">\n\ninside\n\n</Endpoint>\n\n',
    link: '[a link](https://example.com/x)',
    atTheEnd: '\n\n<Callout tone="info">\n\nadded at the end\n\n</Callout>',
  },
]) {
  test.describe(name, () => {
    test(
      'updates by itself, and keeps the place, the focus and what is drawn',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        const diagram = modal.locator('pre.mermaid svg');
        await expect(diagram).toBeVisible();
        await diagram.evaluate((element: SVGElement) => (element.dataset.probe = 'same'));
        await modal.locator(field).focus();
        await modal.locator(scroller).evaluate((element) => (element.scrollTop = 1200));
        await settled(page);
        const before = await placeOf(modal, 'line number 50.');
        await writeFile(fileOf(name), content({ intro: more }));
        await expect(modal).toContainText('the new text');
        await settled(page);
        expect(Math.abs((await placeOf(modal, 'line number 50.')) - before)).toBeLessThanOrEqual(1);
        await expect(modal.locator(field)).toBeFocused();
        await expect(diagram).toHaveAttribute('data-probe', 'same');
        await expect(notice(modal, 'Changed on disk')).toHaveCount(0);

        await modal.getByRole('tab', { name: 'Source' }).click();
        await expect(modal.locator('.hljs')).toContainText('the new text');
        await writeFile(fileOf(name), content({ intro: 'the third text' }));
        await expect(modal.locator('.hljs')).toContainText('the third text');
      }),
    );

    // As vim saves it: with the last newline that the file did not have.
    const long = content()
      .replace(/(<p>)?line number 45\./, `${part}$&`)
      .replace('line number 49.', `${link} line number 49.`)
      .trimEnd();
    test(
      'keeps the place, the selection, the focus, a diagram and an open part when both ends change',
      withApp(
        async ({ window: page }, fileOf) => {
          const modal = await open(page, name);
          const diagram = modal.locator('pre.mermaid svg');
          await expect(diagram).toBeVisible();
          await diagram.evaluate((element: SVGElement) => (element.dataset.probe = 'same'));
          const opened = modal.locator('details', { hasText: 'More' });
          await opened.locator('summary').click();
          await expect(opened).toHaveAttribute('open');
          await modal.getByRole('link', { name: 'a link' }).evaluate((element: HTMLElement) => {
            const line = element.closest('p')!;
            line.scrollIntoView({ block: 'center' });
            element.focus({ preventScroll: true });
            getSelection()!.selectAllChildren(line.nextElementSibling!);
          });
          await settled(page);
          const before = await placeOf(modal, 'line number 50.');

          const next = `${long.replace('the old text', more).replace('last number 59.', `$&${atTheEnd}`)}\n`;
          await writeFile(fileOf(name), next);
          await expect(modal).toContainText('the new text');
          await expect(modal).toContainText('added at the end');
          await settled(page);
          const after = await placeOf(modal, 'line number 50.');
          expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
          await expect(modal.getByRole('link', { name: 'a link' })).toBeFocused();
          const selection = await modal
            .getByText('line number 50.', { exact: true })
            .evaluate((line) => {
              const root = line.getRootNode() as unknown as { getSelection(): Selection };
              return root.getSelection().toString();
            });
          expect(selection).toContain('line number 50.');
          await expect(diagram).toHaveAttribute('data-probe', 'same');
          await expect(opened).toHaveAttribute('open');

          await writeFile(fileOf(name), next.replace('inside', 'other words'));
          await expect(opened).toContainText('other words');
          await expect(opened).toHaveAttribute('open');
        },
        { files: { [name]: long } },
      ),
    );

    test(
      'keeps the place while a program empties the file and writes it again',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        await expect(modal.locator('pre.mermaid svg')).toBeVisible();
        await modal.locator(scroller).evaluate((element) => (element.scrollTop = 1200));
        await settled(page);
        const before = await placeOf(modal, 'line number 50.');
        await writeFile(fileOf(name), '');
        await expect(notice(modal, 'Changed on disk')).toBeVisible();
        await expect(modal).toContainText('the old text');
        await writeFile(fileOf(name), content({ intro: 'the new text' }));
        await expect(modal).toContainText('the new text');
        await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
        await settled(page);
        expect(Math.abs((await placeOf(modal, 'line number 50.')) - before)).toBeLessThanOrEqual(1);

        await writeFile(fileOf(name), '');
        await reloadButton(modal).click();
        await expect(modal).not.toContainText('the new text');
        await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
      }),
    );

    test(
      'draws a diagram that changed',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        await expect(modal.locator('pre.mermaid svg')).toContainText('Review');
        await writeFile(fileOf(name), content().replace('Draft-->Review', 'Draft-->Published'));
        await expect(modal.locator('pre.mermaid svg')).toContainText('Published');
      }),
    );

    test(
      'shows an answer written by someone else, and takes answers after it',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        const answer = modal.locator(field);
        await answer.fill('mine');
        await page.keyboard.press('Control+s');
        await expect.poll(() => readFile(fileOf(name), 'utf8')).toContain(saved);
        await writeFile(fileOf(name), content({ why: 'theirs' }));
        await expect(answer).toHaveValue('theirs');
        await answer.fill('mine');
        await page.keyboard.press('Control+s');
        await expect.poll(() => readFile(fileOf(name), 'utf8')).toContain(saved);
      }),
    );

    test(
      'an unsaved answer is not overwritten, and the text updates once it is undone',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        const answer = modal.locator(field);
        await answer.fill('mine');
        await writeFile(fileOf(name), content({ intro: 'the new text' }));
        await expect(notice(modal, 'Changed on disk')).toBeVisible();
        await expect(reloadButton(modal)).toBeVisible();
        await expect(answer).toHaveValue('mine');
        await expect(modal).toContainText('the old text');
        await answer.fill('');
        await expect(modal).toContainText('the new text');
        await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
      }),
    );

    test(
      'a save made here shows no notice and redraws nothing',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        const answer = modal.locator(field);
        await answer.evaluate((element) => (element.dataset.probe = 'same'));
        await watchNotices(page);
        const events = await eventsOf(page, fileOf(name));
        await answer.click();
        await page.keyboard.type('mie');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.type('n');
        await page.keyboard.press('Control+s');
        await expect.poll(() => readFile(fileOf(name), 'utf8')).toContain(saved);
        await events.arrived();
        await settled(page);
        await page.keyboard.type('!');
        await expect(answer).toHaveValue('min!e');
        await expect(answer).toBeFocused();
        await expect(answer).toHaveAttribute('data-probe', 'same');
        await expect(page.locator('html[data-flashed]')).toHaveCount(0);
      }),
    );

    test(
      'a read that ends after a save does not bring the old answer back',
      withApp(async ({ app, window: page }, fileOf) => {
        const modal = await open(page, name);
        const answer = modal.locator(field);
        await expect(answer).toBeVisible();
        const reads = await holdFirstCalls(app, 'readNote', 1);
        const change: TreeEvent = { kind: 'resources', op: 'change', path: fileOf(name) };
        await app.evaluate(({ BrowserWindow }, event) => {
          BrowserWindow.getAllWindows()[0].webContents.send('tree-events', [event]);
        }, change);
        await expect.poll(reads.count).toBe(1);
        await answer.fill('mine');
        await page.keyboard.press('Control+s');
        await expect.poll(() => readFile(fileOf(name), 'utf8')).toContain(saved);
        await expect(modal.locator('.modal-dirty')).toHaveCount(0);
        await reads.releaseWithOriginal(0);
        await expect.poll(reads.count).toBeGreaterThan(1);
        await settled(page);
        await expect(answer).toHaveValue('mine');
      }),
    );

    test(
      'a deleted file stays readable, and is followed when it is back',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        await expect(modal).toContainText('the old text');
        await unlink(fileOf(name));
        await expect(notice(modal, 'Deleted on disk')).toBeVisible();
        await expect(modal).toContainText('the old text');
        await writeFile(fileOf(name), content({ intro: 'back again' }));
        await expect(modal).toContainText('back again');
        await expect(notice(modal, 'Deleted on disk')).toHaveCount(0);
      }),
    );

    test(
      'says one thing when the file is deleted after a refused save',
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name);
        const problem = modal.locator('.modal-error');
        await modal.locator(field).fill('mine');
        await writeFile(fileOf(name), content({ intro: 'the new text' }));
        await expect(notice(modal, 'Changed on disk')).toBeVisible();
        await page.keyboard.press('Control+s');
        await expect(problem).toBeVisible();
        await unlink(fileOf(name));
        await expect(notice(modal, 'Deleted on disk')).toBeVisible();
        await expect(problem).toHaveText(
          'The file was deleted, so it cannot be saved. Copy your text first.',
        );
        await expect(modal.locator(field)).toHaveValue('mine');
      }),
    );

    test(
      'waits for the end of a drawing in full screen and of an export',
      withApp(async ({ app, window: page }, fileOf) => {
        const modal = await open(page, name);
        await modal.locator(drawing).click();
        await expect(page.locator(fullScreen)).toBeVisible();
        const first = await eventsOf(page, fileOf(name));
        await writeFile(fileOf(name), content({ intro: 'the new text' }));
        await first.arrived();
        await settled(page);
        await expect(page.locator(fullScreen)).toBeVisible();
        await expect(modal).toContainText('the old text');
        await page.keyboard.press('Escape');
        await expect(modal).toContainText('the new text');

        const exports = await holdFirstCalls(app, 'exportNotePdf', 1);
        await app.evaluate(({ dialog }) => {
          dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
        });
        await modal.getByRole('button', { name: 'Export as PDF' }).click();
        await expect.poll(exports.count).toBe(1);
        const second = await eventsOf(page, fileOf(name));
        await writeFile(fileOf(name), content({ intro: 'the third text' }));
        await second.arrived();
        await settled(page);
        await expect(modal).toContainText('the new text');
        await exports.releaseWithValue(0, null);
        await expect(modal).toContainText('the third text');
      }),
    );

    test(
      'follows its file in resources/local/ too, once a drawing in full screen is closed',
      withApp(
        async ({ window: page }, fileOf) => {
          const modal = await open(page, name);
          await modal.locator(field).fill('mine');
          await modal.locator(drawing).click();
          await expect(page.locator(fullScreen)).toBeVisible();
          await writeFile(fileOf(name), content({ intro: 'the new text' }));
          await page.keyboard.press('Escape');
          await expect(notice(modal, 'Changed on disk')).toBeVisible();
          await expect(modal).toContainText('the old text');
          await expect(modal.locator(field)).toHaveValue('mine');

          await modal.locator(field).fill('');
          await expect(modal).toContainText('the new text');
          await modal.locator(drawing).click();
          await expect(page.locator(fullScreen)).toBeVisible();
          await writeFile(fileOf(name), content({ intro: 'the third text' }));
          await page.keyboard.press('Escape');
          await expect(modal).toContainText('the third text');
        },
        { folder: 'local' },
      ),
    );
  });
}

test(
  'Reload of an HTML note keeps the unsaved answers and the place',
  withApp(async ({ window: page }, fileOf) => {
    const file = fileOf('visual.note.html');
    const modal = await open(page, 'visual.note.html');
    await modal.locator('textarea').fill('mine');
    await writeFile(file, NOTE({ intro: 'the new text' }));
    await reloadButton(modal).click();
    await expect(modal).toContainText('the new text');
    await expect(modal.locator('textarea')).toHaveValue('mine');
    const scrolled = modal.locator('.html-note-frame').evaluate((element) => element.scrollTop);
    expect(await scrolled).toBeGreaterThan(100);
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    await page.keyboard.press('Control+s');
    await expect.poll(() => readFile(file, 'utf8')).toContain('<textarea>mine</textarea>');
  }),
);

test(
  'Reload of a plan asks before it discards the unsaved answers',
  withApp(async ({ window: page }, fileOf) => {
    const modal = await open(page, 'plan.mdx');
    const answer = modal.locator('.plan-answer-text');
    const question = page.getByRole('alertdialog');
    await answer.fill('mine');
    await writeFile(fileOf('plan.mdx'), PLAN({ intro: 'the new text' }));
    await reloadButton(modal).click();
    await expect(question).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(answer).toHaveValue('mine');
    await reloadButton(modal).click();
    await question.getByRole('button', { name: /discard/i }).click();
    await expect(modal).toContainText('the new text');
    await expect(answer).toHaveValue('');
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
  }),
);

const FORM = (question: string): string =>
  `<QuestionForm questions={[{ id: "${question}", title: "${question}?", mode: "freeform" }]} />`;

test(
  'an answer to a form without an id never goes to another form',
  withApp(
    async ({ window: page }, fileOf) => {
      const file = fileOf('plan.mdx');
      const modal = await open(page, 'plan.mdx');
      const answerTo = (question: string): Locator =>
        modal.locator('.plan-question', { hasText: `${question}?` }).locator('textarea');
      await answerTo('first').fill('one');
      await page.keyboard.press('Control+s');
      await expect.poll(() => readFile(file, 'utf8')).toContain('answer: "one"');

      const saved = await readFile(file, 'utf8');
      await writeFile(file, saved.replace('the old text', `the new text\n\n${FORM('second')}`));
      await answerTo('second').fill('two');
      await page.keyboard.press('Control+s');
      await expect.poll(() => readFile(file, 'utf8')).toContain('answer: "two"');
      await expect(modal.locator('.modal-dirty')).toHaveCount(0);
      expect(await readFile(file, 'utf8')).toContain('answer: "one"');
      await expect(answerTo('first')).toHaveValue('one');
      await expect(answerTo('second')).toHaveValue('two');
    },
    { files: { 'plan.mdx': `---\ntitle: A plan\n---\n\nthe old text\n\n${FORM('first')}\n` } },
  ),
);

const AROUND = `<QuestionForm title="Decisions" questions={[/* to self */ { id: "why", title: "Why", mode: "freeform" }]}>

The text of the author.

</QuestionForm>
`;

test(
  'a save keeps the text of the author inside a form',
  withApp(
    async ({ window: page }, fileOf) => {
      const modal = await open(page, 'plan.mdx');
      await modal.locator('.plan-answer-text').fill('mine');
      await page.keyboard.press('Control+s');
      const saved = AROUND.replace('<QuestionForm', '<QuestionForm id="question-form-1"').replace(
        '"freeform"',
        '"freeform", answer: "mine"',
      );
      await expect.poll(() => readFile(fileOf('plan.mdx'), 'utf8')).toBe(saved);
      await expect(modal.locator('.modal-dirty')).toHaveCount(0);
      await expect(modal.locator('.plan-answer-text')).toHaveValue('mine');
    },
    { files: { 'plan.mdx': AROUND } },
  ),
);

const TWICE =
  '<QuestionForm id="form" questions={[{ id: "why", title: "Why", mode: "freeform", answer: "one", answer: "two" }]} />\n';

test(
  'a save that could damage the note writes nothing and keeps the answers',
  withApp(
    async ({ window: page }, fileOf) => {
      const modal = await open(page, 'plan.mdx');
      const answer = modal.locator('.plan-answer-text');
      await expect(answer).toHaveValue('two');
      await answer.fill('');
      await page.keyboard.press('Control+s');
      await expect(modal.getByRole('alert')).toContainText('nothing was written');
      await expect(modal.locator('.modal-dirty')).toBeVisible();
      await expect(answer).toHaveValue('');
      expect(await readFile(fileOf('plan.mdx'), 'utf8')).toBe(TWICE);
    },
    { files: { 'plan.mdx': TWICE } },
  ),
);

test(
  'a plan deleted with unsaved answers says so plainly, and Reload never drops them for nothing',
  withApp(async ({ app, window: page }, fileOf) => {
    const file = fileOf('plan.mdx');
    const modal = await open(page, 'plan.mdx');
    const answer = modal.locator('.plan-answer-text');
    const problem = modal.locator('.modal-error');
    const message = 'The file was deleted, so it cannot be saved. Copy your text first.';
    const discard = page.getByRole('alertdialog').getByRole('button', { name: /discard/i });
    await answer.fill('mine');
    await writeFile(file, PLAN({ intro: 'the new text' }));
    await reloadButton(modal).click();
    await expect(discard).toBeVisible();
    await unlink(file);
    await expect(notice(modal, 'Deleted on disk')).toBeVisible();
    await discard.click();
    await expect(discard).toHaveCount(0);
    await expect(problem).toHaveText(message);
    await expect(answer).toHaveValue('mine');
    await expect(reloadButton(modal)).toHaveCount(0);

    const writes = await holdFirstCalls(app, 'writeNote', 0);
    await answer.focus();
    await page.keyboard.press('Control+s');
    await expect.poll(writes.count).toBe(1);
    await expect(modal.getByRole('button', { name: 'Save answers' })).toBeEnabled();
    await expect(problem).toHaveText(message);

    // The earlier Discard was for another state of the file.
    await writeFile(file, PLAN({ intro: 'the third text' }));
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    await expect(problem).toHaveCount(0);
    await expect(answer).toHaveValue('mine');
    await reloadButton(modal).click();
    await discard.click();
    await expect(modal).toContainText('the third text');
    await expect(answer).toHaveValue('');
  }),
);

const BLOCKS = (mode: string, depth: number): string =>
  `<Diff filename="a.ts" before={"a"} after={"b"} mode="${mode}" />\n\n` +
  `<Json json={"{\\"one\\":{\\"two\\":{\\"three\\":1}}}"} collapsedDepth={${depth}} />\n`;

test(
  'the mode of a comparison and the depth of a JSON tree follow the file',
  withApp(
    async ({ window: page }, fileOf) => {
      const modal = await open(page, 'plan.mdx');
      await expect(modal.locator('.plan-diff-split')).toBeVisible();
      await expect(modal.getByText('two:')).toHaveCount(0);
      await writeFile(fileOf('plan.mdx'), BLOCKS('unified', 3));
      await expect(modal.locator('.plan-diff-split')).toHaveCount(0);
      await expect(modal.getByText('three:')).toBeVisible();
    },
    { files: { 'plan.mdx': BLOCKS('split', 1) } },
  ),
);

const TOO_DEEP = `<!doctype html><title>Deep</title>${'<div>'.repeat(2000)}`;

test(
  'a note that cannot be shown opens once its file is right',
  withApp(
    async ({ window: page }, fileOf) => {
      const file = fileOf('visual.note.html');
      const modal = await open(page, 'visual.note.html');
      await expect(modal.getByRole('alert')).toContainText('Could not open the note');
      await writeFile(file, NOTE({ intro: 'the new text' }));
      await expect(modal).toContainText('the new text');
      await expect(modal.getByRole('alert')).toHaveCount(0);

      await writeFile(file, TOO_DEEP);
      await expect(notice(modal, 'Changed on disk')).toBeVisible();
      await expect(modal).toContainText('the new text');
      await writeFile(file, NOTE({ intro: 'the third text' }));
      await expect(modal).toContainText('the third text');
      await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    },
    { files: { 'visual.note.html': TOO_DEEP } },
  ),
);

test.describe('a web page', () => {
  test(
    'loads again at the same place, also when it was read half written',
    withApp(async ({ app, window: page }, fileOf) => {
      const modal = await open(page, 'page.html');
      const scrolled = () => inPreview(app, 'scrollY');
      await expect.poll(() => heading(app)).toBe('old page');
      await inPreview(app, 'scrollTo(0, 1500)');
      await expect.poll(scrolled).toBe(1500);
      const whole = PAGE('new page');
      await writeFile(fileOf('page.html'), whole.slice(0, -1500));
      await expect.poll(() => heading(app)).toBe('new page');
      await expect.poll(scrolled).toBe(1500);
      await writeFile(fileOf('page.html'), whole);
      await expect.poll(() => inPreview(app, `document.querySelectorAll('p').length`)).toBe(200);
      await expect.poll(scrolled).toBe(1500);

      await modal.getByRole('tab', { name: 'Source' }).click();
      await expect(modal.locator('.html-source')).toContainText('new page');
      await writeFile(fileOf('page.html'), PAGE('third page'));
      await expect(modal.locator('.html-source')).toContainText('third page');
      await modal.getByRole('tab', { name: 'Rendered' }).click();
      await expect.poll(() => heading(app)).toBe('third page');
    }),
  );

  test(
    'keeps its place while a program empties the file and writes it again',
    withApp(async ({ app, window: page }, fileOf) => {
      const modal = await open(page, 'page.html');
      await expect.poll(() => heading(app)).toBe('old page');
      await inPreview(app, 'scrollTo(0, 1500)');
      await writeFile(fileOf('page.html'), '');
      await expect(notice(modal, 'Changed on disk')).toBeVisible();
      expect(await heading(app)).toBe('old page');
      await writeFile(fileOf('page.html'), PAGE('new page'));
      await expect.poll(() => heading(app)).toBe('new page');
      await expect.poll(() => inPreview(app, 'scrollY')).toBe(1500);
      await expect(notice(modal, 'Changed on disk')).toHaveCount(0);

      await writeFile(fileOf('page.html'), '');
      await reloadButton(modal).click();
      await expect.poll(() => inPreview(app, 'document.body.textContent')).toBe('');
      await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    }),
  );

  for (const [answer, script] of [
    ['throws', `throw new Error('no')`],
    ['is no number', 'return () => 1'],
  ]) {
    const hostile = `<script>Object.defineProperty(window, 'scrollY', { get() { ${script} } })</script>`;
    test(
      `loads again when the place it is asked for ${answer}`,
      withApp(
        async ({ app, window: page }, fileOf) => {
          await open(page, 'page.html');
          await expect.poll(() => heading(app)).toBe('old page');
          await writeFile(fileOf('page.html'), PAGE('new page'));
          await expect.poll(() => heading(app), { timeout: 15_000 }).toBe('new page');
          await writeFile(fileOf('page.html'), PAGE('third page'));
          await expect.poll(() => heading(app), { timeout: 15_000 }).toBe('third page');
        },
        { files: { 'page.html': `${PAGE('old page')}${hostile}` } },
      ),
    );
  }

  test(
    'says that its file was deleted, and keeps showing it',
    withApp(async ({ app, window: page }, fileOf) => {
      const modal = await open(page, 'page.html');
      await expect.poll(() => heading(app)).toBe('old page');
      await unlink(fileOf('page.html'));
      await expect(notice(modal, 'Deleted on disk')).toBeVisible();
      expect(await heading(app)).toBe('old page');
      await writeFile(fileOf('page.html'), PAGE('new page'));
      await expect.poll(() => heading(app)).toBe('new page');
      await expect(notice(modal, 'Deleted on disk')).toHaveCount(0);
    }),
  );

  test(
    'is not loaded again when its text is the same',
    withApp(async ({ app, window: page }) => {
      await open(page, 'page.html');
      await expect.poll(() => heading(app)).toBe('old page');
      await inPreview(app, `window.probe = 'same'`);
      const reads = await holdFirstCalls(app, 'readNote', 0);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('tree-events', [{ kind: 'unknown' }]);
      });
      await expect.poll(reads.count).toBe(1);
      await settled(page);
      expect(await inPreview(app, 'window.probe')).toBe('same');
    }),
  );
});

test(
  'a PDF loads again, also when it was read half written, and says when it is deleted',
  withApp(async ({ app, window: page }, fileOf) => {
    const file = fileOf('sheet.pdf');
    const modal = await open(page, 'sheet.pdf');
    await expect.poll(() => colourShown(app)).toBe('255,0,0');
    await writeFile(file, PDF('0 1 0'));
    await expect.poll(() => colourShown(app)).toBe('0,255,0');
    await writeFile(file, PDF('0 0 1').slice(0, 60));
    await expect.poll(() => colourShown(app)).not.toBe('0,255,0');
    await writeFile(file, PDF('0 0 1'));
    await expect.poll(() => colourShown(app)).toBe('0,0,255');
    await unlink(file);
    await expect(notice(modal, 'Deleted on disk')).toBeVisible();
    expect(await colourShown(app)).toBe('0,0,255');
    await writeFile(file, PDF('1 0 0'));
    await expect.poll(() => colourShown(app)).toBe('255,0,0');
    await expect(notice(modal, 'Deleted on disk')).toHaveCount(0);
  }),
);

test(
  'a PDF written again with the same content is not loaded again',
  withApp(async ({ app, window: page }, fileOf) => {
    const file = fileOf('sheet.pdf');
    await open(page, 'sheet.pdf');
    await expect.poll(() => colourShown(app)).toBe('255,0,0');
    const loads = await countLoads(app);
    const events = await eventsOf(page, file);
    await writeFile(file, PDF('1 0 0'));
    await events.arrived();
    await page.waitForTimeout(500);
    expect(await loads()).toBe(0);
    await writeFile(file, PDF('0 1 0'));
    await expect.poll(() => colourShown(app)).toBe('0,255,0');
  }),
);

test(
  'a PDF in knowledge/ loads again for its own changes only',
  withApp(async ({ app, window: page, conceptionDir }) => {
    const knowledge = join(conceptionDir, 'knowledge');
    const file = join(knowledge, 'sheet.pdf');
    await writeFile(file, PDF('1 0 0'));
    await writeFile(join(knowledge, 'sheets.md'), '# Sheets\n\n[the sheet](sheet.pdf)\n');
    await sendMenu(app, 'show-knowledge');
    await page.locator('.knowledge-card', { hasText: 'Sheets' }).click();
    await page.locator('.note-modal a', { hasText: 'the sheet' }).click();
    await expect.poll(() => colourShown(app)).toBe('255,0,0');
    const loads = await countLoads(app);
    const unnamed = page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          window.condash.onTreeEvents((events) => {
            if (events.some(({ kind }) => kind === 'unknown')) resolve();
          }),
        ),
    );
    await writeFile(join(knowledge, 'other.pdf'), PDF('0 0 1'));
    await unnamed;
    await page.waitForTimeout(500);
    expect(await loads()).toBe(0);
    await writeFile(file, PDF('0 1 0'));
    await expect.poll(() => colourShown(app)).toBe('0,255,0');
  }),
);

const imageWidth = (modal: Locator): Promise<number> =>
  modal.locator('.image-view').evaluate((image: HTMLImageElement) => image.naturalWidth);

test(
  'an image changes without a flash, also when it was read half written',
  withApp(async ({ window: page }, fileOf) => {
    const file = fileOf('drawing.svg');
    const modal = await open(page, 'drawing.svg');
    await expect.poll(() => imageWidth(modal)).toBe(100);
    await page.evaluate(() => {
      const watch = (): void => {
        const image = document.querySelector<HTMLImageElement>('.image-view');
        if (!image?.naturalWidth) document.documentElement.dataset.flashed = 'yes';
        requestAnimationFrame(watch);
      };
      watch();
    });
    await writeFile(file, IMAGE(200));
    await expect.poll(() => imageWidth(modal)).toBe(200);
    await writeFile(file, IMAGE(300).slice(0, 90));
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    expect(await imageWidth(modal)).toBe(200);
    await writeFile(file, IMAGE(300));
    await expect.poll(() => imageWidth(modal)).toBe(300);
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    await unlink(file);
    await expect(notice(modal, 'Deleted on disk')).toBeVisible();
    expect(await imageWidth(modal)).toBe(300);
    await expect(page.locator('html[data-flashed]')).toHaveCount(0);
  }),
);

test(
  'an image that could not be shown is once its file is whole, and is new when opened again',
  withApp(
    async ({ window: page }, fileOf) => {
      const file = fileOf('drawing.svg');
      const modal = await open(page, 'drawing.svg');
      await expect(modal.locator('.image-error')).toBeVisible();
      await writeFile(file, IMAGE(100));
      await expect.poll(() => imageWidth(modal)).toBe(100);
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
      const events = await eventsOf(page, file);
      await writeFile(file, IMAGE(200));
      await events.arrived();
      await open(page, 'drawing.svg');
      await expect.poll(() => imageWidth(modal)).toBe(200);
    },
    { files: { 'drawing.svg': IMAGE(100).slice(0, 90) } },
  ),
);

test(
  'a note that cannot be watched nor shown is checked once for each focus',
  withApp(
    async ({ app, window: page }, fileOf) => {
      await breakFolderWatch(app, 'refused');
      const modal = await open(page, 'visual.note.html');
      await expect(modal.getByRole('alert')).toContainText('Could not open the note');
      const reads = await holdFirstCalls(app, 'readNote', 0);
      await leaveAndComeBack(app);
      await expect.poll(reads.count).toBeGreaterThan(0);
      await page.waitForTimeout(500);
      expect(await reads.count()).toBeLessThanOrEqual(2);
      await leaveAndComeBack(app, () =>
        writeFile(fileOf('visual.note.html'), NOTE({ intro: 'the new text' })),
      );
      await expect(modal).toContainText('the new text');
    },
    { folder: 'local', files: { 'visual.note.html': TOO_DEEP } },
  ),
);

const textShown = async (_app: ElectronApplication, modal: Locator): Promise<unknown> =>
  (await modal.getByText(/^the (old|new|third) text$/).allTextContents())[0]?.split(' ')[1];

/** What each window shows of the first, the second and the third text of its file. */
const VERSIONS: Record<
  FileName,
  { texts: string[]; shown: (app: ElectronApplication, modal: Locator) => Promise<unknown> }
> = {
  'visual.note.html': {
    texts: ['the old text', 'the new text', 'the third text'].map((intro) => NOTE({ intro })),
    shown: textShown,
  },
  'plan.mdx': {
    texts: ['the old text', 'the new text', 'the third text'].map((intro) => PLAN({ intro })),
    shown: textShown,
  },
  'page.html': { texts: ['old', 'new', 'third'].map(PAGE), shown: (app) => heading(app) },
  'drawing.svg': {
    texts: ['100', '200', '300'].map((width) => IMAGE(Number(width))),
    shown: async (_app, modal) => String(await imageWidth(modal)),
  },
  'sheet.pdf': {
    texts: ['1 0 0', '0 1 0', '0 0 1'].map(PDF),
    shown: async (app) => (await colourShown(app)).replaceAll('255', '1').replaceAll(',', ' '),
  },
};
const EXPECTED: Record<FileName, string[]> = {
  'visual.note.html': ['old', 'new', 'third'],
  'plan.mdx': ['old', 'new', 'third'],
  'page.html': ['old', 'new', 'third'],
  'drawing.svg': ['100', '200', '300'],
  'sheet.pdf': ['1 0 0', '0 1 0', '0 0 1'],
};

for (const place of ['resources/local', 'local/ of a project']) {
  for (const name of Object.keys(FILES) as FileName[]) {
    test(
      `${name} in ${place} follows its file, also replaced, while the window keeps the focus`,
      withApp(
        async ({ app, window: page, conceptionDir }, fileOf) => {
          let file = fileOf(name);
          const { texts, shown } = VERSIONS[name];
          const [first, second, third] = EXPECTED[name];
          let modal: Locator;
          if (place === 'resources/local') {
            await hideFocus(app);
            modal = await open(page, name);
          } else {
            const local = join(conceptionDir, 'projects/2026-04/2026-04-26-sample/local/shots');
            await mkdir(local, { recursive: true });
            file = join(local, name);
            await writeFile(file, texts[0]);
            await hideFocus(app);
            await sendMenu(app, 'show-projects');
            await page.locator('.row .title-text', { hasText: 'Sample project' }).click();
            const files = page.locator('.project-preview:visible [data-section="files"]');
            for (const folder of ['local', 'shots']) {
              await files.locator('.file-tree-dir .file-tree-main', { hasText: folder }).click();
            }
            await files.getByRole('button', { name, exact: true }).click();
            modal = page.locator(WINDOWS[name]);
            await expect(modal).toBeVisible();
          }
          await expect.poll(() => shown(app, modal)).toBe(first);
          if (name === 'sheet.pdf') {
            // It goes back to page 1 when it loads: never for the same content.
            const loads = await countLoads(app);
            await writeFile(file, texts[0]);
            await page.waitForTimeout(1000);
            expect(await loads()).toBe(0);
          }
          await writeFile(file, texts[1]);
          await expect.poll(() => shown(app, modal)).toBe(second);
          for (const [version, expected] of [
            [2, third],
            [0, first],
          ] as const) {
            await writeFile(`${file}.tmp`, texts[version]);
            await rename(`${file}.tmp`, file);
            await expect.poll(() => shown(app, modal)).toBe(expected);
          }
          if (name === 'sheet.pdf') return;
          await rm(file);
          await expect(notice(modal, 'Deleted on disk')).toBeVisible();
          await writeFile(file, texts[1]);
          await expect.poll(() => shown(app, modal)).toBe(second);
        },
        { folder: 'local', files: { 'page.html': PAGE('old') } },
      ),
    );
  }
}

test(
  'the Resources pane lists what comes and goes in its local/ while it is on screen',
  withApp(
    async ({ app, window: page }, fileOf) => {
      const card = page.locator('.resources-card', { hasText: 'added.pdf' });
      const added = join(fileOf('page.html'), '..', 'added.pdf');
      await hideFocus(app);
      await expect(page.locator('.resources-card', { hasText: 'page.html' })).toBeVisible();
      await writeFile(added, PDF('1 0 0'));
      await expect(card).toBeVisible();
      await rm(added);
      await expect(card).toHaveCount(0);

      await sendMenu(app, 'show-projects');
      await writeFile(added, PDF('1 0 0'));
      await sendMenu(app, 'show-resources');
      await expect(card).toBeVisible();

      // Nothing is left out of the watcher any more once the folder itself is gone.
      const header = page.locator('.tree-dir-header', { hasText: 'local' });
      await expect(header).toBeVisible();
      await sendMenu(app, 'show-code');
      await expect(header).toHaveCount(0);
      await rm(join(added, '..'), { recursive: true });
      await sendMenu(app, 'show-resources');
      await expect(page.locator('.resources-pane')).toBeVisible();
      await expect(header).toHaveCount(0);
    },
    { folder: 'local' },
  ),
);
