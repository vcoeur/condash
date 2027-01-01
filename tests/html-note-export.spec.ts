import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { parseAnswerText } from '../src/shared/html-note/answer-text';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import {
  ACTIVE_ELEMENTS,
  HOSTILE_DIAGRAMS,
  HOSTILE_DIAGRAMS_NOTE,
} from './fixtures/mermaid-hostile';
import { chooseInBar } from './fixtures/note-bar';

/** An HTML note exported to one file, from the app and from the CLI, then opened in a browser. */

const CLI = resolve(__dirname, '..', 'dist-cli', 'condash.cjs');
const HOSTILE = resolve(__dirname, 'fixtures', 'html-notes', 'hostile');
/** The exported file and its pictures, to look at. */
const SHOTS = resolve(__dirname, 'screenshots-out', 'html-note-export');
const DEMO = resolve(__dirname, 'fixtures', 'conception-demo');
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/p7Q3LQAAAABJRU5ErkJggg==',
  'base64',
);

const NOTE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="condash-note" content="review">
<title>Everything an "export" holds</title>
<style>.own { letter-spacing: 3px }</style>
<h1>Everything an export holds</h1>
<p class="lead">With <a href="#questions">questions</a>, <a href="../private%20plans/budget.md">a private
  file</a> and <a href="https://example.com/">a web page</a>.</p>
<p class="own">Own rule.</p>
<p><img id="inside" src="inside%20image.png" alt="A pixel"> <img src="gone.png" alt="A lost picture">
  <img id="embedded" src="
  data:	image/png;base64,${PIXEL.toString('base64')}" alt="Embedded"></p>
<pre><code class="language-ts">

export const size: number = 2;</code></pre>
<figure>
  <pre class="mermaid">sequenceDiagram
  Alice->>Bob: Hello
  Bob-->>Alice: Hi</pre>
  <figcaption>Two people talk</figcaption>
</figure>
<figure>
  <svg viewBox="0 0 400 100"><a href="../private%20plans/budget.md"><text x="20" y="35">Budget</text></a><rect class="box" x="150" y="20" width="100" height="40"/></svg>
  <figcaption>A box</figcaption>
</figure>
<p style="height: 1500px">A long page.</p>
<h2 id="questions">Questions</h2>
<fieldset class="question" name="parts">
  <legend>Which parts?</legend>
  <label><input type="checkbox" value="viewer" checked> Viewer</label>
  <label><input type="checkbox" value="export"> Export</label>
</fieldset>
<fieldset class="question" name="why">
  <legend>Why?</legend>
  <textarea></textarea>
</fieldset>
</html>
`;

async function bootWithNotes(files: Record<string, string | Buffer>): Promise<BootedApp> {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const resources = join(conceptionDir, 'resources');
      await mkdir(resources, { recursive: true });
      for (const [name, content] of Object.entries(files)) {
        await writeFile(join(resources, name), content);
      }
    },
  });
  await booted.app.evaluate(({ dialog }) => {
    const messages: string[] = [];
    (globalThis as { shownMessages?: string[] }).shownMessages = messages;
    dialog.showMessageBox = (async (options: { detail?: string }) => {
      messages.push(options.detail ?? '');
      return { response: 0, checkboxChecked: false };
    }) as never;
  });
  await sendMenu(booted.app, 'show-resources');
  return booted;
}

/** Open a note in the app, change it if asked, and press the export button. */
async function exportFromApp(
  { app, window }: BootedApp,
  name: string,
  output: string,
  beforeExport: () => Promise<void> = async () => {},
): Promise<void> {
  await window
    .locator('.resources-card', { has: window.getByText(name, { exact: true }) })
    .locator('.resources-card-body')
    .click();
  const modal = window.locator('.html-note-modal');
  await expect(modal.locator('.html-note')).toBeAttached();
  await beforeExport();
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as never;
  }, output);
  await chooseInBar(modal, 'Export as HTML…');
  const outcome = modal.locator('.modal-saved:has-text("exported"), .modal-error');
  await expect(outcome).toBeVisible({ timeout: 20_000 });
  await expect(outcome).toHaveText('HTML exported');
}

/** Open an exported file, and record whatever it asks for beyond itself. */
async function openExport(
  browser: Browser,
  file: string,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<{ page: Page; requests: string[]; problems: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, ...options });
  const page = await context.newPage();
  const requests: string[] = [];
  const problems: string[] = [];
  const address = pathToFileURL(file).href;
  page.on('request', (request) => {
    if (request.url() !== address && !request.url().startsWith('data:')) {
      requests.push(request.url());
    }
  });
  page.on('pageerror', ({ message }) => problems.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('dialog', (dialog) => {
    problems.push(`dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await page.goto(address);
  return { page, requests, problems };
}

let folder: string;
let exported: string;
let exportedText: string;
let shownMessages: string[];

test.beforeAll(async () => {
  test.setTimeout(90_000);
  folder = await mkdtemp(join(tmpdir(), 'condash-export-'));
  await mkdir(SHOTS, { recursive: true });
  exported = join(SHOTS, 'full.html');
  const booted = await bootWithNotes({ '01-full.note.html': NOTE, 'inside image.png': PIXEL });
  try {
    await exportFromApp(booted, '01-full.note.html', exported, async () => {
      // An answer that is on screen, and not yet in the file.
      await booted.window.locator('.html-note textarea').fill('First\nreason');
    });
    shownMessages = await booted.app.evaluate(
      () => (globalThis as { shownMessages?: string[] }).shownMessages ?? [],
    );
    exportedText = await readFile(exported, 'utf8');
    for (const path of [booted.conceptionDir, dirname(booted.conceptionDir)]) {
      expect(exportedText).not.toContain(path);
    }
  } finally {
    await booted.cleanup();
  }
});

test.afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('the file names nothing of the machine, and the missing image is reported', () => {
  expect(exportedText).not.toMatch(/condash-file|file:\/\/|private%20plans|private plans/);
  expect(shownMessages).toHaveLength(1);
  expect(shownMessages[0]).toContain('resources/gone.png');
  expect(shownMessages[0]).not.toContain('inside image.png');
  expect(shownMessages[0]).not.toContain(PIXEL.toString('base64').slice(-20));
  // The encoding first, then the policy, before anything that the policy governs.
  expect(exportedText).toMatch(
    /^<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy"/,
  );
});

test('it opens without a request, and a link leads to the questions', async ({ browser }) => {
  const { page, requests, problems } = await openExport(browser, exported);
  await expect(page).toHaveTitle('Everything an "export" holds');
  await expect(page.locator('.own')).toHaveCSS('letter-spacing', '3px');
  await expect(page.locator('.hljs-keyword').first()).toBeVisible();
  // One line break after <code> is a real one: nothing drops it.
  expect(await page.locator('pre code').textContent()).toBe('\n\nexport const size: number = 2;');
  for (const id of ['#inside', '#embedded']) {
    expect(
      await page.locator(id).evaluate((image: HTMLImageElement) => image.naturalWidth),
      id,
    ).toBe(1);
  }
  await expect(page.locator('.condash-missing-image')).toHaveText(
    'Image not available: A lost picture',
  );
  await expect(page.locator('.html-note a')).toHaveCount(2);
  await expect(page.locator('textarea')).toHaveValue('First\nreason');
  expect(await page.evaluate(() => document.fonts.check('16px "Figtree Variable"'))).toBe(true);
  await page.getByRole('link', { name: 'questions' }).click();
  await expect(page.locator('#questions')).toBeInViewport();
  expect(requests).toEqual([]);
  expect(problems).toEqual([]);
});

test('each Mermaid drawing shows in its own mode, and only light on paper', async ({ browser }) => {
  const { page } = await openExport(browser, exported);
  const light = page.locator('.condash-light-drawing');
  const dark = page.locator('.condash-dark-drawing');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(light).toBeVisible();
  await expect(dark).toBeHidden();
  await page.screenshot({ path: join(SHOTS, 'light.png') });
  const lightPaper = await page.evaluate(
    () => getComputedStyle(document.documentElement).background,
  );
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(light).toBeHidden();
  await expect(dark).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'dark.png') });
  const darkPaper = await page.evaluate(
    () => getComputedStyle(document.documentElement).background,
  );
  expect(darkPaper).not.toBe(lightPaper);
  await page.emulateMedia({ colorScheme: 'dark', media: 'print' });
  await expect(light).toBeVisible();
  await expect(dark).toBeHidden();
  await expect(page.locator('condash-note-tools')).toBeHidden();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).background)).toBe(
    lightPaper,
  );

  const ids = await page.evaluate(() => {
    const all = [...document.querySelectorAll('[id]')].map(({ id }) => id);
    const references = [...document.querySelectorAll('.mermaid *')].flatMap((element) =>
      [...element.attributes].flatMap(({ value }) => /url\(#([^)]+)\)/.exec(value)?.[1] ?? []),
    );
    return { all, references };
  });
  expect(new Set(ids.all).size).toBe(ids.all.length);
  expect(ids.references.length).toBeGreaterThan(0);
  for (const reference of ids.references) expect(ids.all).toContain(reference);
});

test('with scripts off it is complete, and its links work', async ({ browser }) => {
  const { page, requests } = await openExport(browser, exported, { javaScriptEnabled: false });
  await expect(page.getByRole('heading', { name: 'Everything an export holds' })).toBeVisible();
  await expect(page.locator('.condash-light-drawing')).toBeVisible();
  await expect(page.locator('textarea')).toHaveValue('First\nreason');
  await expect(page.locator('condash-note-tools')).toHaveCount(0);
  await page.getByRole('link', { name: 'questions' }).click();
  await expect(page.locator('#questions')).toBeInViewport();
  expect(requests).toEqual([]);
});

test('only changed answers are copied, in a text that condash reads back', async ({ browser }) => {
  const { page } = await openExport(browser, exported);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          (globalThis as { copied?: string }).copied = text;
        },
      },
    });
  });
  const copy = page.getByRole('button', { name: 'Copy my answers' });
  await expect(copy).toBeDisabled();
  await page.getByLabel('Export').check();
  await copy.click();
  await expect(page.getByText('Copied')).toBeVisible();
  const text = await page.evaluate(() => (globalThis as { copied?: string }).copied ?? '');
  expect(parseAnswerText(text)).toEqual({
    ok: true,
    content: {
      file: '01-full.note.html',
      title: 'Everything an "export" holds',
      answers: { parts: ['viewer', 'export'] },
    },
  });
  await page.getByLabel('Export').uncheck();
  await expect(copy).toBeDisabled();
});

test('without a clipboard, the text shows to be copied by hand', async ({ browser }) => {
  const { page } = await openExport(browser, exported);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.locator('.html-note textarea').fill('Another\nreason');
  await page.getByRole('button', { name: 'Copy my answers' }).click();
  const area = page.getByRole('textbox', { name: 'Your answers' });
  await expect(area).toBeFocused();
  const isAllSelected = await area.evaluate(
    (element: HTMLTextAreaElement) =>
      element.selectionStart === 0 && element.selectionEnd === element.value.length,
  );
  expect(isAllSelected).toBe(true);
  const parsed = parseAnswerText(await area.inputValue());
  expect(parsed).toMatchObject({ ok: true, content: { answers: { why: 'Another\nreason' } } });
  await page.keyboard.press('Escape');
  await expect(area).toHaveCount(0);
});

const LONG_ANSWER = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of an answer`).join('\n');

async function withoutFieldSizing(page: Page): Promise<void> {
  await page
    .locator('.html-note textarea')
    .evaluate((field) => field.style.setProperty('field-sizing', 'fixed'));
}

/** Whether the field shows all of its text, which a page on paper cannot scroll. */
function showsWholeAnswer(page: Page): Promise<boolean> {
  return page
    .locator('.html-note textarea')
    .evaluate((field) => field.scrollHeight <= field.clientHeight);
}

test('an answer shows whole in a browser without field-sizing, as Firefox is', async ({
  browser,
}) => {
  const long = join(folder, 'long-answer.html');
  const note = join(folder, 'long.note.html');
  await writeFile(note, NOTE.replace('<textarea>', `<textarea>${LONG_ANSWER}`));
  await promisify(execFile)(process.execPath, [
    ...[CLI, 'notes', 'export', note, '--output', long, '--conception', DEMO],
  ]);

  const plain = await openExport(browser, long, { javaScriptEnabled: false });
  const field = plain.page.locator('.html-note textarea');
  const height = (): Promise<number> => field.evaluate((element) => element.offsetHeight);
  const heightWithRows = await height();
  await field.evaluate((element) => element.removeAttribute('rows'));
  expect(await height()).toBe(heightWithRows);
  await plain.page.reload();
  await withoutFieldSizing(plain.page);
  expect(await showsWholeAnswer(plain.page)).toBe(true);

  const context = await browser.newContext({ viewport: { width: 390, height: 780 } });
  await context.addInitScript(() => {
    CSS.supports = () => false;
  });
  const page = await context.newPage();
  await page.goto(pathToFileURL(long).href);
  await withoutFieldSizing(page);
  const typed = page.locator('.html-note textarea');
  await typed.fill(`${LONG_ANSWER}\n${'More words than one line holds. '.repeat(40)}`);
  expect(await showsWholeAnswer(page)).toBe(true);
  const grown = await typed.evaluate((element) => element.offsetHeight);
  await typed.fill('Short');
  expect(await typed.evaluate((element) => element.offsetHeight)).toBeLessThan(grown);
  await context.close();
});

test('a height that the author gave an answer field stays in such a browser', async ({
  browser,
}) => {
  const tall = join(folder, 'tall-field.html');
  const note = join(folder, 'tall.note.html');
  await writeFile(note, NOTE.replace('<textarea>', '<textarea style="min-height: 300px">'));
  await promisify(execFile)(process.execPath, [
    ...[CLI, 'notes', 'export', note, '--output', tall, '--conception', DEMO],
  ]);
  const context = await browser.newContext();
  await context.addInitScript(() => {
    CSS.supports = () => false;
  });
  const page = await context.newPage();
  await page.goto(pathToFileURL(tall).href);
  await withoutFieldSizing(page);
  const field = page.locator('.html-note textarea');
  const height = (): Promise<number> => field.evaluate((element) => element.offsetHeight);
  expect(await height()).toBeGreaterThanOrEqual(300);
  await field.fill(LONG_ANSWER);
  expect(await height()).toBeGreaterThan(400);
  await field.fill('Short');
  expect(await height()).toBeGreaterThanOrEqual(300);
  expect(await height()).toBeLessThan(400);
  await context.close();
});

function transformOf(page: Page): Promise<{ scale: number; x: number; y: number }> {
  return page.locator('condash-note-tools .canvas').evaluate((canvas) => {
    const { a, e, f } = new DOMMatrix(getComputedStyle(canvas).transform);
    return { scale: a, x: e, y: f };
  });
}

test('a diagram opens in full screen for the mouse and the keyboard', async ({ browser }) => {
  const { page, problems } = await openExport(browser, exported, { colorScheme: 'dark' });
  const dialog = page.getByRole('dialog', { name: 'Diagram: Two people talk' });
  await page.locator('.condash-dark-drawing').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.condash-dark-drawing')).toBeVisible();
  const fitted = await transformOf(page);

  await page.mouse.move(300, 400);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await transformOf(page)).scale).toBeGreaterThan(fitted.scale);
  const zoomed = await transformOf(page);
  await page.mouse.down();
  await page.mouse.move(350, 430);
  await page.mouse.up();
  const dragged = await transformOf(page);
  expect(dragged.x - zoomed.x).toBeCloseTo(50, 0);
  expect(dragged.y - zoomed.y).toBeCloseTo(30, 0);
  await dialog.getByRole('button', { name: 'Fit the window' }).click();
  expect(await transformOf(page)).toEqual(fitted);
  await page.keyboard.press('+');
  expect((await transformOf(page)).scale).toBeGreaterThan(fitted.scale);
  await page.keyboard.press('0');
  await page.keyboard.press('ArrowLeft');
  expect((await transformOf(page)).x).toBeCloseTo(fitted.x + 60, 0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const drawing = page.locator('svg[tabindex]', { hasText: 'Budget' });
  await drawing.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Diagram: A box' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawing).toBeFocused();
  expect(problems).toEqual([]);
});

test('on a phone it fits the width, and two fingers zoom a diagram', async ({ browser }) => {
  const { page } = await openExport(browser, exported, {
    viewport: { width: 390, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: join(SHOTS, 'phone.png') });
  await page.locator('.condash-light-drawing').tap();
  await expect(page.getByRole('dialog')).toBeVisible();
  const fitted = await transformOf(page);
  const touch = await page.context().newCDPSession(page);
  const fingers = (gap: number) => [
    { x: 195 - gap, y: 400, id: 1 },
    { x: 195 + gap, y: 400, id: 2 },
  ];
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(40) });
  for (const gap of [60, 80, 100, 120]) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(gap) });
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  expect((await transformOf(page)).scale / fitted.scale).toBeCloseTo(3, 0);
  await page.getByRole('button', { name: 'Close' }).tap();
  await expect(page.getByRole('dialog')).toBeHidden();
});

const PARTS_BEFORE = '<input type="checkbox" value="export">';

/** Tick one more part in an exported file, and give back the text that it copies. */
async function answerExport(browser: Browser, file: string): Promise<string> {
  const { page } = await openExport(browser, file);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.getByLabel('Export').check();
  await page.getByRole('button', { name: 'Copy my answers' }).click();
  const text = await page.getByRole('textbox', { name: 'Your answers' }).inputValue();
  await page.context().close();
  return text;
}

for (const from of ['the app', 'the CLI'] as const) {
  // Without a title, the file name stands for it on both sides.
  for (const title of ['Titled', null]) {
    test(`an answer to a ${title ? 'titled' : 'nameless'} note exported by ${from} comes back alone`, async ({
      browser,
    }) => {
      test.setTimeout(60_000);
      const name = 'round-trip.note.html';
      const source = NOTE.replace(/<title>.*<\/title>\n/, title ? `<title>${title}</title>\n` : '');
      const booted = await bootWithNotes({ [name]: source });
      const { window, conceptionDir } = booted;
      const note = join(conceptionDir, 'resources', name);
      const output = join(folder, 'round-trip.html');
      const modal = window.locator('.html-note-modal');
      try {
        // The export saves it first, and it must not come back as new.
        await exportFromApp(booted, name, output, () => modal.locator('textarea').fill('Typed'));
        if (from === 'the CLI') {
          await promisify(execFile)(process.execPath, [
            ...[CLI, 'notes', 'export', note, '--output', output],
            ...['--conception', conceptionDir],
          ]);
        }
        const text = await answerExport(browser, output);

        await chooseInBar(modal, 'Paste answers…');
        const dialog = window.getByRole('dialog', { name: 'Paste answers' });
        await dialog.locator('textarea').fill(text);
        await dialog.getByRole('button', { name: 'Check answers' }).click();
        await expect(dialog.locator('li')).toHaveCount(1);
        await dialog.getByRole('button', { name: 'Save to the note' }).click();
        await expect(dialog).toHaveCount(0);
        expect(await readFile(note, 'utf8')).toBe(
          source
            .replace(PARTS_BEFORE, PARTS_BEFORE.replace('<input', '<input checked'))
            .replace('<textarea></textarea>', '<textarea>Typed</textarea>'),
        );
        await expect(modal.locator('textarea')).toHaveValue('Typed');
      } finally {
        await booted.cleanup();
      }
    });
  }
}

/** Nothing in the open page can act, and nothing of the note has. */
async function expectHarmless({ page, requests }: Awaited<ReturnType<typeof openExport>>) {
  const found = await page.evaluate(() => {
    const elements = [...document.querySelectorAll('body *')];
    return {
      hasRun: 'pwned' in globalThis,
      scripts: document.scripts.length,
      active: elements.filter((element) =>
        element.matches('iframe, object, embed, form, link, meta, base, template, animate, set'),
      ).length,
      handlers: elements.flatMap(({ attributes }) =>
        [...attributes].filter(({ name }) => /^on/i.test(name)).map(({ name }) => name),
      ),
      links: elements
        .filter((element) => /^(?:a|area)$/.test(element.localName))
        .flatMap((a) => a.getAttribute('href') ?? a.getAttribute('xlink:href') ?? [])
        .filter((address) => !/^\s*(?:https?:|mailto:|#)/i.test(address)),
    };
  });
  expect(found).toEqual({ hasRun: false, scripts: 1, active: 0, handlers: [], links: [] });
  expect(requests).toEqual([]);
}

test('no hostile note gets past the export, from the app or the CLI', async ({ browser }) => {
  test.setTimeout(240_000);
  const names = (await readdir(HOSTILE)).filter((name) => name.endsWith('.note.html'));
  expect(names.length).toBeGreaterThan(30);
  const files = Object.fromEntries(
    await Promise.all(
      names.map(async (name) => [name, await readFile(join(HOSTILE, name))] as const),
    ),
  );
  for (const name of names) {
    const output = join(folder, `cli-${name.replace('.note', '')}`);
    const refusal = await promisify(execFile)(process.execPath, [
      ...[CLI, 'notes', 'export', join(HOSTILE, name)],
      ...['--output', output, '--conception', DEMO],
    ]).catch((error: { code: number }) => error.code);
    expect(refusal, name).toBe(3);
    await expect(readFile(output), name).rejects.toThrow('ENOENT');
  }

  const booted = await bootWithNotes(files);
  try {
    for (const name of names) {
      await test.step(name, async () => {
        const output = join(folder, name.replace('.note', ''));
        await exportFromApp(booted, name, output);
        await booted.window.keyboard.press('Escape');
        await expect(booted.window.locator('.html-note-modal')).toHaveCount(0);
        const opened = await openExport(browser, output);
        await expectHarmless(opened);
        expect(opened.problems).toEqual([]);
        await opened.page.context().close();
      });
    }
  } finally {
    await booted.cleanup();
  }
});

test('hostile Mermaid does nothing in the exported file', async ({ browser }) => {
  test.setTimeout(90_000);
  const booted = await bootWithNotes({ 'diagrams.note.html': HOSTILE_DIAGRAMS_NOTE });
  const output = join(folder, 'diagrams.html');
  try {
    await exportFromApp(booted, 'diagrams.note.html', output);
  } finally {
    await booted.cleanup();
  }
  const opened = await openExport(browser, output);
  await expectHarmless(opened);
  // The picture that cannot load and the broken diagram stay as their source.
  await expect(opened.page.locator('pre.mermaid')).toHaveCount(HOSTILE_DIAGRAMS.length - 2);
  await expect(opened.page.locator('pre.language-mermaid')).toHaveCount(2);
  const active = await opened.page
    .locator('pre.mermaid')
    .locator(ACTIVE_ELEMENTS)
    .evaluateAll((elements) => elements.map((element) => element.outerHTML));
  expect(active).toEqual([]);
  expect(await readFile(output, 'utf8')).not.toMatch(/url\([^)]*attacker/);
});
