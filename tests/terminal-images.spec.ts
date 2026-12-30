import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { test, expect, type Page } from '@playwright/test';
import {
  bootTerminals,
  expectTypingReaches,
  moveToRightColumn,
  repaintsSettled,
  tab,
} from './fixtures/terminal-tabs';

declare global {
  interface Window {
    __sendHeldCreate?: () => void;
  }
}

// xterm decodes an inline image asynchronously, and the text after it waits. The
// snapshot of a hidden tab holds only parsed text, and no image: a tab with an image
// keeps its terminal while hidden.

const TEXT = ['BEFORE', 'AFTER-1', 'AFTER-2', 'AFTER-3'];

/** A magenta PNG, a colour that no theme has.
 *  @param level Of compression: with 0, it is as large as its pixels. */
function magentaPng(width: number, height: number, level?: number): Buffer {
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
    chunk('IDAT', deflateSync(Buffer.alloc(row.length * height, row), { level })),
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

/** Remove the image of the tab, once it reads a line. */
const CLEAR_ON_ENTER = `read x; printf '\\033[H\\033[2J\\033[3J'; echo CLEARED; exec cat`;

test('a hidden terminal kept for its image is released when the image is gone', async () => {
  const { booted, page, id, open } = await bootWithImage(CLEAR_ON_ENTER);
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

test('the release of a hidden terminal leaves the text selected in a project', async () => {
  const { booted, page, id, open } = await bootWithImage(CLEAR_ON_ENTER);
  try {
    await open('cat');
    await page.locator('article.row').first().click();
    await page.locator('.project-title').click({ clickCount: 3 });
    const focusAndSelection = () =>
      page.evaluate(() => [document.activeElement!.tagName, getSelection()!.toString().trim()]);
    const before = await focusAndSelection();
    expect(before).toEqual(['BODY', expect.stringMatching(/./)]);
    await page.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
    await expect.poll(() => isMounted(page, id)).toBe(false);
    await page.waitForTimeout(500);
    expect(await focusAndSelection()).toEqual(before);
  } finally {
    await booted.cleanup();
  }
});

/** Hold the request that a release sends to the worker, and waits for. */
const holdRelease = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: { type: string }) {
      if (message.type !== 'create') return post.call(this, message);
      Worker.prototype.postMessage = post;
      window.__sendHeldCreate = () => post.call(this, message);
    };
  });

/** Click in a terminal while the release of `released` is held, then let it end. */
async function clickDuringRelease(page: Page, released: string, clicked: string): Promise<void> {
  await page.waitForFunction(() => window.__sendHeldCreate);
  await page.locator(`#terminal-${clicked} .xterm-screen`).click();
  await page.evaluate(() => window.__sendHeldCreate!());
  await expect.poll(() => isMounted(page, released)).toBe(false);
}

test('a terminal clicked during the release of a hidden one receives the typing', async () => {
  const { booted, page, id, open } = await bootWithImage(CLEAR_ON_ENTER);
  try {
    const left = await open('cat');
    const right = await open('cat');
    await moveToRightColumn(page, right);
    await tab(page, left).click();
    await repaintsSettled(page);
    await tab(page, right).click();
    await repaintsSettled(page);
    expect(await isMounted(page, id)).toBe(true);
    await holdRelease(page);
    await page.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
    await clickDuringRelease(page, id, left);
    await expectTypingReaches(page, left, [left, right]);
  } finally {
    await booted.cleanup();
  }
});

// One pass can both change the tab and release a hidden terminal.
for (const askedFirst of ['change of tab', 'release']) {
  test(`a click during a release leaves selected the tab just chosen, ${askedFirst} asked first`, async () => {
    const { booted, page, id, open } = await bootWithImage(CLEAR_ON_ENTER);
    try {
      const chosen = await open('cat');
      const old = await open('cat');
      expect(await isMounted(page, id)).toBe(true);
      if (askedFirst === 'change of tab') {
        // A closed pane releases nothing: the choice of a tab opens it and does both.
        await page.keyboard.press('Control+`');
        await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
        await page.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
        await expect.poll(() => textLines(page, id)).toEqual(['CLEARED']);
        await holdRelease(page);
        await tab(page, chosen).click();
      } else {
        await holdRelease(page);
        // Choose the tab once the release is asked for, before it starts.
        await page.evaluate(
          ([sid, next]) => {
            const terminal = window.__condashXterms!.get(sid)!;
            const listener = terminal.onWriteParsed(() => {
              const line = terminal.buffer.active.getLine(0)!.translateToString(true);
              if (line !== 'CLEARED') return;
              listener.dispose();
              document.querySelector<HTMLElement>(`.terminal-tab[data-sid="${next}"]`)!.click();
            });
          },
          [id, chosen],
        );
        await page.evaluate((sid) => window.condash.termWrite(sid, '\n'), id);
      }
      await clickDuringRelease(page, id, old);
      await expectTypingReaches(page, chosen, [chosen, old]);
      await expect(tab(page, chosen)).toHaveClass(/active/);
    } finally {
      await booted.cleanup();
    }
  });
}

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

test('a reload shows nothing of an image too large to be kept, and all the text after it', async () => {
  const { booted, page, id } = await bootWithImage('while read file; do cat "$file"; done');
  try {
    const image = magentaPng(300, 100, 0).toString('base64');
    const file = join(booted.conceptionDir, 'large.txt');
    const after = ['LAST-1', 'LAST-2'];
    await writeFile(
      file,
      [`\x1b]1337;File=inline=1;height=2:${image}\x07`, ...after, ''].join('\r\n'),
    );
    await page.evaluate(([sid, path]) => window.condash.termWrite(sid, `${path}\n`), [id, file]);
    await expect.poll(() => textLines(page, id)).toEqual([...TEXT, ...after]);
    await reload(page, id);
    await expect.poll(() => textLines(page, id)).toEqual(after);
  } finally {
    await booted.cleanup();
  }
});
