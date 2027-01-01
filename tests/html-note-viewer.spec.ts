import { test, expect, type Locator } from '@playwright/test';
import { readdir, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';
import { chooseInBar, copyLine, failedBar, saveState } from './fixtures/note-bar';
import { allowNoteSaves, refuseNoteSaves } from './fixtures/unsaved-windows';

/**
 * End-to-end for the HTML visual note viewer: the look in both themes, answers,
 * links, the full-screen diagram and the PDF. What a hostile note can do is in
 * `html-note-isolation.spec.ts`.
 */

const SHOTS = resolve(__dirname, 'screenshots-out', 'html-note-viewer');
const SAMPLE = resolve(__dirname, 'fixtures', 'html-notes', 'sample.note.html');

const FULL_NOTE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="condash-note" content="review">
<title>Everything a note can hold</title>
<style>.own { letter-spacing: 3px }</style>

<h1 id="top">Everything a note can hold</h1>
<p class="lead">With its <a href="#questions">questions</a>, <a target="_blank" href="other%20page.note.html">another
  note</a>, <a href="read-me.md">a Markdown file</a> and <a href="https://example.com/">a web page</a>.</p>
<p class="own">Own rule.</p>

<pre><code class="language-ts">// Sizes in pixels
export function area(width: number, name = 'box'): number {
  return width * 2;
}</code></pre>

<h2>Flow</h2>
<figure>
  <pre class="mermaid" data-processed="true" data-mermaid-source="graph LR; Forged-->Source">graph LR; Draft-->Review; Review-->Done</pre>
  <figcaption>Drawn by Mermaid</figcaption>
</figure>
<figure>
  <svg class="light" viewBox="0 0 400 60" width="400"><rect width="120" height="40" x="10" y="10" fill="#cde"/><text x="20" y="35" fill="#123">Imported</text></svg>
</figure>
<p class="callout ok"><strong>Good:</strong> it holds.</p>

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

async function openResource(booted: BootedApp, name: string): Promise<Locator> {
  await booted.window
    .locator('.resources-card', { hasText: name })
    .locator('.resources-card-body')
    .click();
  const modal = booted.window.locator('.html-note-modal');
  await expect(modal.locator('.html-note')).toBeVisible();
  return modal;
}

async function bootWithNotes(notes: Record<string, string | Buffer>): Promise<BootedApp> {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const resources = join(conceptionDir, 'resources');
      await mkdir(resources, { recursive: true });
      for (const [name, content] of Object.entries(notes)) {
        await writeFile(join(resources, name), content);
      }
    },
  });
  await booted.window.setViewportSize({ width: 1280, height: 1290 });
  await booted.window.emulateMedia({ colorScheme: 'light' });
  await sendMenu(booted.app, 'show-resources');
  await mkdir(SHOTS, { recursive: true });
  return booted;
}

test('the sample reads well in both themes and saves an answer in one line', async () => {
  const source = await readFile(SAMPLE, 'utf8');
  const booted = await bootWithNotes({ 'sample.note.html': source });
  const { window, conceptionDir } = booted;
  try {
    const modal = await openResource(booted, 'sample.note.html');
    await expect(modal.locator('.modal-title')).toHaveText('Where a visual note renders');
    await expect(modal.locator('.html-note-issues')).toHaveCount(0);

    const option = modal.locator('input[value="app"]');
    await modal.screenshot({ path: join(SHOTS, 'sample-light.png') });
    await expect(saveState(modal)).toHaveCount(0);
    await option.check();
    await expect(saveState(modal)).toHaveText('Saving…');

    // The answer survives a change of theme and of view.
    const paper = () =>
      modal.locator('.html-note').evaluate((element) => getComputedStyle(element).backgroundColor);
    const lightPaper = await paper();
    await window.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(paper).not.toBe(lightPaper);
    await chooseInBar(modal, 'Show source');
    await expect(modal.locator('.html-note-source .hljs')).toContainText('condash-note');
    await expect(modal.locator('.html-note')).toBeHidden();
    await chooseInBar(modal, 'Hide source');
    await expect(option).toBeChecked();
    await modal.screenshot({ path: join(SHOTS, 'sample-dark.png') });

    await expect(saveState(modal)).toHaveText('Saved');
    const saved = () => readFile(join(conceptionDir, 'resources', 'sample.note.html'), 'utf8');
    const before = source.split('\n');
    const after = (await saved()).split('\n');
    expect(after).toHaveLength(before.length);
    expect(after.filter((line, index) => line !== before[index])).toEqual([
      '  <label><input checked type="radio" name="where" value="app"> Inside the app page (recommended)</label>',
    ]);

    // A second save starts from what the first one wrote.
    await modal.locator('input[value="view"]').check();
    await window.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    expect((await saved()).match(/<input checked[^>]*>/g)).toEqual([
      '<input checked type="radio" name="where" value="view">',
    ]);
  } finally {
    await booted.cleanup();
  }
});

test('code, Mermaid, links, full screen and PDF work inside a note', async () => {
  const booted = await bootWithNotes({
    'full.note.html': FULL_NOTE,
    'other page.note.html':
      '<!doctype html><meta charset="utf-8"><title>Other page</title><h1>The other page</h1>',
    'read-me.md': '# Read me\n\nBack to [the note](full.note.html).\n',
  });
  const { app, window, conceptionDir } = booted;
  try {
    const modal = await openResource(booted, 'full.note.html');
    await expect(modal.locator('.own')).toHaveCSS('letter-spacing', '3px');
    await expect(modal.locator('code .hljs-keyword').first()).toHaveText('export');

    const mermaid = modal.locator('pre.mermaid svg');
    await expect(mermaid).toContainText('Review');
    await expect(mermaid).not.toContainText('Forged');
    await modal.screenshot({ path: join(SHOTS, 'full-light.png') });
    const lightDrawing = await mermaid.getAttribute('id');
    await window.emulateMedia({ colorScheme: 'dark' });
    await expect(mermaid).not.toHaveAttribute('id', lightDrawing!);
    await modal.screenshot({ path: join(SHOTS, 'full-dark.png') });

    // Full screen from the keyboard: zoom at the pointer, drag, fit.
    const drawing = modal.locator('svg.light');
    await expect(drawing).toHaveAttribute('tabindex', '0');
    await drawing.focus();
    await window.keyboard.press('Enter');
    const lightbox = window.locator('.html-note-lightbox');
    await expect(lightbox.locator('svg.light')).toBeVisible();
    await expect
      .poll(() => lightbox.boundingBox())
      .toEqual({ x: 0, y: 0, width: 1280, height: 1290 });
    const canvas = lightbox.locator('.html-note-canvas');
    const boxOf = async () => (await canvas.boundingBox())!;
    const fitted = await boxOf();
    const pointer = { x: fitted.x + 100, y: fitted.y + 50 };
    await window.mouse.move(pointer.x, pointer.y);
    await window.mouse.wheel(0, 300);
    await expect.poll(async () => (await boxOf()).width).toBeLessThan(fitted.width);
    const zoomed = await boxOf();
    const ratio = zoomed.width / fitted.width;
    expect(zoomed.x).toBeCloseTo(pointer.x - 100 * ratio, 0);
    expect(zoomed.y).toBeCloseTo(pointer.y - 50 * ratio, 0);
    await window.mouse.down();
    await window.mouse.move(pointer.x + 60, pointer.y + 30);
    await window.mouse.up();
    const dragged = await boxOf();
    expect(dragged.x - zoomed.x).toBeCloseTo(60, 0);
    expect(dragged.y - zoomed.y).toBeCloseTo(30, 0);
    await lightbox.getByRole('button', { name: 'Fit' }).click();
    await expect.poll(async () => (await boxOf()).width).toBeCloseTo(fitted.width, 0);
    await window.screenshot({ path: join(SHOTS, 'fullscreen-dark.png') });

    // Its Escape leaves the note open, with the focus back on the drawing.
    await window.keyboard.press('Escape');
    await expect(lightbox).toHaveCount(0);
    await expect(modal).toBeVisible();
    await expect(drawing).toBeFocused();
    await mermaid.click();
    await expect(lightbox.locator('.modal-title')).toHaveText('Drawn by Mermaid');
    await expect(lightbox.locator('pre.mermaid svg')).toContainText('Review');
    await window.keyboard.press('Escape');

    // Keys typed in an answer are not shortcuts of the app.
    await modal.locator('textarea').fill('Because');
    await modal.locator('textarea').press('?');
    await expect(modal.locator('textarea')).toHaveValue('Because?');
    await expect(window.locator('[aria-modal="true"]')).toHaveCount(1);
    await modal.locator('input[value="export"]').check();

    const target = join(conceptionDir, 'exported.pdf');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, target);
    await chooseInBar(modal, 'Export as PDF…');
    await expect(modal.getByText('PDF exported', { exact: true })).toBeVisible({
      timeout: 20000,
    });
    const pdf = await readFile(target);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5000);
    await writeFile(join(SHOTS, 'full.pdf'), pdf);

    // The export saved every answer.
    const saved = () => readFile(join(conceptionDir, 'resources', 'full.note.html'), 'utf8');
    await expect.poll(saved).toContain('<textarea>Because?</textarea>');
    expect(await saved()).toContain('<input checked type="checkbox" value="export">');

    // Links: a place in the note, a web page, Markdown, back, then another note.
    const frame = modal.locator('.html-note-frame');
    await window.setViewportSize({ width: 1280, height: 500 });
    await frame.evaluate((element) => element.scrollTo(0, 0));
    await modal.getByRole('link', { name: 'questions' }).click();
    await expect.poll(() => frame.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await app.evaluate(({ shell }) => {
      shell.openExternal = async (url: string) => {
        (globalThis as { openedUrl?: string }).openedUrl = url;
      };
    });
    await modal.getByRole('link', { name: 'a web page' }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as { openedUrl?: string }).openedUrl))
      .toBe('https://example.com/');
    await modal.getByRole('link', { name: 'a Markdown file' }).click();
    await expect(modal).toHaveCount(0);
    await window.locator('.note-modal').getByRole('link', { name: 'the note' }).click();
    await modal.getByRole('link', { name: 'another note' }).click();
    await expect(modal.locator('.modal-title')).toHaveText('Other page');
    await expect(modal.locator('h1')).toHaveText('The other page');
    await window.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await expect(window.locator('.note-modal')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('answers are not saved into a note that is not valid UTF-8', async () => {
  const question =
    '<meta charset="utf-8"><title>Odd bytes</title><blink>old</blink><fieldset class="question" name="q"><legend>Q</legend><textarea></textarea></fieldset><p>caf';
  const content = Buffer.concat([Buffer.from(question), Buffer.from([0xe9]), Buffer.from('</p>')]);
  const booted = await bootWithNotes({ 'odd.note.html': content });
  try {
    const modal = await openResource(booted, 'odd.note.html');
    await modal.locator('textarea').fill('answer');
    await expect(failedBar(modal)).toContainText('not valid UTF-8');
    await modal.locator('.html-note-issues summary').click();
    await expect(modal.locator('.html-note-issues li[data-severity="error"]')).toHaveCount(1);
    await modal.getByRole('button', { name: 'Close' }).click();
    await expect(failedBar(modal).getByRole('button', { name: 'Discard' })).toBeVisible();
    await modal.screenshot({ path: join(SHOTS, 'issues-light.png') });
    const saved = await readFile(join(booted.conceptionDir, 'resources', 'odd.note.html'));
    expect(saved.equals(content)).toBe(true);
  } finally {
    await booted.cleanup();
  }
});

test('links stay inside the conception and open the right viewer on top', async () => {
  const outsideDir = await mkdtemp(join(tmpdir(), 'condash-test-outside-'));
  await writeFile(join(outsideDir, 'secret.txt'), 'secret');
  const climbing = join('..', '..', basename(outsideDir), 'secret.txt');
  const booted = await bootWithNotes({
    'picture.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
    'data.txt': 'data',
    'links.note.html': `<!doctype html><meta charset="utf-8"><title>Links</title>
      <a href="${climbing}">climbing</a> <a href="escape.txt">symbolic link</a>
      <a href="gone.md">gone</a> <a href="data.txt">data file</a>
      <a href="picture.svg">picture</a> <a href="links.note.html#end">my own end</a>
      <a href="read-me.md">Markdown</a>
      <fieldset class="question" name="q"><legend>Q</legend><textarea></textarea></fieldset>
      <div style="height: 3000px"></div><p id="end">End</p>`,
    'read-me.md': '# Read me\n',
    'start.mdx': '---\ntitle: Start\n---\n\nTo [the note](links.note.html).\n',
  });
  const { app, window, conceptionDir } = booted;
  try {
    await symlink(join(outsideDir, 'secret.txt'), join(conceptionDir, 'resources', 'escape.txt'));
    const openedPaths = () =>
      app.evaluate(() => (globalThis as { openedPaths?: string[] }).openedPaths);
    await window
      .locator('.resources-card', { hasText: 'start.mdx' })
      .locator('.resources-card-body')
      .click();
    await window.locator('.mdx-modal').getByRole('link', { name: 'the note' }).click();
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { openedPaths?: string[] }).openedPaths = opened;
      shell.openPath = async (path: string) => {
        opened.push(path);
        return '';
      };
    });
    const modal = window.locator('.html-note-modal');
    const error = modal.locator('.modal-error');
    const follow = (name: string) => modal.getByRole('link', { name, exact: true }).click();
    await follow('climbing');
    await expect(error).toContainText('outside the conception');
    await follow('gone');
    await expect(error).toContainText('does not exist');
    await follow('symbolic link');
    await expect(error).toContainText('outside the conception');
    expect(await openedPaths()).toEqual([]);
    await follow('data file');
    await expect.poll(openedPaths).toEqual([join(conceptionDir, 'resources', 'data.txt')]);
    await follow('picture');
    const image = window.locator('.image-modal');
    await expect(image).toBeVisible();
    await image.getByRole('button', { name: 'Close' }).click();
    await expect(image).toHaveCount(0);

    // A link to the note itself scrolls, and leaves its answers alone.
    await modal.locator('textarea').fill('typed');
    await follow('my own end');
    await expect(modal.locator('#end')).toBeInViewport();
    await expect(failedBar(modal)).toHaveCount(0);

    // The Markdown file opens over the MDX window that the chain began with.
    await follow('Markdown');
    await expect(modal).toHaveCount(0);
    expect(await readFile(join(conceptionDir, 'resources', 'links.note.html'), 'utf8')).toContain(
      '<textarea>typed</textarea>',
    );
    const topmost = window.locator('[aria-modal="true"]').last();
    await expect(window.locator('.mdx-modal')).toBeAttached();
    await expect(topmost).toContainText('Read me');
    await expect(
      window.locator('.note-modal').getByRole('button', { name: /close/i }),
    ).toBeVisible();
    await window.locator('.note-modal h1').click({ trial: true });
  } finally {
    await booted.cleanup();
    await rm(outsideDir, { recursive: true, force: true });
  }
});

test('a Run link opens its interactive part over the note, and closing returns to it', async () => {
  const outsideDir = await mkdtemp(join(tmpdir(), 'condash-test-outside-'));
  await writeFile(join(outsideDir, 'part.html'), '<p>outside</p>');
  const booted = await bootWithNotes({
    'load.html': `<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="color-scheme" content="light dark"><title>Load</title>
      <style>html { background: Canvas }</style>
      <input id="load" type="range" value="20"><output id="shown">20</output>
      <script>load.oninput = () => { shown.textContent = load.value; };</script></html>`,
    'run.note.html': `<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="condash-note" content="note"><title>Load and delay</title>
      <h1>Above 80 % load, the wait explodes</h1>
      <fieldset class="question" name="q"><legend>Q</legend><textarea></textarea></fieldset>
      <div style="height: 1500px"></div>
      <figure><svg viewBox="0 0 1000 120" role="img" aria-label="A curve that turns up">
        <path class="arrow" d="M20 100C600 95 900 80 980 10"/></svg>
      <figcaption>The wait for each load. <a class="run" href="load.html">Run</a></figcaption></figure>
      <p><a href="../../${basename(outsideDir)}/part.html">outside</a> <a href="gone.html">gone</a>
        <a class="run" href="https://example.com/">Web part</a></p>
      <div style="height: 1500px"></div></html>`,
  });
  const { app, window, conceptionDir } = booted;
  try {
    const inPart = (code: string) =>
      app.evaluate(
        ({ webContents }, script) =>
          webContents
            .getAllWebContents()
            .find((contents) => contents.getType() === 'webview')
            ?.executeJavaScript(script),
        code,
      );
    const modal = await openResource(booted, 'run.note.html');
    const preview = window.locator('.html-modal');
    const frame = modal.locator('.html-note-frame');
    const run = modal.getByRole('link', { name: 'Run' });
    const scrollTop = () => frame.evaluate((element) => element.scrollTop);
    await expect(modal.locator('.html-note-issues')).toHaveCount(0);
    await modal.locator('textarea').fill('typed');
    await run.scrollIntoViewIfNeeded();
    await modal.screenshot({ path: join(SHOTS, 'run-light.png') });
    const place = await scrollTop();
    expect(place).toBeGreaterThan(0);

    await run.click();
    await expect(preview.locator('.modal-title')).toHaveText('load.html');
    await expect
      .poll(() =>
        inPart("load.value = 70; load.dispatchEvent(new Event('input')); shown.textContent"),
      )
      .toBe('70');
    await window.screenshot({ path: join(SHOTS, 'run-open-light.png') });
    // The part has the focus, so the key goes to it first.
    await expect(preview.locator('.html-webview')).toBeFocused();
    await app.evaluate(({ webContents }) => {
      const part = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
      part?.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    });
    await expect(preview).toHaveCount(0);
    await expect(failedBar(modal)).toHaveCount(0);
    await expect(modal.locator('textarea')).toHaveValue('typed');
    expect(await scrollTop()).toBe(place);

    // From the keyboard, and closed with the button.
    await window.emulateMedia({ colorScheme: 'dark' });
    await modal.screenshot({ path: join(SHOTS, 'run-dark.png') });
    await run.press('Enter');
    await expect(preview).toBeVisible();
    await window.screenshot({ path: join(SHOTS, 'run-open-dark.png') });
    await preview.getByRole('button', { name: 'Close' }).click();
    await expect(preview).toHaveCount(0);
    await expect(modal.locator('textarea')).toHaveValue('typed');
    expect(await scrollTop()).toBe(place);

    const error = modal.locator('.modal-error');
    await modal.getByRole('link', { name: 'outside' }).click();
    await expect(error).toContainText('outside the conception');
    await modal.getByRole('link', { name: 'gone' }).click();
    await expect(error).toContainText('does not exist');
    await expect(preview).toHaveCount(0);

    // On paper the picture stays and the button goes, unless its address works there.
    await window.emulateMedia({ media: 'print' });
    await expect(run).toBeHidden();
    await expect(modal.getByRole('link', { name: 'Web part' })).toBeVisible();
    await expect(modal.locator('figure svg')).toBeVisible();
    await window.emulateMedia({ media: null });
    expect(await readFile(join(conceptionDir, 'resources', 'run.note.html'), 'utf8')).toContain(
      '<textarea>typed</textarea>',
    );
  } finally {
    await booted.cleanup();
    await rm(outsideDir, { recursive: true, force: true });
  }
});

test('keys stay out of the note under a preview, and Escape in a part closes only the preview', async () => {
  const part = (script: string) =>
    `<!doctype html><meta charset="utf-8"><style>body { height: 90vh }</style><input id="field"><script>${script}</script>`;
  const booted = await bootWithNotes({
    'plain.html': part(''),
    'blocking.html': part("addEventListener('keydown', (event) => event.preventDefault(), true);"),
    // Later than the click, which Playwright expects the page to answer.
    'hanging.html': part(
      "addEventListener('click', () => setTimeout(() => { while (true); }, 100));",
    ),
    'keys.note.html': `<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="condash-note" content="note"><title>Keys</title><h1>Keys</h1>
      <fieldset class="question" name="q"><legend>Q</legend><textarea></textarea></fieldset>
      <p><a class="run" href="plain.html">plain</a> <a class="run" href="blocking.html">blocking</a>
      <a class="run" href="hanging.html">hanging</a></p></html>`,
  });
  const { app, window } = booted;
  try {
    const modal = await openResource(booted, 'keys.note.html');
    const preview = window.locator('.html-modal');
    const answer = modal.locator('textarea');
    const focusedText = () =>
      window.evaluate(() => {
        let focused = document.activeElement;
        while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
        return focused?.textContent;
      });
    await answer.fill('typed');
    for (const name of ['plain', 'blocking', 'hanging']) {
      await answer.focus();
      await modal.getByRole('link', { name }).click();
      await expect(preview.locator('.html-webview')).toBeVisible();
      await expect(preview.locator('.html-webview')).toBeFocused();
      await window.keyboard.type('stray');
      await expect(answer).toHaveValue('typed');

      await expect
        .poll(() =>
          app.evaluate(({ webContents }) => {
            const page = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
            return !!page && !page.isLoading();
          }),
        )
        .toBe(true);
      await preview.locator('.html-webview').click();
      await expect
        .poll(() => window.evaluate(() => document.activeElement?.localName))
        .toBe('webview');
      if (name === 'hanging') await window.waitForTimeout(500);
      await app.evaluate(({ webContents }) => {
        const page = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
        page?.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      });
      await expect(preview).toHaveCount(0);
      await expect(modal).toBeVisible();
      await expect(failedBar(modal)).toHaveCount(0);
      await expect(answer).toHaveValue('typed');
      await expect.poll(focusedText).toBe(name);
    }
  } finally {
    await booted.cleanup();
  }
});

const textQuestion = (name: string) =>
  `<fieldset class="question" name="${name}"><legend>${name}</legend><textarea></textarea></fieldset>`;
const noteWith = (content: string) =>
  `<!doctype html>\n<meta charset="utf-8">\n<title>Changing</title>\n${content}`;
const PARTS =
  '<fieldset class="question" name="parts"><legend>Parts?</legend><label><input type="checkbox" value="app"> App</label></fieldset>';
const withAnswers = (content: string, ...texts: string[]) =>
  texts
    .reduce(
      (note, text) => note.replace('<textarea></textarea>', `<textarea>${text}</textarea>`),
      content,
    )
    .replace('<input type', '<input checked type');

test('a note that changed on disk while answers were typed shows it with them, and saves them', async () => {
  const booted = await bootWithNotes({
    'changing.note.html': noteWith(textQuestion('why') + PARTS),
  });
  const file = join(booted.conceptionDir, 'resources', 'changing.note.html');
  try {
    await refuseNoteSaves(booted.app);
    const modal = await openResource(booted, 'changing.note.html');
    await modal.locator('fieldset[name="why"] textarea').fill('Because');
    await modal.locator('input[value="app"]').check();
    const changed = noteWith(`<p>New text</p>${PARTS}${textQuestion('why')}`);
    await writeFile(file, changed);
    await allowNoteSaves(booted.app);
    await expect(modal.locator('.html-note')).toContainText('New text');
    await expect(modal.locator('fieldset[name="why"] textarea')).toHaveValue('Because');
    await expect(modal.locator('input[value="app"]')).toBeChecked();
    await expect(saveState(modal)).toHaveText('Saved');
    await modal.screenshot({ path: join(SHOTS, 'merged-light.png') });
    expect(await readFile(file, 'utf8')).toBe(withAnswers(changed, 'Because'));
    await expect(copyLine(modal)).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('an answer whose question is gone goes to a copy, with all the others', async () => {
  const original = noteWith(textQuestion('why') + textQuestion('old') + PARTS);
  const booted = await bootWithNotes({ 'changing.note.html': original });
  const folder = join(booted.conceptionDir, 'resources');
  try {
    await refuseNoteSaves(booted.app);
    const modal = await openResource(booted, 'changing.note.html');
    await modal.locator('fieldset[name="why"] textarea').fill('Because');
    await modal.locator('fieldset[name="old"] textarea').fill('Long typed answer');
    await modal.locator('input[value="app"]').check();
    const changed = noteWith(`<p>New text</p>${PARTS}${textQuestion('why')}`);
    await writeFile(join(folder, 'changing.note.html'), changed);
    await allowNoteSaves(booted.app);
    await expect(copyLine(modal)).toContainText('You are now writing in a copy.');
    await expect(modal.locator('fieldset[name="old"] textarea')).toHaveValue('Long typed answer');
    await modal.screenshot({ path: join(SHOTS, 'copy-light.png') });
    expect(await readFile(join(folder, 'changing.note.html'), 'utf8')).toBe(changed);
    const copies = (await readdir(folder)).filter((name) => name.includes('-conflict-'));
    expect(copies).toEqual([expect.stringMatching(/^changing-conflict-[\d-]+\.note\.html$/)]);
    expect(await readFile(join(folder, copies[0]), 'utf8')).toBe(
      withAnswers(original, 'Because', 'Long typed answer'),
    );

    await copyLine(modal).getByRole('button', { name: 'Open the other version' }).click();
    await expect(modal.locator('.html-note')).toContainText('New text');
    await expect(modal.locator('fieldset[name="why"] textarea')).toHaveValue('');
  } finally {
    await booted.cleanup();
  }
});

test('closing waits for the write under way, and saves the text typed since', async () => {
  const booted = await bootWithNotes({ 'slow.note.html': noteWith(textQuestion('q')) });
  const { app, window, conceptionDir } = booted;
  try {
    const writes = await holdFirstCalls(app, 'saveNote', 2, { whenReleased: true });
    const saved = () => readFile(join(conceptionDir, 'resources', 'slow.note.html'), 'utf8');
    const modal = await openResource(booted, 'slow.note.html');
    const answer = modal.locator('textarea');
    await answer.fill('one');
    await window.keyboard.press('Control+s');
    await expect.poll(writes.count).toBe(1);
    await answer.fill('one two');
    await modal.getByRole('button', { name: 'Close' }).click();
    await writes.releaseWithOriginal(0);
    await expect.poll(writes.count).toBe(2);
    expect(await saved()).toContain('<textarea>one</textarea>');
    await expect(modal).toBeVisible();
    await expect(answer).toHaveValue('one two');
    await writes.releaseWithOriginal(0);
    await expect(modal).toHaveCount(0);
    expect(await saved()).toContain('<textarea>one two</textarea>');
  } finally {
    await booted.cleanup();
  }
});

test('a theme change in full screen, and wide content in a narrow window', async () => {
  const cells = Array.from({ length: 12 }, (_, i) => `<td><code>a_long_name_${i}</code></td>`);
  const booted = await bootWithNotes({
    'wide.note.html': `<!doctype html><meta charset="utf-8"><title>Wide</title>
      <figure><pre class="mermaid">sequenceDiagram
        A->>B: hello
        Note over A: a remark</pre></figure>
      <table><tr>${cells.join('')}</tr></table>
      <pre><code>${'long '.repeat(200)}</code></pre>`,
  });
  const { window } = booted;
  try {
    await window.setViewportSize({ width: 700, height: 900 });
    const modal = await openResource(booted, 'wide.note.html');
    const drawing = modal.locator('pre.mermaid svg');
    await expect(drawing).toHaveAttribute('tabindex', '0');
    const frame = modal.locator('.html-note-frame');
    expect(await frame.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    const box = modal.locator('.table-box');
    expect(await box.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeGreaterThan(100);
    // Mermaid gives this class to a shape; the note itself has another one.
    await expect(modal.locator('rect.note')).toHaveCSS('padding-top', '0px');
    await modal.screenshot({ path: join(SHOTS, 'wide-light.png') });

    await drawing.click();
    const copy = window.locator('.html-note-lightbox pre.mermaid svg');
    const colour = () =>
      copy
        .locator('.messageText')
        .first()
        .evaluate((e) => getComputedStyle(e).fill);
    const lightColour = await colour();
    await window.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(colour).not.toBe(lightColour);
    await window.screenshot({ path: join(SHOTS, 'fullscreen-redrawn-dark.png') });
    await window.keyboard.press('Escape');
    await expect(drawing).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('what is typed during a PDF export is saved', async () => {
  const booted = await bootWithNotes({ 'busy.note.html': noteWith(textQuestion('q')) });
  const { app, conceptionDir } = booted;
  try {
    const saved = () => readFile(join(conceptionDir, 'resources', 'busy.note.html'), 'utf8');
    const modal = await openResource(booted, 'busy.note.html');
    await modal.locator('textarea').fill('answer');
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = () =>
        new Promise((done) => {
          (globalThis as { closeDialog?: () => void }).closeDialog = () =>
            done({ canceled: true, filePath: '' });
        });
    });
    await chooseInBar(modal, 'Export as PDF…');
    await expect.poll(() => app.evaluate(() => 'closeDialog' in globalThis)).toBe(true);
    expect(await saved()).toContain('<textarea>answer</textarea>');
    await modal.locator('textarea').fill('answer, later');
    await expect.poll(saved).toContain('<textarea>answer, later</textarea>');
    await app.evaluate(() => (globalThis as { closeDialog?: () => void }).closeDialog!());
    await modal.getByRole('button', { name: 'Close' }).click();
    await expect(modal).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

/** Search for a note from the menu and open it. */
async function openFromSearch({ app, window }: BootedApp, query: string): Promise<void> {
  await sendMenu(app, 'search');
  await window.locator('.search-modal-input').fill(query);
  await window.locator('.search-row', { hasText: query }).first().click();
  // Still there while the note that would be replaced asks.
  await expect(window.locator('.search-modal')).toBeHidden();
}
const titledNote = (title: string, content = '') =>
  `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n<h1>${title}</h1>${content}`;

for (const isRefused of [false, true]) {
  test(`another note picked in search: the answer is saved first${isRefused ? ', or asked about when it cannot be' : ''}`, async () => {
    const first = titledNote('Heron', textQuestion('q'));
    const booted = await bootWithNotes({
      'heron.note.html': first,
      'magpie.note.html': titledNote('Magpie'),
    });
    try {
      if (isRefused) await refuseNoteSaves(booted.app);
      const modal = await openResource(booted, 'heron.note.html');
      const title = modal.locator('.modal-title');
      const answer = modal.locator('textarea');
      await answer.fill('typed');
      await openFromSearch(booted, 'Heron');
      await expect(answer).toHaveValue('typed');
      await expect(title).toHaveText('Heron');

      await openFromSearch(booted, 'Magpie');
      if (isRefused) {
        const discard = failedBar(modal).getByRole('button', { name: 'Discard' });
        await expect(discard).toBeVisible();
        await expect(title).toHaveText('Heron');
        await expect(answer).toHaveValue('typed');
        await discard.click();
      }
      await expect(title).toHaveText('Magpie');
      await expect(failedBar(modal)).toHaveCount(0);
      const saved = await readFile(
        join(booted.conceptionDir, 'resources', 'heron.note.html'),
        'utf8',
      );
      expect(saved).toBe(isRefused ? first : withAnswers(first, 'typed'));
    } finally {
      await booted.cleanup();
    }
  });
}

test('an answer that cannot be saved shows its note above the windows opened over it', async () => {
  const booted = await bootWithNotes({
    'heron.note.html': titledNote('Heron', `<a href="picture.svg">picture</a>${textQuestion('q')}`),
    'magpie.note.html': titledNote('Magpie'),
    'picture.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
    'curlew.md': '# Curlew\n',
  });
  const { app, window } = booted;
  try {
    await refuseNoteSaves(app);
    const modal = await openResource(booted, 'heron.note.html');
    const search = window.locator('.search-modal');
    const discard = failedBar(modal).getByRole('button', { name: 'Discard' });
    const showSearch = async () => {
      await sendMenu(app, 'search');
      await expect(search).toBeVisible();
      await expect(search.locator(':focus')).toHaveCount(1);
      await window.keyboard.press('Escape');
      await expect(search).toHaveCount(0);
    };
    await modal.locator('textarea').fill('typed');

    await openFromSearch(booted, 'Curlew');
    await expect(window.locator('.note-modal')).toBeVisible();
    await openFromSearch(booted, 'Magpie');
    await expect(window.locator('.note-modal')).toBeHidden();
    await expect(discard).toBeVisible();
    // The others are there again with the next window that is asked for.
    await showSearch();
    await expect(window.locator('.note-modal')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.locator('.note-modal')).toHaveCount(0);

    await modal.getByRole('link', { name: 'picture' }).click();
    await expect(window.locator('.image-modal')).toBeVisible();
    await openFromSearch(booted, 'Magpie');
    await expect(window.locator('.image-modal')).toBeHidden();
    await expect(modal.locator('textarea')).toHaveValue('typed');

    // Once the answer is saved, nothing waits any more: they come back by themselves.
    await allowNoteSaves(app);
    await failedBar(modal).getByRole('button', { name: 'Try again' }).click();
    await expect(window.locator('.image-modal')).toBeVisible();
    await expect(saveState(modal)).toHaveText('Saved');
  } finally {
    await booted.cleanup();
  }
});

test('a save that fails after its note was left shows no error on the next note', async () => {
  const booted = await bootWithNotes({
    'heron.note.html': titledNote('Heron', textQuestion('q')),
    'magpie.note.html': titledNote('Magpie', textQuestion('q')),
  });
  const { app, window } = booted;
  try {
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })
        ._invokeHandlers;
      const original = handlers.get('saveNote');
      handlers.set('saveNote', () => {
        handlers.set('saveNote', original);
        return new Promise((_, reject) => {
          (globalThis as { failWrite?: () => void }).failWrite = () => reject(new Error('full'));
        });
      });
    });
    const modal = await openResource(booted, 'heron.note.html');
    await modal.locator('textarea').fill('typed');
    await window.keyboard.press('Control+s');
    await expect.poll(() => app.evaluate(() => 'failWrite' in globalThis)).toBe(true);
    await openFromSearch(booted, 'Magpie');
    await failedBar(modal).getByRole('button', { name: 'Discard' }).click();
    await expect(modal.locator('.modal-title')).toHaveText('Magpie');
    await modal.locator('textarea').fill('other');
    await expect(saveState(modal)).toHaveText('Saving…');
    await app.evaluate(() => (globalThis as { failWrite?: () => void }).failWrite!());
    await expect(saveState(modal)).toHaveText('Saved');
    await expect(failedBar(modal)).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a diagram cannot cover the app while Mermaid draws it', async () => {
  const cover =
    'red} &{position:fixed !important;inset:0;width:100vw !important;height:100vh !important;max-width:none !important;z-index:2147483647;background:red';
  const settings = { theme: 'base', themeVariables: { nodeBorder: [cover] } };
  const picture =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const diagram = `%%{init: ${JSON.stringify(settings)}}%%\nflowchart LR\n  a@{ img: "${picture}", label: "x", h: 20, w: 20 }`;
  const booted = await bootWithNotes({
    'cover.note.html': titledNote(
      'Cover',
      `<pre class="mermaid">${diagram.replaceAll('&', '&amp;')}</pre>`,
    ),
  });
  const { window } = booted;
  try {
    // Mermaid waits for the picture: hold it there.
    await window.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function () {
        await new Promise<void>((resolve) => {
          (globalThis as { finishDrawing?: () => void }).finishDrawing = resolve;
        });
        return decode.call(this);
      };
    });
    const modal = await openResource(booted, 'cover.note.html');
    await window.waitForFunction(() => 'finishDrawing' in globalThis);
    const temporary = window.locator('[id^="dcondash-mermaid"] > svg');
    await expect(temporary).toHaveCSS('position', 'fixed');
    const isCovered = await temporary.evaluate((svg) =>
      [
        [5, 5],
        [innerWidth / 2, innerHeight / 2],
        [innerWidth - 5, innerHeight - 5],
      ].map(([x, y]) => svg.contains(document.elementFromPoint(x, y))),
    );
    expect(isCovered).toEqual([false, false, false]);
    await window.evaluate(() => (globalThis as { finishDrawing?: () => void }).finishDrawing!());
    await expect(modal.locator('pre.mermaid svg image')).toHaveCount(1);
    await expect(temporary).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});
