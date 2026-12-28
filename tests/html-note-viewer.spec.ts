import { test, expect, type Locator } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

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
    await expect(modal.locator('.html-note-kind')).toHaveText('design');
    await expect(modal.locator('.modal-title')).toHaveText('Where a visual note renders');
    await expect(modal.locator('.html-note-issues')).toHaveCount(0);

    const option = modal.locator('input[value="app"]');
    const save = modal.getByRole('button', { name: 'Save answers' });
    await modal.screenshot({ path: join(SHOTS, 'sample-light.png') });
    await expect(save).toBeDisabled();
    await option.check();
    await expect(save).toBeEnabled();

    // The unsaved answer survives a change of theme and of view.
    const paper = () =>
      modal.locator('.html-note').evaluate((element) => getComputedStyle(element).backgroundColor);
    const lightPaper = await paper();
    await window.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(paper).not.toBe(lightPaper);
    await modal.getByRole('tab', { name: 'Source' }).click();
    await expect(modal.locator('.html-note-source .hljs')).toContainText('condash-note');
    await expect(modal.locator('.html-note')).toBeHidden();
    await modal.getByRole('tab', { name: 'Rendered' }).click();
    await expect(option).toBeChecked();
    await modal.screenshot({ path: join(SHOTS, 'sample-dark.png') });

    // Leaving asks first, and Escape goes back to the note.
    await window.keyboard.press('Escape');
    await expect(modal.locator('.modal-confirm')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(modal.locator('.modal-confirm')).toHaveCount(0);
    await expect(option).toBeChecked();

    await window.keyboard.press('Control+s');
    await expect(modal.locator('.modal-saved')).toBeVisible();
    await expect(save).toBeDisabled();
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
    await modal.locator('.modal-confirm').getByRole('button', { name: 'Save' }).click();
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
    await modal.getByRole('button', { name: 'Export as PDF' }).click();
    await expect(modal.locator('.modal-saved[title="PDF exported"]')).toBeVisible({
      timeout: 20000,
    });
    const pdf = await readFile(target);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5000);
    await writeFile(join(SHOTS, 'full.pdf'), pdf);

    // One save writes every answer.
    await modal.getByRole('button', { name: 'Save answers' }).click();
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
    await modal.getByRole('button', { name: 'Save answers' }).click();
    await expect(modal.locator('.modal-error')).toContainText('not valid UTF-8');
    await modal.locator('.html-note-issues summary').click();
    await expect(modal.locator('.html-note-issues li[data-severity="error"]')).toHaveCount(1);
    await modal.getByRole('button', { name: 'Close' }).click();
    await expect(modal.locator('.modal-confirm')).toContainText('1 answer is not saved');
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
    await expect(modal.locator('.modal-confirm')).toHaveCount(0);

    // The Markdown file opens over the MDX window that the chain began with.
    await follow('Markdown');
    await modal.locator('.modal-confirm').getByRole('button', { name: 'Discard' }).click();
    await expect(modal).toHaveCount(0);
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
    await expect(modal.locator('.modal-confirm')).toHaveCount(0);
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
      '<textarea></textarea>',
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
      await expect(modal.locator('.modal-confirm')).toHaveCount(0);
      await expect(answer).toHaveValue('typed');
      await expect.poll(focusedText).toBe(name);
    }
  } finally {
    await booted.cleanup();
  }
});

test('a note that changed on disk is reloaded with the unsaved answers', async () => {
  const note = (questions: string) =>
    `<!doctype html>\n<meta charset="utf-8">\n<title>Changing</title>\n${questions}`;
  const why =
    '<fieldset class="question" name="why"><legend>Why?</legend><textarea></textarea></fieldset>';
  const old =
    '<fieldset class="question" name="old"><legend>Old?</legend><textarea></textarea></fieldset>';
  const parts =
    '<fieldset class="question" name="parts"><legend>Parts?</legend><label><input type="checkbox" value="app"> App</label></fieldset>';
  const booted = await bootWithNotes({ 'changing.note.html': note(why + old + parts) });
  const file = join(booted.conceptionDir, 'resources', 'changing.note.html');
  try {
    const modal = await openResource(booted, 'changing.note.html');
    await modal.locator('fieldset[name="why"] textarea').fill('Because');
    await modal.locator('fieldset[name="old"] textarea').fill('Typed before');
    await modal.locator('input[value="app"]').check();
    const changed = note(`<p>New text</p>${parts}${why}`);
    await writeFile(file, changed);

    await modal.getByRole('button', { name: 'Save answers' }).click();
    await modal.getByRole('button', { name: 'Reload and keep my answers' }).click();
    await expect(modal.locator('.html-note')).toContainText('New text');
    await expect(modal.locator('fieldset[name="why"] textarea')).toHaveValue('Because');
    await expect(modal.locator('input[value="app"]')).toBeChecked();
    await expect(modal.locator('.html-note-lost')).toContainText('old: Typed before');
    await modal.screenshot({ path: join(SHOTS, 'reloaded-light.png') });
    expect(await readFile(file, 'utf8')).toBe(changed);

    await modal.getByRole('button', { name: 'Save answers' }).click();
    await expect
      .poll(() => readFile(file, 'utf8'))
      .toBe(
        changed
          .replace('<textarea></textarea>', '<textarea>Because</textarea>')
          .replace('<input type', '<input checked type'),
      );
  } finally {
    await booted.cleanup();
  }
});

const textQuestion = (name: string) =>
  `<fieldset class="question" name="${name}"><legend>${name}</legend><textarea></textarea></fieldset>`;
const noteWith = (content: string) =>
  `<!doctype html>\n<meta charset="utf-8">\n<title>Changing</title>\n${content}`;

test('an answer without a question stays through reloads, and comes back with it', async () => {
  const booted = await bootWithNotes({
    'changing.note.html': noteWith(textQuestion('why') + textQuestion('old')),
  });
  const file = join(booted.conceptionDir, 'resources', 'changing.note.html');
  try {
    const modal = await openResource(booted, 'changing.note.html');
    const lost = modal.locator('.html-note-lost');
    const answerTo = (name: string) => modal.locator(`fieldset[name="${name}"] textarea`);
    const reloadWith = async (content: string) => {
      await writeFile(file, noteWith(content));
      await modal.getByRole('button', { name: 'Save answers' }).click();
      await modal.getByRole('button', { name: 'Reload and keep my answers' }).click();
    };
    await answerTo('why').fill('Because');
    await answerTo('old').fill('Long typed answer');

    await reloadWith(`<p>v2</p>${textQuestion('why')}`);
    await expect(lost).toContainText('old: Long typed answer');
    await reloadWith(`<p>v3</p>${textQuestion('why')}`);
    await expect(modal.locator('.html-note')).toContainText('v3');
    await expect(lost).toContainText('old: Long typed answer');
    await expect(answerTo('why')).toHaveValue('Because');

    await reloadWith(`<p>v4</p>${textQuestion('old')}${textQuestion('why')}`);
    await expect(modal.locator('.html-note')).toContainText('v4');
    await expect(lost).toHaveCount(0);
    await expect(answerTo('old')).toHaveValue('Long typed answer');
    await modal.getByRole('button', { name: 'Save answers' }).click();
    await expect
      .poll(() => readFile(file, 'utf8'))
      .toContain('<textarea>Long typed answer</textarea>');
    expect(await readFile(file, 'utf8')).toContain('<textarea>Because</textarea>');
  } finally {
    await booted.cleanup();
  }
});

test('closing asks first when only answers without a question are left', async () => {
  const booted = await bootWithNotes({ 'changing.note.html': noteWith(textQuestion('old')) });
  const { window, conceptionDir } = booted;
  try {
    const modal = await openResource(booted, 'changing.note.html');
    await modal.locator('textarea').fill('Long typed answer');
    await writeFile(
      join(conceptionDir, 'resources', 'changing.note.html'),
      noteWith(textQuestion('new')),
    );
    await modal.getByRole('button', { name: 'Save answers' }).click();
    await modal.getByRole('button', { name: 'Reload and keep my answers' }).click();
    await expect(modal.locator('.html-note-lost')).toBeVisible();

    await window.keyboard.press('Escape');
    const question = modal.locator('.modal-confirm');
    await expect(question).toContainText('1 answer has no place in the note any more.');
    await expect(question.getByRole('button', { name: 'Save' })).toHaveCount(0);
    await modal.screenshot({ path: join(SHOTS, 'leave-lost-light.png') });
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(modal.locator('.html-note-lost')).toContainText('Long typed answer');

    // Once they are dismissed, nothing is left to ask about.
    await modal.getByRole('button', { name: 'Close' }).click();
    await modal.getByRole('button', { name: 'Dismiss' }).click();
    await expect(question).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('Save in the leave question does not leave after Cancel, or with newer text', async () => {
  const booted = await bootWithNotes({ 'slow.note.html': noteWith(textQuestion('q')) });
  const { app, window, conceptionDir } = booted;
  try {
    // Each write waits until the test lets it go on.
    await app.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const write = handlers.get('writeNote')!;
      handlers.set('writeNote', async (...args) => {
        await new Promise<void>((resolve) => {
          (globalThis as { finishWrite?: () => void }).finishWrite = resolve;
        });
        return write(...args);
      });
    });
    const waitForWrite = () =>
      expect
        .poll(() => app.evaluate(() => !!(globalThis as { finishWrite?: unknown }).finishWrite))
        .toBe(true);
    const finishWrite = () =>
      app.evaluate(() => {
        const state = globalThis as { finishWrite?: () => void };
        state.finishWrite!();
        state.finishWrite = undefined;
      });
    const saved = () => readFile(join(conceptionDir, 'resources', 'slow.note.html'), 'utf8');
    const modal = await openResource(booted, 'slow.note.html');
    const answer = modal.locator('textarea');
    const question = modal.locator('.modal-confirm');
    const save = question.getByRole('button', { name: 'Save' });

    await answer.fill('one');
    await window.keyboard.press('Escape');
    await save.click();
    await waitForWrite();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await finishWrite();
    await expect(modal.locator('.modal-saved')).toBeVisible();
    await expect(modal).toBeVisible();
    expect(await saved()).toContain('<textarea>one</textarea>');

    await answer.fill('one two');
    await window.keyboard.press('Escape');
    await save.click();
    await waitForWrite();
    await answer.fill('one two three');
    await finishWrite();
    // The mark of the first save may still be there: only the file tells of this one.
    await expect.poll(saved).toContain('<textarea>one two</textarea>');
    // The app takes the next save once it knows that this one is over.
    await expect(modal.getByRole('button', { name: 'Save answers' })).toBeEnabled();
    await expect(question).toContainText('1 answer is not saved');
    await expect(answer).toHaveValue('one two three');

    await save.click();
    await waitForWrite();
    await finishWrite();
    await expect(modal).toHaveCount(0);
    expect(await saved()).toContain('<textarea>one two three</textarea>');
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

test('Save in the leave question says why it waits during a PDF export', async () => {
  const booted = await bootWithNotes({
    'busy.note.html': `<!doctype html><meta charset="utf-8"><title>Busy</title>
      <fieldset class="question" name="q"><legend>Q</legend><textarea></textarea></fieldset>`,
  });
  const { app, window } = booted;
  try {
    const modal = await openResource(booted, 'busy.note.html');
    await modal.locator('textarea').fill('answer');
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = () =>
        new Promise((done) => {
          (globalThis as { closeDialog?: () => void }).closeDialog = () =>
            done({ canceled: true, filePath: '' });
        });
    });
    await modal.getByRole('button', { name: 'Export as PDF' }).click();
    await expect.poll(() => app.evaluate(() => 'closeDialog' in globalThis)).toBe(true);
    await modal.getByRole('button', { name: 'Close' }).click();
    const save = modal.locator('.modal-confirm').getByRole('button', { name: 'Save' });
    await save.click();
    await expect(modal.locator('.modal-error')).toContainText('still running');
    await app.evaluate(() => (globalThis as { closeDialog?: () => void }).closeDialog!());
    await expect(modal.getByRole('button', { name: 'Save answers' })).toBeEnabled();
    await save.click();
    await expect(modal).toHaveCount(0);
    expect(
      await readFile(join(booted.conceptionDir, 'resources', 'busy.note.html'), 'utf8'),
    ).toContain('<textarea>answer</textarea>');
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

for (const choice of ['Cancel', 'Discard', 'Save'] as const) {
  test(`another note picked in search asks about unsaved answers: ${choice}`, async () => {
    const first = titledNote('Heron', textQuestion('q'));
    const booted = await bootWithNotes({
      'heron.note.html': first,
      'magpie.note.html': titledNote('Magpie'),
    });
    try {
      const modal = await openResource(booted, 'heron.note.html');
      const title = modal.locator('.modal-title');
      const answer = modal.locator('textarea');
      const question = modal.locator('.modal-confirm');
      await answer.fill('typed');
      await openFromSearch(booted, 'Heron');
      await expect(question).toHaveCount(0);
      await expect(answer).toHaveValue('typed');

      await openFromSearch(booted, 'Magpie');
      await expect(question).toContainText('1 answer is not saved to the note.');
      await expect(title).toHaveText('Heron');
      await question.getByRole('button', { name: choice }).click();
      await expect(question).toHaveCount(0);
      await expect(title).toHaveText(choice === 'Cancel' ? 'Heron' : 'Magpie');
      if (choice === 'Cancel') await expect(answer).toHaveValue('typed');
      const saved = await readFile(
        join(booted.conceptionDir, 'resources', 'heron.note.html'),
        'utf8',
      );
      expect(saved).toBe(
        choice === 'Save' ? first.replace('></textarea>', '>typed</textarea>') : first,
      );
    } finally {
      await booted.cleanup();
    }
  });
}

test('the question about unsaved answers shows above the windows opened over the note', async () => {
  const booted = await bootWithNotes({
    'heron.note.html': titledNote('Heron', `<a href="picture.svg">picture</a>${textQuestion('q')}`),
    'magpie.note.html': titledNote('Magpie'),
    'picture.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
    'curlew.md': '# Curlew\n',
  });
  const { window } = booted;
  try {
    const modal = await openResource(booted, 'heron.note.html');
    const cancel = modal.locator('.modal-confirm').getByRole('button', { name: 'Cancel' });
    await modal.locator('textarea').fill('typed');

    await openFromSearch(booted, 'Curlew');
    await expect(window.locator('.note-modal')).toBeVisible();
    await openFromSearch(booted, 'Magpie');
    await expect(window.locator('.note-modal')).toBeHidden();
    await cancel.click();
    await window.keyboard.press('Escape');
    await expect(window.locator('.search-modal')).toHaveCount(0);
    await expect(window.locator('.note-modal')).toBeVisible();
    await window.keyboard.press('Escape');

    await modal.getByRole('link', { name: 'picture' }).click();
    await expect(window.locator('.image-modal')).toBeVisible();
    await openFromSearch(booted, 'Magpie');
    await expect(window.locator('.image-modal')).toBeHidden();
    await cancel.click();
    await expect(window.locator('.image-modal')).toBeVisible();
    await expect(modal.locator('textarea')).toHaveValue('typed');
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
      ipcMain.removeHandler('writeNote');
      ipcMain.handle(
        'writeNote',
        () =>
          new Promise((_, reject) => {
            (globalThis as { failWrite?: () => void }).failWrite = () => reject(new Error('full'));
          }),
      );
    });
    const modal = await openResource(booted, 'heron.note.html');
    const save = modal.getByRole('button', { name: 'Save answers' });
    await modal.locator('textarea').fill('typed');
    await window.keyboard.press('Control+s');
    await expect.poll(() => app.evaluate(() => 'failWrite' in globalThis)).toBe(true);
    await openFromSearch(booted, 'Magpie');
    await modal.locator('.modal-confirm').getByRole('button', { name: 'Discard' }).click();
    await expect(modal.locator('.modal-title')).toHaveText('Magpie');
    await modal.locator('textarea').fill('other');
    await expect(save).toBeDisabled();
    await app.evaluate(() => (globalThis as { failWrite?: () => void }).failWrite!());
    await expect(save).toBeEnabled();
    await expect(modal.locator('.modal-error')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('quitting asks about answers without a question, until they are dismissed', async () => {
  const booted = await bootWithNotes({ 'changing.note.html': noteWith(textQuestion('old')) });
  const { app, window, conceptionDir } = booted;
  try {
    await app.evaluate(({ ipcMain }) => {
      const probe = globalThis as { quits?: number };
      probe.quits = 0;
      ipcMain.removeHandler('quitApp');
      ipcMain.handle('quitApp', () => void (probe.quits! += 1));
    });
    const quits = () => app.evaluate(() => (globalThis as { quits?: number }).quits);
    const modal = await openResource(booted, 'changing.note.html');
    const question = modal.locator('.modal-confirm');
    const quit = async () => {
      await sendMenu(app, 'request-quit');
      const prompt = window.getByRole('alertdialog', { name: 'Quit Condash?' });
      await prompt.getByRole('button', { name: 'Quit', exact: true }).click();
    };
    await modal.locator('textarea').fill('typed');
    await writeFile(
      join(conceptionDir, 'resources', 'changing.note.html'),
      noteWith(textQuestion('new')),
    );
    await modal.getByRole('button', { name: 'Save answers' }).click();
    await modal.getByRole('button', { name: 'Reload and keep my answers' }).click();
    await expect(modal.locator('.html-note-lost')).toBeVisible();
    await expect(modal.locator('.modal-dirty')).toHaveCount(0);
    await quit();
    await expect(question).toContainText('1 answer has no place in the note any more.');
    await question.getByRole('button', { name: 'Cancel' }).click();
    expect(await quits()).toBe(0);

    await modal.getByRole('button', { name: 'Dismiss' }).click();
    await quit();
    await expect.poll(quits).toBe(1);
    await expect(question).toHaveCount(0);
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
