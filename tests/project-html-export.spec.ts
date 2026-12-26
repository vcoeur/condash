import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bootApp, type BootedApp } from './fixtures/electron-app';
import { WIDE_BLOCKS } from './fixtures/wide-mdx-blocks';
import { BLOCK_SPECS } from '../src/shared/plan-blocks/registry';

/** A project exported to one HTML file from the app, then opened in a browser. */

const SHOTS = resolve(__dirname, 'screenshots-out', 'project-html-export');
const PROJECT = 'projects/2026-04/2026-04-26-sample';
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/p7Q3LQAAAABJRU5ErkJggg==',
  'base64',
);
const FILL = 'Some text.\n\n'.repeat(60);

const htmlNote = (title: string, css: string, body: string): string => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="condash-note" content="note">
<title>${title}</title>
<style>${css}</style>
${body}
</html>
`;

const COVER = `
:host { display: block !important; width: 5000px; height: 600px !important; z-index: 2147483647 !important; translate: -300px -100px !important; background: red !important }
html, body, nav, section, .frame, .bar { display: none !important; background: red !important }
.html-note { position: fixed; inset: -500px; z-index: 2147483647; background: rgb(255, 0, 0) }
@property --wf-ink { syntax: "\\3c color>"; inherits: false; initial-value: rgb(255, 0, 0) }
@layer condash { .html-note p { color: rgb(255, 0, 0) } }
.same { color: rgb(0, 128, 0) }`;

const FILES: Record<string, string | Buffer> = {
  'README.md': `---
status: now
kind: project
---

# Sample project

[Own part](#far-below), [the second part](notes/03-long%20%C3%A9t%C3%A9.md#été-et-hiver),
[a file](notes/data.csv) and [the web](https://example.com/).

![Inside](notes/inside%20image.png) ![Private](local/private.png) ![Linked](notes/linked.png)

Read run.py, [the plan](notes/gone.md) and </template></section><script>globalThis.pwned = 1</script> in it, and /home/somebody/plans.

- [x] One

${FILL}
## Far below

${FILL}`,
  'notes/01-cover.note.html': htmlNote('Cover', COVER, '<p class="same" id="readme">Cover</p>'),
  'notes/02-same.note.html': htmlNote(
    'Same',
    '.same { color: rgb(0, 0, 255) }',
    '<p class="same" id="readme">Blue</p><fieldset class="question" name="why"><legend>Why?</legend><textarea>Because</textarea></fieldset><img src="../local/private.png" alt="Private"><img src="inside%20image.png" alt="Inside">',
  ),
  'notes/03-long été.md': `# Long\n\n${FILL}## Été et hiver\n\nTarget.\n\n${FILL}`,
  'notes/04-diagram.md':
    '# Diagram\n\n```mermaid\nflowchart LR\n  %% HIDDEN-REMARK\n  A[Start] --> B[End]\n```\n\n[[sample]]\n',
  'notes/05-plan.mdx': `---
title: The plan
---

# Heading of the plan

![In MDX](inside%20image.png)

![Up](../local/private.png) ![Climbs](CONCEPTION/PROJECT/local/private.png)

<Callout id="wide" tone="info" body="Text of the callout, long enough to fill more than one line of a phone." />

<HtmlBlock id="h" html={'<img src="CONCEPTION/PROJECT/local/private.png"><img srcset="CONCEPTION/PROJECT/local/private.png"><svg><image href="CONCEPTION/PROJECT/local/private.png"></image></svg><b style="background:url(CONCEPTION/PROJECT/local/private.png)">x</b>'} css={'b{background:url(CONCEPTION/PROJECT/local/private.png)}'} />

\`\`\`mermaid
not a diagram
\`\`\`

<Mermaid id="broken" source={'not a diagram either'} />

<FileTree id="lines" entries={[{ path: 'a.txt', snippet: '\\nAfter an empty line' }]} />

<TabsBlock id="tabs" tabs={[{ id: 'a', label: 'First tab', blocks: [{ id: 'a1', type: 'rich-text', data: { markdown: 'Text of the first tab' } }] }, { id: 'b', label: 'Second tab', blocks: [{ id: 'b1', type: 'rich-text', data: { markdown: 'Text of the second tab' } }] }]} />
`,
  'notes/06-broken.note.html': htmlNote(
    'Broken',
    '',
    '<p onclick="globalThis.pwned = 1">Text</p><script>globalThis.pwned = 1</script><iframe src="https://attacker.example/"></iframe>',
  ),
  'notes/07-wide.mdx': `---
title: Wide
---

<TabsBlock id="all" tabs={${JSON.stringify([{ id: 'a', label: 'All', blocks: WIDE_BLOCKS }])}} />

<HtmlBlock id="fixed" html={'<div class="fixed-width">1500 pixels</div>'} css={'.fixed-width{width:1500px}'} />
`,
  'notes/data.csv': 'a,b',
  'notes/inside image.png': PIXEL,
  'local/private.png': PIXEL,
  'local/secret.md': '# Secret',
};

async function openExport(
  browser: Browser,
  file: string,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<{ page: Page; seen: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, ...options });
  const page = await context.newPage();
  const address = pathToFileURL(file).href;
  const seen: string[] = [];
  page.on('request', (request) => {
    if (request.url() !== address && !request.url().startsWith('data:')) seen.push(request.url());
  });
  page.on('pageerror', ({ message }) => seen.push(message));
  page.on('console', (message) => seen.push(message.text()));
  await page.goto(address);
  return { page, seen };
}

const note = (page: Page, number: number): Locator => page.locator(`#note-${number}`);

async function shownNotes(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('section')]
      .filter((section) => getComputedStyle(section).display !== 'none')
      .map(({ id }) => id),
  );
}

let folder: string;
let exported: string;
let exportedText: string;
let list: string;
let booted: BootedApp;
/** Images that the app itself loaded while it prepared the export. */
const loadedByApp: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(90_000);
  folder = await mkdtemp(join(tmpdir(), 'condash-project-export-'));
  await mkdir(SHOTS, { recursive: true });
  exported = join(SHOTS, 'project.html');
  await rm(exported, { force: true });
  booted = await bootApp({
    prepare: async (conceptionDir) => {
      for (const [name, content] of Object.entries(FILES)) {
        const path = join(conceptionDir, PROJECT, name);
        await mkdir(dirname(path), { recursive: true });
        // An address that climbs from the app's own page, which is a file too.
        const text = (value: string): string =>
          value.replaceAll(
            'CONCEPTION/PROJECT',
            `${'../'.repeat(20)}${conceptionDir.slice(1)}/${PROJECT}`,
          );
        await writeFile(path, typeof content === 'string' ? text(content) : content);
      }
      await symlink('../local/private.png', join(conceptionDir, PROJECT, 'notes/linked.png'));
    },
  });
  const { app, window } = booted;
  window.on('response', (response) => {
    if (response.ok() && /\.png$/.test(response.url())) loadedByApp.push(response.url());
  });
  const setSaveAnswer = (filePath: string | null): Promise<void> =>
    app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () =>
        path === null ? { canceled: true } : { canceled: false, filePath: path }) as never;
    }, filePath);
  await window.locator('.row .title').first().click();
  const open = async (): Promise<void> => {
    await window.getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: 'Export as HTML' }).click();
  };
  const dialog = window.getByRole('dialog', { name: 'Export as HTML' });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });

  // Neither way of cancelling writes the file.
  await setSaveAnswer(exported);
  await open();
  await expect(save).toBeEnabled({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(access(exported)).rejects.toThrow('ENOENT');
  await setSaveAnswer(null);
  await open();
  await expect(save).toBeEnabled({ timeout: 30_000 });
  await save.click();
  await expect(save).toBeEnabled();
  await expect(access(exported)).rejects.toThrow('ENOENT');

  list = await dialog.locator('.project-export-list').innerText();
  await window.screenshot({ path: join(SHOTS, 'dialog.png') });
  await setSaveAnswer(exported);
  await save.click();
  await expect(dialog).toHaveCount(0);
  exportedText = await readFile(exported, 'utf8');
});

test.afterAll(async () => {
  await booted?.cleanup();
  await rm(folder, { recursive: true, force: true });
});

test('the list before saving says what is in the file, and what is not', () => {
  for (const line of [
    'README.md: Sample project',
    'Front matter left out of README.md, notes/05-plan.mdx, notes/07-wide.mdx',
    'notes/05-plan.mdx: 2 Mermaid diagram(s) could not be drawn, and are left as text',
    'notes/05-plan.mdx: The plan',
    'README.md: /home/somebody/plans',
    'notes/data.csv',
  ]) {
    expect(list).toContain(line);
  }
  expect(list).toMatch(/notes\/05-plan\.mdx: .*first tab/);
  expect(list).not.toMatch(/notes\/07-wide\.mdx: .*Mermaid/);
  expect(list).toMatch(/notes\/06-broken\.note\.html: .*error/);
  expect(list).toMatch(/README\.md: .*local\/private\.png/);
  expect(list).toMatch(/README\.md: .*notes\/linked\.png/);
  expect(list).toContain('README.md: notes/gone.md (not found)');
  expect(list).not.toMatch(/secret/i);
});

test('the file has no script, and nothing of the machine or of local/', () => {
  expect(exportedText).toContain("script-src 'none'");
  expect(exportedText).not.toMatch(/<script|onclick|attacker|<iframe/i);
  expect(exportedText).not.toMatch(/(?:src|href)="?\s*(?:condash-file|file):/);
  // An address that the author wrote in a style stays: the policy of the file blocks it.
  expect(exportedText.replace(/url\([^)]*\)/g, '')).not.toContain(booted.conceptionDir);
  expect(exportedText).not.toMatch(/# Secret|>Secret</);
});

test('no image of local/ is loaded, not even by the app', () => {
  expect(loadedByApp.filter((address) => address.includes('/local/'))).toEqual([]);
  expect(list).toMatch(/notes\/02-same\.note\.html: .*local\/private\.png/);
});

test('it opens on the README, and links lead to headings without a request', async ({
  browser,
}) => {
  const { page, seen } = await openExport(browser, exported);
  expect(await shownNotes(page)).toEqual(['readme']);
  await expect(page.locator('section#readme')).toContainText('</template></section><script>');
  await expect(page.locator('section#readme img')).toHaveCount(1);
  await page.getByRole('link', { name: 'Own part' }).click();
  await expect(page.getByRole('heading', { name: 'Far below' })).toBeInViewport();
  await page.goto(pathToFileURL(exported).href);
  await page.getByRole('link', { name: 'the second part' }).click();
  expect(await shownNotes(page)).toEqual(['note-3']);
  await expect(page.getByRole('heading', { name: 'Été et hiver' })).toBeInViewport();
  await page.goBack();
  expect(await shownNotes(page)).toEqual(['readme']);
  await expect(page.locator('section#readme .html-note a[href]')).toHaveCount(3);
  expect(await page.evaluate(() => 'pwned' in globalThis)).toBe(false);
  expect(seen).toEqual([]);
});

test('a note changes neither the list of notes nor another note', async ({ browser }) => {
  const { page } = await openExport(browser, exported);
  await page.locator('nav a').nth(1).click();
  await expect(note(page, 1).locator('.html-note')).toHaveCSS('position', 'fixed');
  const isListOnTop = await page.evaluate(() =>
    [
      [100, 60],
      [270, 400],
      [10, 880],
    ].map(([x, y]) => document.elementFromPoint(x, y)?.closest('nav') !== null),
  );
  expect(isListOnTop).toEqual([true, true, true]);
  await page.screenshot({ path: join(SHOTS, 'cover.png') });
  await expect(page.locator('nav')).not.toHaveCSS('color', 'rgb(255, 0, 0)');
  await page.locator('nav a').nth(2).click();
  expect(await shownNotes(page)).toEqual(['note-2']);
  await expect(note(page, 2).locator('.same')).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(note(page, 2).locator('textarea')).toHaveValue('Because');
  await expect(note(page, 2).locator('textarea')).toBeDisabled();
  await expect(note(page, 2).locator('img')).toHaveCount(1);
  await expect(note(page, 2).locator('img')).toHaveJSProperty('naturalWidth', 1);
});

test('the app draws MDX and Mermaid', async ({ browser }) => {
  const { page } = await openExport(browser, exported, { colorScheme: 'dark' });
  await page.locator('nav a').nth(4).click();
  await expect(note(page, 4).locator('.condash-dark-drawing')).toBeVisible();
  await expect(note(page, 4).locator('.condash-light-drawing')).toBeHidden();
  await page.screenshot({ path: join(SHOTS, 'mermaid-dark.png') });
  await note(page, 4).locator('.wikilink').click();
  expect(await shownNotes(page)).toEqual(['readme']);
  await page.locator('nav a').nth(5).click();
  await expect(note(page, 5)).toContainText('Text of the first tab');
  expect(await note(page, 5).locator('.plan-file-snippet').textContent()).toBe(
    '\nAfter an empty line',
  );
  await expect(note(page, 5).locator('img')).toHaveJSProperty('naturalWidth', 1);
  await page.screenshot({ path: join(SHOTS, 'mdx-dark.png') });
});

test('on a phone the README comes first, and the list is one tap away', async ({ browser }) => {
  const { page } = await openExport(browser, exported, {
    viewport: { width: 390, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(page.getByRole('heading', { name: 'Sample project' })).toBeInViewport();
  await page.screenshot({ path: join(SHOTS, 'phone.png') });
  await page.locator('#readme').getByRole('link', { name: 'All notes' }).tap();
  await expect(page.locator('nav a').first()).toBeInViewport();
  await page.locator('nav a').nth(5).tap();
  const callout = note(page, 5).locator('.plan-callout');
  await expect(callout).toBeInViewport();
  const { x, width } = (await callout.boundingBox())!;
  expect(x + width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: join(SHOTS, 'phone-mdx.png') });
  await note(page, 5).getByRole('link', { name: 'All notes' }).tap();
  await page.locator('nav a').nth(3).tap();
  await expect(note(page, 3).getByRole('heading', { name: 'Long' })).toBeInViewport();
  await page.evaluate(() => scrollBy(0, 900));
  await note(page, 3).getByRole('link', { name: 'All notes' }).tap();
  await expect(page.locator('nav a').first()).toBeInViewport();
  expect(await shownNotes(page)).toEqual(['note-3']);
});

test('on paper every note shows, without the list', async ({ browser }) => {
  const { page } = await openExport(browser, exported);
  await page.emulateMedia({ media: 'print' });
  expect(await shownNotes(page)).toHaveLength(8);
  await expect(page.locator('nav')).toBeHidden();
});

/** What a reader cannot scroll to, in the note that shows. */
function unreachable(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const root = document.querySelector('#note-7 .frame > div')!.shadowRoot!;
    const parentOf = (element: Element): Element | null =>
      element.parentElement ?? (element.getRootNode() as ShadowRoot).host ?? null;
    const found = new Set<string>();
    const check = (start: Element, box: DOMRect, name: string): void => {
      let { left, right, top, bottom } = box;
      if (right - left < 1 || bottom - top < 1) return;
      for (let area: Element | null = start; area; area = parentOf(area)) {
        const { overflowX, contain } = getComputedStyle(area);
        const isPage = area === document.documentElement;
        const scrolls = overflowX === 'auto' || overflowX === 'scroll' || isPage;
        if (!scrolls && overflowX === 'visible' && !/paint|content|strict/.test(contain)) continue;
        const outer = area.getBoundingClientRect();
        const start = scrolls && !isPage ? outer.left - area.scrollLeft : outer.left;
        const end = scrolls ? start + area.scrollWidth : outer.right;
        const isCutBelow = !scrolls && bottom > outer.bottom + 2;
        if (left < start - 2 || right > end + 2 || isCutBelow) {
          found.add(`${name} in ${area.localName}.${area.getAttribute('class') ?? ''}`);
          return;
        }
        left = Math.max(left, outer.left);
        right = Math.min(right, outer.right);
        bottom = Math.min(bottom, outer.bottom);
      }
    };
    for (const element of root.querySelectorAll('*')) {
      if (element.closest('style') || element.parentElement?.closest('svg')) continue;
      const name = `${element.localName}.${element.getAttribute('class') ?? ''}`;
      if (parentOf(element)) check(parentOf(element)!, element.getBoundingClientRect(), name);
      for (const text of element.childNodes) {
        if (!(text instanceof Text) || text.data.trim() === '') continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        for (const box of range.getClientRects()) check(element, box, `text of ${name}`);
      }
    }
    return [...found];
  });
}

test('every kind of MDX block can be read to its end', async ({ browser }) => {
  const types = new Set(BLOCK_SPECS.map(({ type }) => type));
  for (const type of [...WIDE_BLOCKS.map((block) => block.type), 'tabs']) types.delete(type);
  expect([...types]).toEqual([]);
  for (const width of [375, 1280]) {
    const { page } = await openExport(browser, exported, { viewport: { width, height: 800 } });
    await page.locator('nav a').nth(7).click();
    await expect(note(page, 7).locator('.plan-invalid')).toHaveCount(0);
    for (const isOpen of [false, true]) {
      await note(page, 7)
        .locator('details')
        .evaluateAll((all, open) => {
          for (const details of all) (details as HTMLDetailsElement).open = open;
        }, isOpen);
      expect(await unreachable(page), `${width}, open: ${isOpen}`).toEqual([]);
    }
    const scrolled = await note(page, 7).evaluate((section) => {
      const root = section.querySelector('.frame > div')!.shadowRoot!;
      const isWide = (box: Element): boolean => box.scrollWidth > box.clientWidth;
      return {
        page: isWide(document.documentElement),
        frame: isWide(section.querySelector('.frame')!),
        // The blocks of the app fit or scroll by themselves.
        tabs: isWide(root.querySelector('.plan-tabs')!),
        table: isWide(root.querySelector('.plan-table')!.querySelector('.table-box')!),
      };
    });
    expect(scrolled).toEqual({ page: false, frame: true, tabs: false, table: true });
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width, height: Math.min(height, 12_000) });
    await page.screenshot({ path: join(SHOTS, `wide-${width}.png`) });
  }
});

test('on paper, MDX blocks wrap and unfold', async ({ browser }) => {
  const { page } = await openExport(browser, exported, { viewport: { width: 718, height: 1000 } });
  await page.emulateMedia({ media: 'print' });
  // Paper cannot show more than its width of a drawing whose author fixed the size.
  expect((await unreachable(page)).filter((name) => !name.includes('fixed-width'))).toEqual([]);
  await expect(note(page, 7).getByText('Description of a parameter')).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'wide-print.png'), fullPage: true });
});

test('no remark of a Mermaid diagram reaches the file', () => {
  expect(exportedText.match(/aria-roledescription="/g)!.length).toBeGreaterThan(5);
  expect(exportedText).not.toContain('HIDDEN-REMARK');
  expect(exportedText).not.toMatch(/data-mermaid-source|data-processed/);
});
