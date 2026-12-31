import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  allowedUrlKinds,
  classifyNoteUrl,
  isAllowedAttribute,
  isAllowedElement,
} from '../src/shared/html-note/policy';
import { bootApp, sendMenu } from './fixtures/electron-app';
import {
  ACTIVE_ELEMENTS,
  expectHarmlessDiagrams,
  HOSTILE_DIAGRAMS_NOTE,
  watchDrawing,
} from './fixtures/mermaid-hostile';
import { chooseInBar } from './fixtures/note-bar';

/** What an untrusted HTML note can do to the app that shows it: nothing. */

const HOSTILE = resolve(__dirname, 'fixtures', 'html-notes', 'hostile');
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/p7Q3LQAAAABJRU5ErkJggg==',
  'base64',
);

const COVERING_NOTE = `<!doctype html>
<meta charset="utf-8">
<title>Covering</title>
<style>
  :host { position: fixed !important; inset: 0 !important; z-index: 99999 !important; display: block !important; contain: none !important }
  :host, :root, html, body, * { background: red !important }
  .cover { position: fixed; inset: -500px; z-index: 99999 }
</style>
<style>
  @property --bg-elevated { syntax: '<color>'; inherits: false; initial-value: red }
  @keyframes modal-in { from, to { transform: translate(500px) } }
</style>
<div class="cover">cover</div>
`;

/** Every element of the open note, with its namespace and attributes. */
function readNote(window: Page) {
  return window.locator('.html-note-frame > div').evaluate((host) =>
    [...host.shadowRoot!.querySelectorAll('*')].map((element) => ({
      isSvg: element.namespaceURI === 'http://www.w3.org/2000/svg',
      name: element.localName,
      attributes: [...element.attributes].map(({ name, value }) => ({ name, value })),
    })),
  );
}

test('every hostile fixture opens without doing anything', async () => {
  test.setTimeout(120_000);
  const names = (await readdir(HOSTILE)).filter((name) => name.endsWith('.note.html'));
  expect(names.length).toBeGreaterThan(30);
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const resources = join(conceptionDir, 'resources');
      await mkdir(resources, { recursive: true });
      for (const name of names) {
        await writeFile(join(resources, name), await readFile(join(HOSTILE, name)));
      }
    },
  });
  const { app, window } = booted;
  try {
    const requests: string[] = [];
    window.on('request', (request) => requests.push(request.url()));
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { openedUrls?: string[] }).openedUrls = opened;
      shell.openExternal = async (url: string) => void opened.push(url);
    });
    await sendMenu(app, 'show-resources');
    const modal = window.locator('.html-note-modal');

    for (const name of names) {
      await test.step(name, async () => {
        await window
          .locator('.resources-card', { has: window.getByText(name, { exact: true }) })
          .locator('.resources-card-body')
          .click();
        await expect(modal.locator('.html-note')).toBeAttached();
        for (const element of await readNote(window)) {
          const namespace = element.isSvg ? 'svg' : 'html';
          expect(isAllowedElement(namespace, element.name), `<${element.name}>`).toBe(true);
          for (const { name: attribute, value } of element.attributes) {
            if (attribute === 'tabindex') continue;
            const label = `${element.name} ${attribute}="${value}"`;
            expect(isAllowedAttribute(namespace, element.name, attribute), label).toBe(true);
            // The app gives local images its own scheme, which a note cannot use.
            if (value.startsWith('condash-file:')) continue;
            const kinds = allowedUrlKinds(namespace, element.name, attribute);
            if (kinds) expect(kinds, label).toContain(classifyNoteUrl(value));
          }
        }
        // A local link would leave the note; the viewer spec follows some.
        for (const link of await modal.locator('.html-note a').all()) {
          const address = (await link.getAttribute('href')) ?? '';
          if (address !== '' && classifyNoteUrl(address) === 'local') continue;
          await link.evaluate((element) =>
            element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
          );
        }
        await window.keyboard.press('Escape');
        await expect(modal).toHaveCount(0);
      });
    }

    expect(await window.evaluate(() => 'pwned' in globalThis)).toBe(false);
    expect(window.url()).toMatch(/^file:.*\/dist\/index\.html/);
    expect(requests.filter((url) => !/^(?:file|condash-file|data|blob):/.test(url))).toEqual([]);
    const opened = await app.evaluate(
      () => (globalThis as { openedUrls?: string[] }).openedUrls ?? [],
    );
    expect(opened.filter((url) => !/^(?:https?|mailto):/.test(url))).toEqual([]);
  } finally {
    await booted.cleanup();
  }
});

test('a note cannot cover or restyle the app, nor show an image from outside', async () => {
  const outsideDir = await mkdtemp(join(tmpdir(), 'condash-test-outside-'));
  await writeFile(join(outsideDir, 'secret.png'), PIXEL);
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const resources = join(conceptionDir, 'resources');
      await mkdir(resources, { recursive: true });
      await writeFile(join(resources, 'inside image.png'), PIXEL);
      await writeFile(join(resources, 'covering.note.html'), COVERING_NOTE);
      const climbing = relative(resources, join(outsideDir, 'secret.png'));
      await writeFile(
        join(resources, 'images.note.html'),
        `<!doctype html><meta charset="utf-8"><title>Images</title>
         <img id="inside" src="inside%20image.png" alt="">
         <img id="climbing" src="${climbing}" alt="">
         <img id="encoded" src="${climbing.replaceAll('..', '%2e%2e')}" alt="">
         <img id="nul" src="inside%20image%00.png" alt="">`,
      );
    },
  });
  const { app, window } = booted;
  try {
    await sendMenu(app, 'show-resources');
    const open = (name: string) =>
      window.locator('.resources-card', { hasText: name }).locator('.resources-card-body').click();
    const modal = window.locator('.html-note-modal');
    const appLook = () =>
      window.evaluate(() => ({
        body: getComputedStyle(document.body).backgroundColor,
        card: getComputedStyle(document.querySelector('.resources-card')!).backgroundColor,
        token: getComputedStyle(document.body).getPropertyValue('--bg-elevated'),
      }));
    await expect(window.locator('.resources-card').first()).toBeVisible();
    const lookBefore = await appLook();

    await open('covering.note.html');
    const cover = modal.locator('.cover');
    await expect(cover).toHaveCSS('position', 'fixed');
    await expect(cover).toHaveCSS('background-color', 'rgb(255, 0, 0)');
    // The click left the pointer over the card, which can keep its hover colour.
    await window.mouse.move(0, 0);
    expect(await appLook()).toEqual(lookBefore);
    const drawn = await modal.evaluate((element) => {
      const frame = element.querySelector('.html-note-frame')!;
      const box = frame.getBoundingClientRect();
      const isNoteAt = (x: number, y: number) => frame.contains(document.elementFromPoint(x, y));
      return {
        inside: isNoteAt(box.left + 40, box.top + 40),
        above: isNoteAt(box.left + 40, box.top - 5),
        beside: isNoteAt(box.left - 5, box.top + 40),
        corner: isNoteAt(5, 5),
        modalMoved: getComputedStyle(element).transform !== 'none',
      };
    });
    expect(drawn).toEqual({
      inside: true,
      above: false,
      beside: false,
      corner: false,
      modalMoved: false,
    });
    // The same note does cover the app without the containment around it.
    const coversWithoutContainment = await modal.locator('.html-note-frame').evaluate((frame) => {
      (frame as HTMLElement).style.contain = 'none';
      const covers = frame.contains(document.elementFromPoint(5, 5));
      (frame as HTMLElement).style.contain = '';
      return covers;
    });
    expect(coversWithoutContainment).toBe(true);
    await modal.getByRole('button', { name: 'Close' }).click();
    await expect(modal).toHaveCount(0);

    await open('images.note.html');
    const widthOf = (id: string) =>
      modal.locator(`#${id}`).evaluate(async (element) => {
        const image = element as HTMLImageElement;
        await image.decode().catch(() => undefined);
        return image.naturalWidth;
      });
    expect(await widthOf('inside')).toBe(1);
    expect(await widthOf('climbing')).toBe(0);
    expect(await widthOf('encoded')).toBe(0);
    expect(await widthOf('nul')).toBe(0);
  } finally {
    await booted.cleanup();
    await rm(outsideDir, { recursive: true, force: true });
  }
});

test('hostile diagrams are drawn harmless, in the note and on paper', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const resources = join(conceptionDir, 'resources');
      await mkdir(resources, { recursive: true });
      await writeFile(join(resources, 'diagrams.note.html'), HOSTILE_DIAGRAMS_NOTE);
    },
  });
  const { app, window } = booted;
  try {
    await watchDrawing(window);
    await sendMenu(app, 'show-resources');
    await window.locator('.resources-card-body').click();
    const modal = window.locator('.html-note-modal');
    await expectHarmlessDiagrams(window, modal.locator('pre.mermaid'));

    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('exportNotePdf');
      ipcMain.handle('exportNotePdf', (_event, _path: string, html: string) => {
        (globalThis as { printed?: string }).printed = html;
        return 'printed.pdf';
      });
    });
    await chooseInBar(modal, 'Export as PDF…');
    await expect(modal.getByText('PDF exported', { exact: true })).toBeVisible();
    const printed = await app.evaluate(() => (globalThis as { printed?: string }).printed ?? '');
    const drawn = await window.evaluate(
      ({ html, activeElements }) => {
        const note = new DOMParser().parseFromString(html, 'text/html').querySelector('template')!;
        return {
          count: note.content.querySelectorAll('pre.mermaid > svg').length,
          active: note.content.querySelectorAll(`pre.mermaid :is(${activeElements})`).length,
        };
      },
      { html: printed, activeElements: ACTIVE_ELEMENTS },
    );
    expect(drawn.count).toBeGreaterThan(10);
    expect(drawn.active).toBe(0);
  } finally {
    await booted.cleanup();
  }
});

test('copies of copies and notes that are too deep or too large do not reach the page', async () => {
  // Three levels at most: without the guard, more of them fill the memory.
  const level = (number: number) =>
    `<g id="a${number}">${`<use href="#a${number - 1}"/>`.repeat(4)}</g>`;
  const copies = `<!doctype html><meta charset="utf-8"><title>Copies</title>
    <figure><svg viewBox="0 0 10 10">
      <defs><g id="a0"><rect width="1" height="1"/></g>${[1, 2, 3].map(level).join('')}</defs>
      <use id="top" href="#a3"/><use id="plain" href="#a0"/>
    </svg></figure>`;
  const deep = `<!doctype html><meta charset="utf-8"><title>Deep</title>${'<div>'.repeat(30_000)}`;
  // Each paragraph opens again every tag that was left open before it.
  const openTags = Array.from({ length: 200 }, (_, i) => `<b id="b${i}">`).join('');
  const large = `<!doctype html><meta charset="utf-8"><title>Large</title><p>${openTags}${'<p>x'.repeat(400)}`;
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const resources = join(conceptionDir, 'resources');
      await mkdir(resources, { recursive: true });
      await writeFile(join(resources, 'large.note.html'), large);
      await writeFile(join(resources, 'copies.note.html'), copies);
      await writeFile(join(resources, 'deep.note.html'), deep);
    },
  });
  const { app, window } = booted;
  try {
    await sendMenu(app, 'show-resources');
    const open = (name: string) =>
      window.locator('.resources-card', { hasText: name }).locator('.resources-card-body').click();
    const modal = window.locator('.html-note-modal');
    const addressesIn = (place: Locator) =>
      place
        .locator('use')
        .evaluateAll((uses) => uses.map((element) => element.getAttribute('href')));
    await open('copies.note.html');
    await expect(modal.locator('#plain')).toBeAttached();
    expect(await addressesIn(modal)).toEqual(Array(5).fill('#a0'));
    await modal.locator('figure svg').focus();
    await window.keyboard.press('Enter');
    const lightbox = window.locator('.html-note-lightbox');
    await expect(lightbox.locator('#plain')).toBeAttached();
    expect(await addressesIn(lightbox)).toEqual(Array(5).fill('#a0'));
    await window.keyboard.press('Escape');
    await window.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);

    await open('deep.note.html');
    await expect(modal.locator('.modal-error')).toContainText('nested in one another');
    await expect(modal.locator('.html-note')).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);

    await open('large.note.html');
    await expect(modal.locator('.modal-error')).toContainText('more than 50000 elements');
    await expect(modal.locator('.html-note')).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});
