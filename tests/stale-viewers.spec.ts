import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TreeEvent } from '../src/shared/types';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';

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

/** Run a script in the page of a preview. */
const inPreview = (app: ElectronApplication, script: string): Promise<unknown> =>
  app.evaluate(
    ({ webContents }, code) =>
      webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === 'webview')
        ?.executeJavaScript(code)
        .catch(() => undefined),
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

/** Leave the window of condash for another one, and come back. */
async function leaveAndComeBack(
  app: ElectronApplication,
  whileAway: () => Promise<void>,
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }) => {
    const [main] = BrowserWindow.getAllWindows();
    const left = new Promise((resolve) => main.once('blur', () => resolve(null)));
    const other = new BrowserWindow({ width: 200, height: 200 });
    Object.assign(globalThis, { otherWindow: other });
    other.focus();
    await left;
  });
  await whileAway();
  await app.evaluate(async ({ BrowserWindow }) => {
    const { otherWindow } = globalThis as unknown as { otherWindow: Electron.BrowserWindow };
    const main = BrowserWindow.getAllWindows().find((window) => window !== otherWindow)!;
    const back = new Promise((resolve) => main.once('focus', () => resolve(null)));
    otherWindow.destroy();
    main.focus();
    await back;
  });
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

for (const { name, content, scroller, field, saved, more, drawing, fullScreen } of [
  {
    name: 'visual.note.html' as const,
    content: NOTE,
    scroller: '.html-note-frame',
    field: 'textarea',
    saved: '<textarea>mine</textarea>',
    more: 'more</p><p>more</p><p>the new text',
    drawing: 'pre.mermaid svg',
    fullScreen: '.html-note-lightbox',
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
  'the files that are not watched are checked when the window gets the focus',
  withApp(
    async ({ app, window: page }, fileOf) => {
      const note = await open(page, 'visual.note.html');
      await expect(note).toContainText('the old text');
      await leaveAndComeBack(app, () =>
        writeFile(fileOf('visual.note.html'), NOTE({ intro: 'the new text' })),
      );
      await expect(note).toContainText('the new text');
      await page.keyboard.press('Escape');

      // Its page has the focus, so the app itself does not hear that it is back.
      const web = await open(page, 'page.html');
      await expect.poll(() => heading(app)).toBe('old page');
      await leaveAndComeBack(app, () => writeFile(fileOf('page.html'), PAGE('new page')));
      await expect.poll(() => heading(app)).toBe('new page');
      await web.getByRole('button', { name: 'Close', exact: true }).click();

      const image = await open(page, 'drawing.svg');
      await expect.poll(() => imageWidth(image)).toBe(100);
      await leaveAndComeBack(app, () => writeFile(fileOf('drawing.svg'), IMAGE(200)));
      await expect.poll(() => imageWidth(image)).toBe(200);
      await leaveAndComeBack(app, () => rm(fileOf('drawing.svg')));
      await expect(notice(image, 'Deleted on disk')).toBeVisible();
    },
    { folder: 'local' },
  ),
);
