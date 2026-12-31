import { test, expect } from '@playwright/test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { bootApp, sendMenu } from './fixtures/electron-app';
import { chooseInBar } from './fixtures/note-bar';

// 1×1 transparent PNG.
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

test('note view: ../sibling/<file> image renders via condash-file:// protocol (#85)', async () => {
  const booted = await bootApp();
  try {
    const projectDir = join(booted.conceptionDir, 'projects', '2026-04', '2026-04-26-sample');
    const notesDir = join(projectDir, 'notes');
    const picturesDir = join(projectDir, 'pictures');
    await mkdir(notesDir, { recursive: true });
    await mkdir(picturesDir, { recursive: true });
    await writeFile(join(picturesDir, 'sample.png'), PNG_BYTES);
    const notePath = join(notesDir, '01-note.md');
    await writeFile(
      notePath,
      '# Repro\n\nSome text.\n\n![Caption](../pictures/sample.png)\n\nMore text.\n',
      'utf8',
    );

    // The renderer-side rewrite is unit-tested in isolation; here we pin the
    // end-to-end protocol path by constructing the URL the rewrite would
    // produce and fetching it through the protocol handler. A 200 + non-empty
    // body proves the sandbox check accepts a sibling-folder path one level
    // up from the note's directory.
    // Also probe the simple "image next to the note" case — both shapes
    // share the same protocol-handler path, both must pass.
    await writeFile(join(notesDir, 'inline.png'), PNG_BYTES);

    const buildUrl = (abs: string): string =>
      `condash-file:///${abs.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;
    const sameDir = buildUrl(join(notesDir, 'inline.png'));
    const sibling = buildUrl(join(picturesDir, 'sample.png'));

    const probe = (u: string) =>
      booted.window.evaluate((url) => {
        return new Promise<{ loaded: boolean; width: number }>((resolve) => {
          const img = new Image();
          img.onload = () => resolve({ loaded: true, width: img.naturalWidth });
          img.onerror = () => resolve({ loaded: false, width: 0 });
          img.src = url;
        });
      }, u);

    expect((await probe(sameDir)).loaded).toBe(true);
    expect((await probe(sibling)).loaded).toBe(true);
  } finally {
    await booted.cleanup();
  }
});

test('Markdown and MDX documents show images of the conception only', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'outside-images-'));
  await writeFile(join(outside, 'picture.png'), PNG_BYTES);
  const booted = await bootApp({
    prepare: async (root) => {
      const resources = join(root, 'resources');
      await mkdir(join(resources, 'local'), { recursive: true });
      await symlink(join(outside, 'picture.png'), join(resources, 'link.png'));
      for (const name of ['own.png', 'local/own.png', 'été 1.png'])
        await writeFile(join(resources, name), PNG_BYTES);
      const absolute = join(outside, 'picture.png');
      const images = [
        ['inside relative', 'own.png'],
        ['inside local', 'local/own.png'],
        ['inside absolute', join(resources, 'own.png')],
        ['inside absolute with an accent', `<${join(resources, 'été 1.png')}>`],
        ['outside absolute', absolute],
        ['outside with a host', `//localhost${absolute}`],
        ['outside relative', relative(resources, absolute)],
        ['outside link', 'link.png'],
        ['outside absolute link', join(resources, 'link.png')],
      ].map(([name, address]) => `![${name}](${address})`);
      const diagram = `\`\`\`mermaid\nflowchart LR\n  A@{ img: "${absolute}?diagram", label: "Node", w: 60, h: 60 } --> B\n\`\`\``;
      const html = `<img src='${absolute}' alt='outside block'><img src='${join(resources, 'own.png')}' alt='inside block'>`;
      const text = ['# Images', ...images, diagram].join('\n\n');
      await writeFile(join(resources, 'images.md'), text);
      await writeFile(
        join(resources, 'blocks.mdx'),
        `${text}\n\n<WireframeBlock id="screen">\n  <Screen surface="popover" html={${JSON.stringify(html)}} />\n</WireframeBlock>\n`,
      );
    },
  });
  try {
    const { app, window } = booted;
    const loaded: string[] = [];
    let refused: string[] = [];
    window.on('requestfinished', (request) => {
      if (request.resourceType() === 'image') loaded.push(request.url());
    });
    window.on('requestfailed', (request) => refused.push(request.url()));
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('exportNotePdf');
      ipcMain.handle('exportNotePdf', () => 'printed.pdf');
    });
    await sendMenu(app, 'show-resources');
    for (const { file, viewer } of [
      { file: 'images.md', viewer: '.note-modal' },
      { file: 'blocks.mdx', viewer: '.mdx-modal' },
    ]) {
      await test.step(file, async () => {
        refused = [];
        const card = window.locator('.resources-card', { hasText: file });
        await card.locator('.resources-card-body').click();
        const modal = window.locator(viewer);
        await expect(modal.getByText('Images', { exact: true })).toBeVisible();
        // Mermaid asks for the image while it draws, and gives up without it.
        const isDiagram = (address: string): boolean => address.endsWith('?diagram');
        await expect.poll(() => refused.filter(isDiagram)).toHaveLength(1);
        await expect(modal.locator('pre.mermaid')).toContainText('flowchart LR');
        const images = modal.locator('img');
        await expect(images).toHaveCount(file === 'images.md' ? 9 : 11);
        const shown = () =>
          images.evaluateAll((all) =>
            all.map((image) => {
              const { alt, complete, naturalWidth } = image as HTMLImageElement;
              return { alt, isRead: complete, isShown: naturalWidth > 0 };
            }),
          );
        await expect.poll(async () => (await shown()).every(({ isRead }) => isRead)).toBe(true);
        for (const { alt, isShown } of await shown())
          expect.soft(isShown, alt).toBe(alt.startsWith('inside'));
        await window.screenshot({ path: test.info().outputPath(`${file}.png`) });
        await chooseInBar(modal, 'Export as PDF…');
        await expect(modal.getByText('PDF exported', { exact: true })).toBeVisible();
        await window.keyboard.press('Escape');
        await expect(modal).toHaveCount(0);
      });
    }
    expect(loaded.filter((address) => /^file:.*own\.png$/.test(address))).not.toEqual([]);
    expect(loaded.filter((address) => /^file:.*(picture|link)\.png/.test(address))).toEqual([]);
  } finally {
    await booted.cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});
