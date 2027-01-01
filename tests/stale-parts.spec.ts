import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { chooseInBar, modeButton } from './fixtures/note-bar';

/** What a document on screen shows of other files follows them too: the images of a note and
 *  the files of a web page. So does a document whose folder went and came back. */

const IMAGE = (width: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="40"><rect width="${width}" height="40" fill="#48c"/></svg>`;

const lines = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `line number ${index}.`);

const MARKDOWN = `# A note\n\nthe old text\n\n![one](one.svg) ![two](two.svg)\n\n${lines(80).join('\n\n')}\n`;
const HTML_NOTE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>A visual note</title>
<h1>A visual note</h1>
<p>the old text</p>
<p><img src="one.svg" alt="one"> <img src="two.svg" alt="two"></p>
<svg viewBox="0 0 40 20" width="40" height="20"><image href="one.svg" width="40" height="20"/></svg>
<fieldset class="question" name="why"><legend>Why?</legend><textarea></textarea></fieldset>
${lines(80)
  .map((line) => `<p>${line}</p>`)
  .join('\n')}
</html>
`;
const PLAN = `---\ntitle: A plan\nkind: plan\n---\n\nthe old text\n\n![one](one.svg) ![two](two.svg)\n\n<QuestionForm id="form" questions={[{ id: "why", title: "Why", mode: "freeform" }]} />\n\n${lines(80).join('\n\n')}\n`;

const PAGE = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="parts/page.css">
<h1>a page</h1><input id="field"><img src="parts/one.svg"><script src="parts/page.js"></script>
${lines(200)
  .map((line) => `<p>${line}</p>`)
  .join('\n')}`;
const STYLE = (red: number): string => `h1 { color: rgb(${red}, 0, 0) }`;
const SCRIPT = (word: string): string => `document.documentElement.dataset.word = '${word}';`;

/** Pages of 600 by 800, each with its own shade of the colour. */
function PDF(pageCount: number, blue: number): string {
  const numbers = Array.from({ length: pageCount }, (_, index) => index);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${numbers.map((index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${pageCount} >>`,
    ...numbers.flatMap((index) => {
      const drawing = `${index / 20} 0.5 ${blue} rg 0 0 600 800 re f`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${4 + index * 2} 0 R >>`,
        `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
      ];
    }),
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return (
    `${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`
  );
}

const FILES = {
  'note.md': MARKDOWN,
  'visual.note.html': HTML_NOTE,
  'plan.mdx': PLAN,
  'one.svg': IMAGE(100),
  'page.html': PAGE,
  'parts/page.css': STYLE(10),
  'parts/page.js': SCRIPT('old'),
  'parts/one.svg': IMAGE(100),
  'sheet.pdf': PDF(12, 1),
};

type Body = (booted: BootedApp, fileOf: (name: string) => string) => Promise<void>;

function withApp(body: Body, folder = '.'): () => Promise<void> {
  return async () => {
    let directory = '';
    const booted = await bootApp({
      globalConfig: { autoSync: { enabled: false } },
      prepare: async (root) => {
        directory = join(root, 'resources', folder);
        await mkdir(join(directory, 'parts'), { recursive: true });
        for (const [name, content] of Object.entries(FILES)) {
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

async function open(page: Page, name: string, window: string): Promise<Locator> {
  await page
    .locator('.resources-card', { hasText: name })
    .locator('.resources-card-body')
    .first()
    .click();
  const modal = page.locator(window);
  await expect(modal).toBeVisible();
  return modal;
}

const notice = (modal: Locator, text: string): Locator =>
  modal.locator('.modal-head').getByText(text, { exact: true });

/** Written beside, then put in place at once, as most programs save. */
async function replace(file: string, content: string): Promise<void> {
  await writeFile(`${file}.tmp`, content);
  await rename(`${file}.tmp`, file);
}

const widthOf = (image: Locator): Promise<number> =>
  image.evaluate((element: HTMLImageElement) => (element.complete ? element.naturalWidth : -1));

for (const { name, window, scroller, field } of [
  { name: 'note.md', window: '.note-modal', scroller: '.modal-body', field: null },
  {
    name: 'visual.note.html',
    window: '.html-note-modal',
    scroller: '.html-note-frame',
    field: 'textarea',
  },
  { name: 'plan.mdx', window: '.mdx-modal', scroller: '.mdx-body', field: '.plan-answer-text' },
]) {
  for (const folder of ['.', 'local']) {
    test(
      `an image of ${name} in ${folder} follows its file, and nothing else of the note moves`,
      withApp(async ({ window: page }, fileOf) => {
        const modal = await open(page, name, window);
        const one = modal.getByRole('img', { name: 'one' });
        const two = modal.getByRole('img', { name: 'two' });
        await expect.poll(() => widthOf(one)).toBe(100);
        await expect.poll(() => widthOf(two)).toBe(0);
        if (field) await modal.locator(field).fill('mine');
        const paragraph = modal.getByText('line number 3.', { exact: true });
        await paragraph.evaluate((element: HTMLElement) => (element.dataset.probe = 'same'));
        await modal.locator(scroller).evaluate((element) => (element.scrollTop = 600));
        await one.evaluate((image: HTMLImageElement) => {
          const watch = (): void => {
            if (!image.isConnected || !image.naturalWidth) image.dataset.flashed = 'yes';
            if (!image.dataset.done) requestAnimationFrame(watch);
          };
          watch();
        });

        await writeFile(fileOf('one.svg'), IMAGE(200));
        await expect.poll(() => widthOf(one)).toBe(200);
        await replace(fileOf('one.svg'), IMAGE(300));
        await expect.poll(() => widthOf(one)).toBe(300);
        // Half a file does not take the place of the image.
        await writeFile(fileOf('one.svg'), IMAGE(350).slice(0, 90));
        await writeFile(fileOf('two.svg'), IMAGE(50));
        await expect.poll(() => widthOf(two)).toBe(50);
        expect(await widthOf(one)).toBe(300);
        await writeFile(fileOf('one.svg'), IMAGE(400));
        await expect.poll(() => widthOf(one)).toBe(400);
        expect(await one.getAttribute('data-flashed')).toBeNull();
        await one.evaluate((image: HTMLImageElement) => (image.dataset.done = 'yes'));
        if (name === 'visual.note.html') {
          await expect(modal.locator('svg image')).toHaveAttribute('href', /one\.svg\?v=\w+$/);
        }

        await unlink(fileOf('one.svg'));
        await expect.poll(() => widthOf(one)).toBe(0);
        await writeFile(fileOf('one.svg'), IMAGE(100));
        await expect.poll(() => widthOf(one)).toBe(100);

        await expect(paragraph).toHaveAttribute('data-probe', 'same');
        expect(await modal.locator(scroller).evaluate(({ scrollTop }) => scrollTop)).toBe(600);
        await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
        if (field) {
          await expect(modal.locator(field)).toHaveValue('mine');
          await page.keyboard.press('Control+s');
          await expect.poll(() => readFile(fileOf(name), 'utf8')).toContain('mine');
          expect(await readFile(fileOf(name), 'utf8')).not.toContain('?v=');
        }
      }, folder),
    );
  }
}

test(
  'an image that changed while its note was closed is new when the note opens',
  withApp(async ({ window: page }, fileOf) => {
    const modal = await open(page, 'note.md', '.note-modal');
    const one = modal.getByRole('img', { name: 'one' });
    await expect.poll(() => widthOf(one)).toBe(100);
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await writeFile(fileOf('one.svg'), IMAGE(200));
    await open(page, 'note.md', '.note-modal');
    await expect.poll(() => widthOf(one)).toBe(200);
    // The text of the note is drawn again, with the image as it is now.
    await writeFile(fileOf('note.md'), MARKDOWN.replace('![one]', 'the new text ![one]'));
    await expect(modal).toContainText('the new text');
    await expect.poll(() => widthOf(one)).toBe(200);
  }),
);

test(
  'the unsaved text of a note stays when one of its images changes, and the image is new after',
  withApp(async ({ window: page }, fileOf) => {
    const modal = await open(page, 'note.md', '.note-modal');
    const one = modal.getByRole('img', { name: 'one' });
    await expect.poll(() => widthOf(one)).toBe(100);
    await modeButton(modal, 'Edit').click();
    const editor = modal.locator('.cm-content');
    await editor.click();
    await page.keyboard.type('mine ');
    await writeFile(fileOf('one.svg'), IMAGE(200));
    // Told after the image, so the app has heard of the image once this one shows.
    await writeFile(fileOf('added.pdf'), PDF(1, 1));
    await expect(page.locator('.resources-card', { hasText: 'added.pdf' })).toHaveCount(1);
    await expect(editor).toContainText('mine');
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    // No image is on show while the text is edited: it follows its file once it is back.
    await page.keyboard.press('Control+s');
    await expect.poll(() => readFile(fileOf('note.md'), 'utf8')).toContain('mine');
    await modeButton(modal, 'Read').click();
    await expect(modal.locator('.md-rendered')).toContainText('mine');
    await expect.poll(() => widthOf(one)).toBe(200);
  }),
);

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
const colour = (app: ElectronApplication): Promise<unknown> =>
  inPreview(app, `getComputedStyle(document.querySelector('h1')).color`);
const word = (app: ElectronApplication): Promise<unknown> =>
  inPreview(app, 'document.documentElement.dataset.word');
const imageWidth = (app: ElectronApplication): Promise<unknown> =>
  inPreview(app, `document.querySelector('img').naturalWidth`);
const scrolled = (app: ElectronApplication): Promise<unknown> => inPreview(app, 'scrollY');
/** The page is the one that was marked: it was not loaded again. */
const isSamePage = (app: ElectronApplication): Promise<unknown> =>
  inPreview(app, `window.probe === 'same'`);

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

for (const folder of ['.', 'local']) {
  test(
    `a web page in ${folder} follows each file it loads, at the same place`,
    withApp(async ({ app, window: page }, fileOf) => {
      const modal = await open(page, 'page.html', '.html-modal');
      await expect.poll(() => colour(app)).toBe('rgb(10, 0, 0)');
      await inPreview(app, `scrollTo(0, 1500); window.probe = 'same'`);

      await writeFile(fileOf('parts/page.css'), STYLE(20));
      await expect.poll(() => colour(app)).toBe('rgb(20, 0, 0)');
      await replace(fileOf('parts/page.css'), STYLE(30));
      await expect.poll(() => colour(app)).toBe('rgb(30, 0, 0)');
      expect(await isSamePage(app)).toBe(true);
      expect(await scrolled(app)).toBe(1500);

      await writeFile(fileOf('parts/page.js'), SCRIPT('new'));
      await expect.poll(() => word(app)).toBe('new');
      await expect.poll(() => scrolled(app)).toBe(1500);
      await replace(fileOf('parts/one.svg'), IMAGE(200));
      await expect.poll(() => imageWidth(app)).toBe(200);
      await expect.poll(() => scrolled(app)).toBe(1500);
      await unlink(fileOf('parts/one.svg'));
      await expect.poll(() => imageWidth(app)).toBe(0);
      await writeFile(fileOf('parts/one.svg'), IMAGE(300));
      await expect.poll(() => imageWidth(app)).toBe(300);
      await expect.poll(() => scrolled(app)).toBe(1500);
      await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    }, folder),
  );
}

test(
  'a web page is not loaded for each file of a burst, and not for the same content',
  withApp(async ({ app, window: page }, fileOf) => {
    await open(page, 'page.html', '.html-modal');
    await expect.poll(() => colour(app)).toBe('rgb(10, 0, 0)');
    const loads = await countLoads(app);
    await writeFile(fileOf('parts/page.js'), SCRIPT('old'));
    await writeFile(fileOf('parts/page.css'), STYLE(10));
    await page.waitForTimeout(1500);
    expect(await loads()).toBe(0);

    await rm(fileOf('parts'), { recursive: true });
    await mkdir(fileOf('parts'));
    for (let index = 0; index < 200; index += 1) {
      await writeFile(fileOf(`parts/${index}.html`), `${index}`);
    }
    await writeFile(fileOf('parts/page.css'), STYLE(20));
    await writeFile(fileOf('parts/one.svg'), IMAGE(200));
    await writeFile(fileOf('page.html'), PAGE.replace('a page', 'the new page'));
    await writeFile(fileOf('parts/page.js'), SCRIPT('new'));
    await expect.poll(() => word(app)).toBe('new');
    await expect.poll(() => colour(app)).toBe('rgb(20, 0, 0)');
    expect(await inPreview(app, `document.querySelector('h1').textContent`)).toBe('the new page');
    await page.waitForTimeout(1500);
    // One, unless a slow machine tells the burst in parts that are far apart.
    expect(await loads()).toBeGreaterThanOrEqual(1);
    expect(await loads()).toBeLessThanOrEqual(4);
  }),
);

test(
  'a web page is updated once for files that are written one after the other',
  withApp(async ({ app, window: page }, fileOf) => {
    const names = Array.from({ length: 25 }, (_, index) => `parts/many-${index}.svg`);
    for (const name of names) await writeFile(fileOf(name), IMAGE(100));
    const images = names.map((name) => `<img src="${name}">`).join('');
    await writeFile(fileOf('page.html'), `<!doctype html><h1>many</h1>${images}`);
    await open(page, 'page.html', '.html-modal');
    const widths = (): Promise<unknown> =>
      inPreview(app, `[...new Set([...document.images].map((one) => one.naturalWidth))].join()`);
    await expect.poll(widths).toBe('100');
    const loads = await countLoads(app);
    // Close enough for the page to wait, too far apart to be told together.
    for (const name of names) {
      await writeFile(fileOf(name), IMAGE(200));
      await page.waitForTimeout(100);
    }
    await expect.poll(widths).toBe('200');
    // One, or a few when a slow machine tells them late. Without the wait: eight.
    expect(await loads()).toBeLessThanOrEqual(4);
  }),
);

const shownText = (app: ElectronApplication): Promise<unknown> =>
  inPreview(app, `document.body?.innerText.trim() ?? ''`);
const heading = (app: ElectronApplication): Promise<unknown> =>
  inPreview(app, `document.querySelector('h1')?.textContent`);

/** Have the page's file emptied as main is about to read it for the next load of the page.
 *  What main reads meanwhile for another reason still finds the text. */
const emptyAtNextLoad = (app: ElectronApplication, file: string): Promise<void> =>
  app.evaluate(({ net }, path) => {
    const fs = (process as any).getBuiltinModule('node:fs');
    const { readFile } = fs.promises;
    const { fetch } = net;
    const empty = async (): Promise<void> => {
      fs.promises.readFile = readFile;
      net.fetch = fetch;
      await new Promise((resolve) => setTimeout(resolve, 300));
      fs.writeFileSync(path, '');
    };
    fs.promises.readFile = async (...args: unknown[]) => {
      // The app reads the text of a file with an encoding.
      if (args[0] === path && args.length === 1) await empty();
      return readFile(...args);
    };
    net.fetch = async (...args) => {
      if (String(args[0]).endsWith(path)) await empty();
      return fetch(...args);
    };
  }, file);

test(
  'a web page whose file is empty while it is written stays, and is whole after',
  withApp(async ({ app, window: page }, fileOf) => {
    const report = '<!doctype html><h1>report</h1><script src="parts/page.js"></script>';
    await writeFile(fileOf('page.html'), report);
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => word(app)).toBe('old');

    // As `python report.py > page.html`: the shell empties the file, then a chart is written.
    await writeFile(fileOf('page.html'), '');
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    await writeFile(fileOf('parts/page.js'), SCRIPT('new'));
    await writeFile(fileOf('added.pdf'), PDF(1, 1));
    await expect(page.locator('.resources-card', { hasText: 'added.pdf' })).toHaveCount(1);
    await page.waitForTimeout(1000);
    expect(await shownText(app)).toBe('report');
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    await writeFile(fileOf('page.html'), report);
    await expect.poll(() => word(app)).toBe('new');
    expect(await shownText(app)).toBe('report');
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);

    // Loads that fall on the moment when the file is empty, then gone. The page has gone to
    // one of its parts, which its address then names.
    await inPreview(app, `window.probe = 'same'; location.hash = 'part'`);
    const loads = await countLoads(app);
    const loadAgain = (): Promise<void> =>
      app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .find((contents) => contents.getType() === 'webview')!
          .reload(),
      );
    await writeFile(fileOf('page.html'), '');
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    await loadAgain();
    await expect.poll(loads).toBe(1);
    await page.waitForTimeout(500);
    expect(await isSamePage(app)).toBe(true);
    await unlink(fileOf('page.html'));
    await expect(notice(modal, 'Deleted on disk')).toBeVisible();
    await loadAgain();
    await expect.poll(loads).toBe(2);
    await page.waitForTimeout(500);
    expect(await isSamePage(app)).toBe(true);
    await writeFile(fileOf('page.html'), report);
    await expect(notice(modal, 'Deleted on disk')).toHaveCount(0);
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    expect(await shownText(app)).toBe('report');

    // One that stays empty shows as empty once it is asked for, and follows its file again.
    await writeFile(fileOf('page.html'), '');
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    await modal.locator('.modal-head').getByRole('button', { name: 'Reload', exact: true }).click();
    await expect.poll(() => shownText(app)).toBe('');
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    await writeFile(fileOf('page.html'), report);
    await expect.poll(() => shownText(app)).toBe('report');
  }),
);

test(
  'a web page whose file is emptied as it loads again stays as it is, time after time',
  withApp(async ({ app, window: page }, fileOf) => {
    test.slow();
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => word(app)).toBe('old');
    await inPreview(app, 'scrollTo(0, 1500)');
    let lastWord = 'old';
    for (const nextWord of ['one', 'two', 'three', 'four', 'five']) {
      // Written by a script, or the page would not be loaded again.
      await inPreview(app, `document.querySelector('#field').value = 'mine'; probe = 'same'`);
      await emptyAtNextLoad(app, fileOf('page.html'));
      await writeFile(fileOf('parts/page.js'), SCRIPT(nextWord));
      await expect.poll(() => readFile(fileOf('page.html'), 'utf8')).toBe('');
      await expect(notice(modal, 'Changed on disk')).toBeVisible();
      expect(await isSamePage(app)).toBe(true);
      expect(await word(app)).toBe(lastWord);
      expect(await scrolled(app)).toBe(1500);
      expect(await inPreview(app, `document.querySelector('#field').value`)).toBe('mine');

      // The text that it had before: only the script is new.
      await writeFile(fileOf('page.html'), PAGE);
      await expect.poll(() => word(app)).toBe(nextWord);
      await expect.poll(() => scrolled(app)).toBe(1500);
      await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
      lastWord = nextWord;
    }
  }),
);

test(
  'a web page that opened from an empty file is filled by the text that was there before',
  withApp(async ({ app, window: page }, fileOf) => {
    await emptyAtNextLoad(app, fileOf('page.html'));
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => readFile(fileOf('page.html'), 'utf8')).toBe('');
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    expect(await shownText(app)).toBe('');
    await writeFile(fileOf('page.html'), PAGE);
    await expect.poll(() => heading(app)).toBe('a page');
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
  }),
);

test(
  'the empty file of a web page is an answer of its own for each webview that asks at once',
  withApp(async ({ app, window: page }, fileOf) => {
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => word(app)).toBe('old');
    await inPreview(app, `window.probe = 'same'`);
    await writeFile(fileOf('page.html'), '');
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    await app.evaluate(({ app: electron, webContents }) => {
      const shown = webContents.getAllWebContents().find((one) => one.getType() === 'webview')!;
      const slot = globalThis as unknown as { shown: typeof shown; seconds: (typeof shown)[] };
      slot.shown = shown;
      slot.seconds = [];
      electron.on('web-contents-created', (_event, second) => {
        slot.seconds.push(second);
        second.once('did-start-loading', () => shown.reload());
      });
    });
    const loads = await countLoads(app);
    for (let turn = 0; turn < 10; turn += 1) {
      await page.evaluate(() => {
        const second = document.createElement('webview');
        second.id = 'second';
        second.setAttribute('src', document.querySelector('webview')!.getAttribute('src')!);
        document.body.append(second);
      });
      const pages = (): Promise<unknown> =>
        app.evaluate(async (_electron, index) => {
          const { shown, seconds } = globalThis as unknown as {
            shown: Electron.WebContents;
            seconds: Electron.WebContents[];
          };
          if (!seconds[index] || seconds[index].isLoading() || shown.isLoading()) return 'loading';
          const isKept = await shown.executeJavaScript(`window.probe === 'same'`);
          return { isKept, secondHasPage: seconds[index].mainFrame.url.endsWith('/page.html') };
        }, turn);
      await expect.poll(loads).toBe(turn + 1);
      await expect.poll(pages).toEqual({ isKept: true, secondHasPage: true });
      await page.evaluate(() => document.querySelector('#second')!.remove());
    }
  }),
);

/** @returns Each first line that the page showed while `work` ran: '' when it was blank. */
async function shownDuring(
  app: ElectronApplication,
  work: () => Promise<void>,
): Promise<Set<string>> {
  const shown = new Set<string>();
  let isDone = false;
  const look = async (): Promise<void> => {
    while (!isDone) {
      // A page that is replaced while it is asked may never answer.
      const patience = new Promise((resolve) => setTimeout(resolve, 1000));
      shown.add(String(await Promise.race([shownText(app), patience])).split('\n')[0]);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const looking = look();
  await work();
  isDone = true;
  await looking;
  return shown;
}

test(
  'a web page is not loaded from its file when that was emptied just before',
  withApp(async ({ app, window: page }, fileOf) => {
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => word(app)).toBe('old');
    await inPreview(app, 'scrollTo(0, 1500)');

    await writeFile(fileOf('parts/page.js'), SCRIPT('new'));
    // The load for the script comes about now, before the app is told that the page is empty.
    await page.waitForTimeout(600);
    await writeFile(fileOf('page.html'), '');
    const shown = await shownDuring(app, () => page.waitForTimeout(2000));
    expect(shown).not.toContain('');
    await expect(notice(modal, 'Changed on disk')).toBeVisible();

    await writeFile(fileOf('page.html'), PAGE);
    await expect.poll(() => word(app)).toBe('new');
    await expect.poll(() => scrolled(app)).toBe(1500);
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
  }),
);

test(
  'a web page that is made again and again is never blank, and keeps its place',
  withApp(async ({ app, window: page }, fileOf) => {
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => word(app)).toBe('old');
    await inPreview(app, 'scrollTo(0, 1500)');

    // As `while true; do ./report.sh > page.html; sleep 0.6; done`, whose script takes 1 s.
    const pauses = [500, 600, 700, 600];
    const shown = await shownDuring(app, async () => {
      for (const [index, pause] of pauses.entries()) {
        await writeFile(fileOf('page.html'), '');
        await page.waitForTimeout(1000);
        await writeFile(fileOf('page.html'), PAGE.replace('a page', `turn ${index + 1}`));
        await page.waitForTimeout(pause);
      }
    });
    expect(shown).not.toContain('');
    await expect.poll(() => heading(app)).toBe(`turn ${pauses.length}`);
    await expect.poll(() => scrolled(app)).toBe(1500);
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
  }),
);

test(
  'a web page follows a file that it names with two slashes',
  withApp(async ({ app, window: page }, fileOf) => {
    await writeFile(fileOf('page.html'), '<h1>page</h1><script src="parts//page.js"></script>');
    await open(page, 'page.html', '.html-modal');
    await expect.poll(() => word(app)).toBe('old');
    await writeFile(fileOf('parts/page.js'), SCRIPT('new'));
    await expect.poll(() => word(app)).toBe('new');
  }),
);

test(
  'a web page in which something is typed is not loaded again until Reload',
  withApp(async ({ app, window: page }, fileOf) => {
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => colour(app)).toBe('rgb(10, 0, 0)');
    await inPreview(app, `document.querySelector('#field').focus()`);
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === 'webview')!
        .insertText('mine'),
    );
    const field = (): Promise<unknown> => inPreview(app, `document.querySelector('#field').value`);
    await expect.poll(field).toBe('mine');

    await writeFile(fileOf('parts/page.css'), STYLE(20));
    await expect.poll(() => colour(app)).toBe('rgb(20, 0, 0)');
    expect(await field()).toBe('mine');
    await writeFile(fileOf('parts/page.js'), SCRIPT('new'));
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    expect(await field()).toBe('mine');
    await inPreview(app, 'scrollTo(0, 1500)');
    await modal.locator('.modal-head').getByRole('button', { name: 'Reload', exact: true }).click();
    await expect.poll(() => word(app)).toBe('new');
    await expect.poll(() => scrolled(app)).toBe(1500);
    await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
  }),
);

/** Hold the time limits of 5 s that the app gives to a page.
 *  @returns `count`, those held so far, and `end`, which lets them all pass. */
async function holdPatience(
  page: Page,
): Promise<{ count: () => Promise<number>; end: () => Promise<void> }> {
  await page.evaluate(() => {
    const slot = window as unknown as { limits: (() => void)[] };
    slot.limits = [];
    const { setTimeout: start } = window;
    window.setTimeout = ((work: () => void, wait?: number, ...rest: unknown[]) =>
      wait === 5000 ? slot.limits.push(work) : start(work, wait, ...rest)) as typeof setTimeout;
  });
  return {
    count: () => page.evaluate(() => (window as unknown as { limits: unknown[] }).limits.length),
    end: () =>
      page.evaluate(() => {
        const { limits } = window as unknown as { limits: (() => void)[] };
        for (const pass of limits.splice(0)) pass();
      }),
  };
}

test(
  'a web page follows its file after a Reload that came too late for the page before it',
  withApp(async ({ app, window: page }, fileOf) => {
    await page.evaluate(() => {
      const told = ((window as any).told = [] as number[]);
      (window as any).condash.onPageFiles(({ webContentsId }: { webContentsId: number }) => {
        if (!told.includes(webContentsId)) told.push(webContentsId);
      });
    });
    const toldPages = (): Promise<number> => page.evaluate(() => (window as any).told.length);
    const write = (version: string): Promise<void> =>
      writeFile(fileOf('page.html'), `<!doctype html><h1>${version}</h1>`);
    await write('one');
    const modal = await open(page, 'page.html', '.html-modal');
    await expect.poll(() => heading(app)).toBe('one');
    await expect.poll(toldPages).toBe(1);

    const patience = await holdPatience(page);
    await inPreview(app, 'void setTimeout(() => { while (true); })');
    await write('two');
    await expect.poll(patience.count).toBe(1);
    await patience.end();
    await expect(notice(modal, 'Changed on disk')).toBeVisible();
    // The update for "two" can come twice, and holds a limit each time.
    const heldBefore = await patience.count();
    await modal.locator('.modal-head').getByRole('button', { name: 'Reload', exact: true }).click();
    await expect.poll(patience.count).toBeGreaterThan(heldBefore);

    await chooseInBar(modal, 'Show source');
    await expect(modal.locator('.html-source')).toContainText('two');
    const webviews = (): Promise<number> =>
      app.evaluate(
        ({ webContents }) =>
          webContents.getAllWebContents().filter((one) => one.getType() === 'webview').length,
      );
    await expect.poll(webviews).toBe(0);
    await chooseInBar(modal, 'Hide source');
    await expect.poll(() => heading(app)).toBe('two');
    await expect.poll(toldPages).toBe(2);
    await patience.end();

    for (const version of ['three', 'four', 'five']) {
      await write(version);
      await expect.poll(() => heading(app)).toBe(version);
      await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    }
  }),
);

interface Place {
  page: number;
  zoom: number;
  /** From the top of the page, before the zoom. */
  top: number;
  pageCount: number;
}
/** Run a script in the PDF viewer, which has a frame of its own. */
const inViewer = <T>(app: ElectronApplication, script: string): Promise<T | undefined> =>
  app.evaluate(async ({ webContents }, code) => {
    try {
      const guest = webContents.getAllWebContents().find((one) => one.getType() === 'webview');
      const viewer = guest?.mainFrame.framesInSubtree.find(({ url }) =>
        url.startsWith('chrome-extension:'),
      );
      return await Promise.race([
        viewer?.executeJavaScript(code),
        // No answer ever comes from a viewer that a new load replaces meanwhile.
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
    } catch {
      return undefined;
    }
  }, script) as Promise<T | undefined>;
const placeIn = (app: ElectronApplication): Promise<Place | undefined> =>
  inViewer<Place>(
    app,
    `(() => {
      const { viewport, docLength_: pageCount } = document.querySelector('pdf-viewer');
      const page = viewport.getMostVisiblePage();
      const zoom = viewport.getZoom();
      return { page: page + 1, zoom, top: Math.round(-viewport.getPageScreenRect(page).y / zoom), pageCount };
    })()`,
  );

for (const folder of ['.', 'local']) {
  test(
    `a PDF in ${folder} that changes keeps its page, the place in it and the zoom`,
    withApp(async ({ app, window: page }, fileOf) => {
      const file = fileOf('sheet.pdf');
      const modal = await open(page, 'sheet.pdf', '.pdf-modal');
      await expect.poll(async () => (await placeIn(app))?.pageCount).toBe(12);
      await inViewer(
        app,
        `(() => { const { viewport } = document.querySelector('pdf-viewer');
          viewport.setZoom(1.5); viewport.goToPage(6);
          viewport.setPosition({ x: 0, y: viewport.position.y + 150 }); })()`,
      );
      const before = await placeIn(app);
      expect(before).toMatchObject({ page: 7, zoom: 1.5, pageCount: 12 });

      await writeFile(file, PDF(11, 0));
      await expect.poll(() => placeIn(app)).toEqual({ ...before, pageCount: 11 });
      await replace(file, PDF(10, 1));
      await expect.poll(() => placeIn(app)).toEqual({ ...before, pageCount: 10 });
      await unlink(file);
      await expect(notice(modal, 'Deleted on disk')).toBeVisible();
      await writeFile(file, PDF(9, 0));
      await expect.poll(() => placeIn(app)).toEqual({ ...before, pageCount: 9 });
      await expect(notice(modal, 'Deleted on disk')).toHaveCount(0);

      await writeFile(file, PDF(4, 1));
      await expect.poll(() => placeIn(app)).toMatchObject({ page: 4, zoom: 1.5, pageCount: 4 });
    }, folder),
  );
}

/** One page with a large text field. */
const FORM = (blue: number): string => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Annots [4 0 R] /Contents 6 0 R >>',
    '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /F 4 /P 3 0 R /Rect [50 50 550 750] /DA (/Helv 12 Tf 0 g) >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length 30 >>\nstream\n0.5 0.5 ${blue} rg 0 0 600 20 re f    \nendstream`,
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return `${text}xref\n0 7\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`;
};

/** What the viewer says of the form field that has the focus: `text` or `none`. */
const fieldFocus = (app: ElectronApplication): Promise<unknown> =>
  inViewer(app, `document.querySelector('pdf-viewer').formFieldFocus_`);

for (const { state, isFieldLeft } of [
  { state: 'is being filled in', isFieldLeft: false },
  { state: 'was filled in', isFieldLeft: true },
]) {
  test(
    `a PDF in which a form ${state} is not loaded again until Reload`,
    withApp(async ({ app, window: page }, fileOf) => {
      const file = fileOf('sheet.pdf');
      await writeFile(file, FORM(1));
      const modal = await open(page, 'sheet.pdf', '.pdf-modal');
      await expect.poll(async () => (await placeIn(app))?.pageCount).toBe(1);
      await inViewer(app, `document.querySelector('pdf-viewer').dataset.probe = 'same'`);
      const isSameViewer = (): Promise<unknown> =>
        inViewer(app, `document.querySelector('pdf-viewer').dataset.probe === 'same'`);

      const box = (await modal.locator('webview').boundingBox())!;
      // The viewer takes no click until it has drawn the page.
      await expect(async () => {
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        expect(await fieldFocus(app)).toBe('text');
      }).toPass();
      await page.keyboard.type('mine');
      if (isFieldLeft) {
        await page.keyboard.press('Tab');
        await expect.poll(() => fieldFocus(app)).toBe('none');
      }

      await writeFile(file, FORM(0));
      await expect(notice(modal, 'Changed on disk')).toBeVisible();
      expect(await isSameViewer()).toBe(true);
      await modal
        .locator('.modal-head')
        .getByRole('button', { name: 'Reload', exact: true })
        .click();
      await expect.poll(isSameViewer).toBe(false);
      await expect(notice(modal, 'Changed on disk')).toHaveCount(0);
    }),
  );
}

test(
  'what is on screen follows its files again after its folder went and came back',
  withApp(async ({ window: page, conceptionDir }, fileOf) => {
    const resources = join(conceptionDir, 'resources');
    const away = join(conceptionDir, 'away');
    const modal = await open(page, 'note.md', '.note-modal');
    const one = modal.getByRole('img', { name: 'one' });
    await expect.poll(() => widthOf(one)).toBe(100);
    await rename(resources, away);
    await expect(notice(modal, 'Deleted on disk')).toBeVisible();
    await rename(away, resources);
    await expect(notice(modal, 'Deleted on disk')).toHaveCount(0);

    await writeFile(fileOf('note.md'), MARKDOWN.replace('the old text', 'the new text'));
    await expect(modal).toContainText('the new text');
    await writeFile(fileOf('one.svg'), IMAGE(200));
    await expect.poll(() => widthOf(one)).toBe(200);
    await page.keyboard.press('Escape');
    await writeFile(fileOf('added.pdf'), PDF(1, 1));
    await expect(page.locator('.resources-card', { hasText: 'added.pdf' })).toBeVisible();
  }),
);
