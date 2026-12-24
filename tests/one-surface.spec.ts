import { expect, test, type Page } from '@playwright/test';
import { bootApp } from './fixtures/electron-app';

/**
 * The window is one surface: the header lines meet, one thin line separates the
 * list from the right side, and none of it resizes the terminal.
 */

const PANES = [
  'Code',
  'Knowledge',
  'Resources',
  'Skills',
  'Automations',
  'Logs',
  'Diagnostics',
] as const;

const showPane = async (page: Page, pane: string): Promise<void> => {
  const button = page.locator(`.rail-item[aria-label^="${pane}"]`);
  // A click on the lit button would hide the right side.
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await expect(page.locator('.right-side-line')).toBeVisible();
  await expect(page.locator('.right-side-line')).toContainText(pane);
};
const openProject = async (page: Page): Promise<void> => {
  await page.locator('article.row').first().click();
  await expect(page.locator('.project-title:visible')).toHaveCount(1);
};

/** Every place the right side can show, one after the other. */
async function visitAll(page: Page, check: (place: string) => Promise<void>): Promise<void> {
  for (const pane of PANES) {
    await showPane(page, pane);
    await check(pane);
  }
  await openProject(page);
  await check('project');
}

test('the header lines meet above every pane and above a project', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ globalConfig: { layout: { working: 'none', projects: true } } });
  try {
    const page = booted.window;
    // Read in the pixels: the two lines are not drawn the same way.
    const lineBelow = async (selector: string): Promise<number> => {
      const box = (await page.locator(selector).boundingBox())!;
      const clip = { x: box.x + 1, y: Math.floor(box.y), width: 4, height: 60 };
      const shot = (await page.screenshot({ clip })).toString('base64');
      const row = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        const colour = (y: number) => context.getImageData(1, y, 1, 1).data.join();
        const ground = colour(0);
        for (let y = 1; y < image.height; y += 1) if (colour(y) !== ground) return y;
        return -1;
      }, shot);
      return clip.y + row;
    };
    const toolbarHeights = new Set<number>();
    for (const width of [1600, 1000]) {
      await page.setViewportSize({ width, height: 900 });
      // Takes the room that several filters at once would take.
      if (width === 1000) {
        await page.addStyleTag({ content: '.projects-toolbar { padding-right: 150px; }' });
      }
      await visitAll(page, async (place) => {
        await page.mouse.move(0, 0);
        const left = await lineBelow('.projects-toolbar');
        expect(await lineBelow('.right-side-line'), `${place} at ${width}px`).toBe(left);
        const top = (await page.locator('.projects-toolbar').boundingBox())!.y;
        expect(left - top).toBe(39);
      });
      toolbarHeights.add((await page.locator('.projects-toolbar').boundingBox())!.height);
    }
    // The narrow list wraps its filters, and the line did not follow them down.
    expect(toolbarHeights.size).toBe(2);
    const second = (await page.locator('.projects-filter-search-field').boundingBox())!;
    expect(second.y).toBeGreaterThan(await lineBelow('.right-side-line'));
  } finally {
    await booted.cleanup();
  }
});

test('no pane has a fill, a frame or a gap of its own', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ globalConfig: { layout: { working: 'code', projects: true } } });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1600, height: 900 });
    await visitAll(page, async (place) => {
      const found = await page.evaluate(() => {
        const visible = [...document.querySelectorAll('.pane')].filter((pane) => pane.clientWidth);
        const boxes = ['.top-band', '.right-side'].map((name) => document.querySelector(name)!);
        // The pane, and the view that fills it.
        const surfaces = [...boxes, ...visible, ...visible.map((pane) => pane.firstElementChild!)];
        const edges = visible.map((pane) => pane.getBoundingClientRect());
        const splitter = document.querySelector('.top-band-splitter')!.getBoundingClientRect();
        return {
          panes: visible.length,
          styles: [
            ...new Set(
              surfaces.map((surface) => {
                const style = getComputedStyle(surface);
                return [
                  style.backgroundColor,
                  style.backgroundImage,
                  style.borderWidth,
                  style.borderRadius,
                  style.boxShadow,
                ].join(' ');
              }),
            ),
          ],
          gaps: [splitter.left - edges[0].right, edges[1].left - splitter.right],
        };
      });
      expect(found, place).toEqual({
        panes: 2,
        styles: ['rgba(0, 0, 0, 0) none 0px 0px none'],
        gaps: [0, 0],
      });
    });
  } finally {
    await booted.cleanup();
  }
});

test('on the ground, a control and an empty text take the shared frame and inset', async () => {
  const booted = await bootApp({
    globalConfig: {
      theme: 'light',
      layout: { working: 'automations', projects: true, terminal: true },
    },
  });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1600, height: 900 });
    const strong = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--border-strong)';
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    });
    const framed = async (selector: string): Promise<void> => {
      const control = page.locator(selector).first();
      await expect(control, selector).toHaveCSS('border-top-color', strong);
      await expect(control, selector).toHaveCSS('border-top-width', '1px');
    };

    await showPane(page, 'Automations');
    const inset = await page.locator('.tasks-pane-empty').evaluate((text) => {
      const range = document.createRange();
      range.selectNodeContents(text);
      const pane = text.closest('.pane')!.getBoundingClientRect();
      return range.getBoundingClientRect().left - pane.left;
    });
    expect(inset).toBeCloseTo(16, 0);

    await framed('.terminal-tab-dropdown');
    await showPane(page, 'Skills');
    await framed('.skills-refresh');
    await openProject(page);
    await framed('.project-header-actions [aria-label="More"]');
    await page.locator('.add-step-button').click();
    await framed('.add-step-form .btn--default');
  } finally {
    await booted.cleanup();
  }
});

test('the splitter is a thin line that stays easy to grab', async () => {
  const booted = await bootApp({ globalConfig: { layout: { working: 'code', projects: true } } });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1600, height: 900 });
    const splitter = page.locator('.top-band-splitter');
    const before = (await splitter.boundingBox())!;
    expect(before.width).toBe(1);
    // Six pixels beside the line still grab it.
    await page.mouse.move(before.x + 6, 400);
    await page.mouse.down();
    // The line follows the pointer from where it was grabbed, without a jump.
    await page.mouse.move(before.x + 7, 400);
    await expect.poll(async () => (await splitter.boundingBox())!.x).toBeCloseTo(before.x + 1, 0);
    await page.mouse.move(before.x + 106, 400, { steps: 4 });
    await page.mouse.up();
    expect((await splitter.boundingBox())!.x).toBeCloseTo(before.x + 100, 0);
  } finally {
    await booted.cleanup();
  }
});

test('the terminal keeps its columns and rows through navigation', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({
    globalConfig: { layout: { working: 'code', projects: true, terminal: true } },
  });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
    const { id } = await page.evaluate(() =>
      window.condash.termSpawn({ side: 'my', command: 'sleep 120' }),
    );
    await page.waitForFunction((sid) => window.__condashXterms?.has(sid), id);
    // A repaint makes the grid one row shorter for a moment: read it between two.
    const grid = async (): Promise<string> => {
      await page.waitForTimeout(200);
      await page.waitForFunction(() => {
        const repaints = window.__condashRepaints;
        return !repaints || repaints.settled === repaints.started;
      });
      return page.evaluate((sid) => {
        const term = window.__condashXterms!.get(sid)!;
        return `${term.cols}x${term.rows}`;
      }, id);
    };
    const before = await grid();
    expect(before).not.toBe('80x24');
    await visitAll(page, async (place) => {
      expect(await grid(), place).toBe(before);
    });
  } finally {
    await booted.cleanup();
  }
});
