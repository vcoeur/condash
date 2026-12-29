import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { test, expect, type Page } from '@playwright/test';
import { bootTerminals, moveToRightColumn, repaintsSettled, tab } from './fixtures/terminal-tabs';

// xterm decodes an inline image asynchronously, and the text after it waits. The
// snapshot of a hidden tab holds only parsed text, and no image: a tab with an image
// keeps its terminal while hidden.

const TEXT = ['BEFORE', 'AFTER-1', 'AFTER-2', 'AFTER-3'];

/** A magenta PNG, a colour that no theme has. */
function magentaPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8 bits, RGB
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(width * 3, Buffer.of(255, 0, 255))]);
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(row.length * height, row))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Magenta pixels of the terminal, as painted on the screen. */
async function imagePixels(page: Page, id: string): Promise<number> {
  const capture = (await page.locator(`#terminal-${id}`).screenshot()).toString('base64');
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 240 && pixels[i + 1] < 15 && pixels[i + 2] > 240) count++;
    }
    return count;
  }, capture);
}

const textLines = (page: Page, id: string): Promise<string[]> =>
  page.evaluate((sid) => {
    const buffer = window.__condashXterms?.get(sid)?.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < (buffer?.length ?? 0); row++) {
      lines.push(buffer!.getLine(row)!.translateToString(true));
    }
    return lines.filter((line) => line !== '');
  }, id);

async function expectImageAndText(page: Page, id: string, text: string[]): Promise<void> {
  await expect(tab(page, id)).toHaveClass(/active/);
  await expect.poll(() => textLines(page, id)).toEqual(text);
  await expect.poll(() => imagePixels(page, id)).toBeGreaterThan(1000);
  await repaintsSettled(page);
  expect(await textLines(page, id)).toEqual(text);
  expect(await imagePixels(page, id)).toBeGreaterThan(1000);
}

/** Boot with a tab that has shown text, an image, then text, and runs `then`, which
 *  leaves the text `shown` on the screen. */
async function bootWithImage(then = 'exec cat', shown?: string[]) {
  const { booted } = await bootTerminals(0);
  const { window: page } = booted;
  // For the page of after a reload too.
  await page.addInitScript(() =>
    document.addEventListener('DOMContentLoaded', () =>
      document.body.setAttribute('data-test-xterm-registry', ''),
    ),
  );
  const file = join(booted.conceptionDir, 'output.txt');
  const image = `\x1b]1337;File=inline=1:${magentaPng(120, 60).toString('base64')}\x07`;
  const [before, ...after] = TEXT;
  await writeFile(file, [before, image, ...after, ''].join('\r\n'));
  const open = async (command: string): Promise<string> => {
    const { id } = await page.evaluate(
      (value) => window.condash.termSpawn({ side: 'my', command: value }),
      command,
    );
    await expect(tab(page, id)).toHaveClass(/active/);
    await repaintsSettled(page);
    return id;
  };
  const id = await open(`stty -echo; cat '${file}'; ${then}`);
  if (shown) await expect.poll(() => textLines(page, id)).toEqual(shown);
  else await expectImageAndText(page, id, TEXT);
  return { booted, page, id, open };
}

const isMounted = (page: Page, id: string): Promise<boolean> =>
  page.evaluate((sid) => window.__condashXterms!.has(sid), id);

async function reload(page: Page, id: string): Promise<void> {
  await page.reload();
  await expect(tab(page, id)).toBeVisible();
  await repaintsSettled(page);
}

test('an image and the text after it are still there after a change of tab', async () => {
  const { booted, page, id, open } = await bootWithImage();
  try {
    const other = await open('cat');
    await expect(page.locator(`#terminal-${id}`)).toBeHidden();
    await page.evaluate((sid) => window.condash.termWrite(sid, 'WHILE-HIDDEN\n'), id);
    await tab(page, id).click();
    await expectImageAndText(page, id, [...TEXT, 'WHILE-HIDDEN']);
    await tab(page, other).click();
    await tab(page, id).click();
    await expectImageAndText(page, id, [...TEXT, 'WHILE-HIDDEN']);
  } finally {
    await booted.cleanup();
  }
});

test('a hidden terminal kept for its image is released when the image is gone', async () => {
  const { booted, page, id, open } = await bootWithImage(
    `read x; printf '\\033[H\\033[2J\\033[3J'; echo CLEARED; exec cat`,
  );
  try {
    await open('cat');
    expect(await isMounted(page, id)).toBe(true);
    await page.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
    await expect.poll(() => isMounted(page, id)).toBe(false);
    await tab(page, id).click();
    await expect.poll(() => textLines(page, id)).toEqual(['CLEARED']);
  } finally {
    await booted.cleanup();
  }
});

test('a hidden tab with images loses and repeats no line, before and after its images go', async () => {
  test.setTimeout(60_000);
  const { booted, page, id, open } = await bootWithImage('while read file; do cat "$file"; done');
  try {
    const others = [await open('cat'), await open('cat')];
    const image = `\x1b]1337;File=inline=1;height=2:${magentaPng(1200, 900).toString('base64')}\x07`;
    /** Print the lines `from` to `to` in the hidden tab while the two others are chosen in
     *  turn, then go back to it and read its lines. */
    const printWhileHidden = async (from: number, to: number, withImages: boolean) => {
      const lines: string[] = [];
      for (let line = from; line <= to; line++) {
        lines.push(`${line}`);
        if (withImages && line % 50 === 0) lines.push(image);
      }
      const file = join(booted.conceptionDir, `lines-${from}.txt`);
      await writeFile(file, [...lines, ''].join('\r\n'));
      await page.evaluate(([sid, path]) => window.condash.termWrite(sid, `${path}\n`), [id, file]);
      for (let turn = 0; turn < 20; turn++) {
        await tab(page, others[turn % 2]).click();
        await page.waitForTimeout(50);
      }
      await expect.poll(() => isMounted(page, id)).toBe(withImages);
      await tab(page, id).click();
      const numbers = async () =>
        (await textLines(page, id)).filter((line) => /^\d+$/.test(line)).map(Number);
      await expect.poll(async () => (await numbers()).at(-1)).toBe(to);
      return numbers();
    };
    const consecutive = (first: number, count: number) =>
      Array.from({ length: count }, (_, index) => first + index);

    expect(await printWhileHidden(1, 2000, true)).toEqual(consecutive(1, 2000));
    const kept = await printWhileHidden(2001, 9000, false);
    expect(kept.length).toBeGreaterThan(4000);
    expect(kept).toEqual(consecutive(kept[0], kept.length));
  } finally {
    await booted.cleanup();
  }
});

test('an image is still there after a change of tab during a full-screen program', async () => {
  const { booted, page, id, open } = await bootWithImage(
    `printf '\\033[?1049h'; echo FULL-SCREEN; read x; printf '\\033[?1049l'; exec cat`,
    ['FULL-SCREEN'],
  );
  try {
    const other = await open('cat');
    await tab(page, id).click();
    await expect.poll(() => textLines(page, id)).toEqual(['FULL-SCREEN']);
    await tab(page, other).click();
    await page.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
    await tab(page, id).click();
    await expectImageAndText(page, id, TEXT);
  } finally {
    await booted.cleanup();
  }
});

for (const columns of [1, 2]) {
  test(`a reload keeps the image and the text of a hidden tab, ${columns} column(s)`, async () => {
    const { booted, page, id, open } = await bootWithImage();
    try {
      await open('cat');
      if (columns === 2) await moveToRightColumn(page, await open('cat'));
      await reload(page, id);
      await tab(page, id).click();
      await expectImageAndText(page, id, TEXT);
    } finally {
      await booted.cleanup();
    }
  });
}

test('a reload keeps the image and the text of a tab on screen, two columns', async () => {
  const { booted, page, id, open } = await bootWithImage();
  try {
    await moveToRightColumn(page, await open('cat'));
    await reload(page, id);
    await expectImageAndText(page, id, TEXT);
  } finally {
    await booted.cleanup();
  }
});
