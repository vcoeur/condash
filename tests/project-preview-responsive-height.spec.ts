import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp } from './fixtures/electron-app';

const VIEWPORT = { width: 1280, height: 900 };
const TERMINAL_HEIGHT = 680;
const BACKDROP_PADDING = 24;

interface PreviewGeometry {
  paneHeight: number;
  terminalHeight: number;
  maxHeight: number;
  boxSizing: string;
  modal: { top: number; bottom: number; height: number };
  backdrop: { top: number; bottom: number };
  body: { clientHeight: number; scrollHeight: number };
}

/** Read the terminal publication and the preview's border-box geometry together. */
async function previewGeometry(page: Page): Promise<PreviewGeometry> {
  return page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.terminal-pane');
    const backdrop = document.querySelector<HTMLElement>('.modal-backdrop');
    const modal = document.querySelector<HTMLElement>('.modal.project-preview');
    const body = document.querySelector<HTMLElement>('.preview-content');
    if (!pane || !backdrop || !modal || !body) {
      throw new Error('terminal pane or project preview geometry is unavailable');
    }

    const paneRect = pane.getBoundingClientRect();
    const backdropRect = backdrop.getBoundingClientRect();
    const modalRect = modal.getBoundingClientRect();
    const modalStyle = getComputedStyle(modal);
    const rootStyle = getComputedStyle(document.documentElement);

    return {
      paneHeight: paneRect.height,
      terminalHeight: Number.parseFloat(rootStyle.getPropertyValue('--terminal-pane-height')),
      maxHeight: Number.parseFloat(modalStyle.maxHeight),
      boxSizing: modalStyle.boxSizing,
      modal: { top: modalRect.top, bottom: modalRect.bottom, height: modalRect.height },
      backdrop: { top: backdropRect.top, bottom: backdropRect.bottom },
      body: { clientHeight: body.clientHeight, scrollHeight: body.scrollHeight },
    };
  });
}

/** Assert the project modal occupies exactly the padded terminal-aware cap. */
function expectCappedPreview(geometry: PreviewGeometry, cap: number): void {
  expect(geometry.maxHeight).toBeCloseTo(cap, 0);
  expect(geometry.boxSizing).toBe('border-box');
  expect(geometry.modal.height).toBeCloseTo(cap, 0);
  expect(geometry.modal.top).toBeCloseTo(geometry.backdrop.top + BACKDROP_PADDING, 0);
  expect(geometry.modal.bottom).toBeCloseTo(geometry.backdrop.bottom - BACKDROP_PADDING, 0);
  expect(geometry.body.clientHeight).toBeGreaterThan(0);
  expect(geometry.body.scrollHeight).toBeGreaterThan(geometry.body.clientHeight);
}

/** Seed a long, parentless project whose preview body must scroll at the cap. */
async function prepareTallProject(conceptionDir: string): Promise<void> {
  const projectDir = join(conceptionDir, 'projects', '2026-09', '2026-09-12-tall-preview');
  await mkdir(projectDir, { recursive: true });
  await writeFile(
    join(projectDir, 'README.md'),
    `---
date: 2026-09-12
kind: project
status: now
---

# Tall preview fixture

## Goal

This deliberately long parentless fixture keeps the project preview body taller than the extreme terminal-aware cap.

## Steps

${Array.from({ length: 12 }, (_, index) => `- [ ] Complete tall fixture step ${index + 1}`).join('\n')}

## Timeline

${Array.from(
  { length: 16 },
  (_, index) =>
    `- 2026-09-12 — Tall fixture activity entry ${index + 1} records scrollable preview content.`,
).join('\n')}

## Deliverables

${Array.from({ length: 8 }, (_, index) => `- Tall fixture deliverable ${index + 1}`).join('\n')}
`,
    'utf8',
  );
}

test('the wide project preview follows terminal ResizeObserver height and keeps its body scrollable', async () => {
  test.setTimeout(90_000);
  const booted = await bootApp({
    globalConfig: { layout: { terminal: true } },
    prepare: prepareTallProject,
  });
  try {
    const page = booted.window;
    await page.setViewportSize(VIEWPORT);
    await page.locator('.row .title-text', { hasText: 'Tall preview fixture' }).click();
    await expect(page.locator('.modal.project-preview')).toBeVisible();

    // Opening a preview auto-collapses the terminal. Reopen it through the real
    // global terminal toggle before dragging its actual resize handle.
    await page.keyboard.press('Control+`');
    await expect(page.locator('.terminal-pane-resize')).toBeVisible();

    const initial = await previewGeometry(page);
    const handle = await page.locator('.terminal-pane-resize').boundingBox();
    if (!handle) throw new Error('terminal resize handle has no bounding box');
    const dragX = handle.x + handle.width / 2;
    const startY = handle.y + handle.height / 2;
    const targetY = startY - (TERMINAL_HEIGHT - initial.paneHeight);
    await page.mouse.move(dragX, startY);
    await page.mouse.down();
    await page.mouse.move(dragX, targetY, { steps: 12 });
    await page.mouse.up();

    // The splitter gesture changes the pane border box; ResizeObserver publishes
    // that box into the CSS variable, which in turn changes the modal cap.
    await expect
      .poll(async () => (await previewGeometry(page)).terminalHeight)
      .toBeCloseTo(TERMINAL_HEIGHT, 0);
    await expect
      .poll(async () => (await previewGeometry(page)).paneHeight)
      .toBeCloseTo(TERMINAL_HEIGHT, 0);
    await expect
      .poll(async () => (await previewGeometry(page)).maxHeight)
      .toBeCloseTo(VIEWPORT.height - TERMINAL_HEIGHT - BACKDROP_PADDING * 2, 0);

    const afterDrag = await previewGeometry(page);
    expect(afterDrag.terminalHeight).not.toBeCloseTo(initial.terminalHeight, 0);
    expectCappedPreview(afterDrag, 172);

    // Changing only the viewport recomputes the 100vh term; it must not be
    // mistaken for a new terminal-height publication.
    await page.setViewportSize({ width: VIEWPORT.width, height: 960 });
    await expect.poll(async () => (await previewGeometry(page)).maxHeight).toBeCloseTo(232, 0);
    const afterViewportResize = await previewGeometry(page);
    expect(afterViewportResize.paneHeight).toBeCloseTo(TERMINAL_HEIGHT, 0);
    expect(afterViewportResize.terminalHeight).toBeCloseTo(TERMINAL_HEIGHT, 0);
    expectCappedPreview(afterViewportResize, 232);

    // Collapsing leaves the terminal's tab strip mounted. Its nonzero border box
    // remains the observer-published reservation used by the project preview.
    await page.keyboard.press('Control+`');
    await expect(page.locator('.terminal-pane')).toHaveClass(/closed/);
    await expect.poll(async () => (await previewGeometry(page)).terminalHeight).toBeGreaterThan(0);
    const collapsed = await previewGeometry(page);
    expect(collapsed.paneHeight).toBeGreaterThan(0);
    expect(collapsed.terminalHeight).toBeCloseTo(collapsed.paneHeight, 0);
    expect(collapsed.maxHeight).toBeCloseTo(
      960 - collapsed.terminalHeight - BACKDROP_PADDING * 2,
      0,
    );
  } finally {
    await booted.cleanup();
  }
});

test('the preview head keeps its title readable and its close button inside the modal', async () => {
  const branch = 'consolidate-the-divergent-settings-loaders-again';
  const apps = ['condash', 'conception', 'agentsconf', 'painting-manager'];
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      // A forge origin, so the head also carries Copy link: its fullest form.
      execFileSync('git', ['-C', conceptionDir, 'init', '-b', 'main']);
      execFileSync('git', [
        '-C',
        conceptionDir,
        'remote',
        'add',
        'origin',
        'https://github.com/owner/conception.git',
      ]);
      const dir = join(conceptionDir, 'projects', '2026-09', '2026-09-12-crowded-head');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'README.md'),
        `---\ndate: 2026-09-12\nkind: project\nstatus: backlog\nbranch: ${branch}\napps:\n${apps
          .map((app) => `  - ${app}\n`)
          .join('')}---\n\n# Consolidate the divergent settings loaders into one\n`,
        'utf8',
      );
    },
  });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('.projects-filter-status-option[data-status="backlog"]').click();
    await page.locator('.row .title-text', { hasText: 'Consolidate' }).click();
    const preview = page.locator('.modal.project-preview');
    await expect(preview.getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
    await expect(preview.locator('.head-branch')).toHaveAttribute('title', `branch: ${branch}`);
    await expect(preview.locator('.head-apps')).toHaveAttribute('title', apps.join(', '));

    for (const width of [1000, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
      const head = await preview.evaluate((modal) => {
        const title = modal.querySelector('.modal-title')!;
        const centres = Array.from(modal.querySelector('.modal-head')!.children)
          .filter((item) => !item.classList.contains('modal-head-spacer'))
          .map((item) => {
            const box = item.getBoundingClientRect();
            return box.top + box.height / 2;
          });
        return {
          closeOverhang:
            modal.querySelector('[aria-label="Close"]')!.getBoundingClientRect().right -
            modal.getBoundingClientRect().right,
          titleWidth: title.getBoundingClientRect().width,
          titleFullWidth: title.scrollWidth,
          rowSpread: Math.max(...centres) - Math.min(...centres),
        };
      });
      expect(head.closeOverhang).toBeLessThan(0);
      expect(head.titleWidth).toBeGreaterThanOrEqual(Math.min(160, head.titleFullWidth));
      expect(head.rowSpread).toBeLessThan(3);
    }
  } finally {
    await booted.cleanup();
  }
});

test('the preview title is cut only once the apps and branch are down to their floor', async () => {
  test.setTimeout(90_000);
  const titles = [
    'Short title',
    'Consolidate the divergent settings loaders into one',
    'Consolidate the divergent settings loaders into one module that every pane reads',
    'Consolidate the divergent settings loaders into one module that every pane reads, and remove the three that no longer have a caller',
  ];
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      for (const [index, title] of titles.entries()) {
        const slug = `2026-09-1${index}-title-${index}`;
        const dir = join(conceptionDir, 'projects', '2026-09', slug);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, 'README.md'),
          `---\ndate: 2026-09-12\nkind: project\nstatus: now\nbranch: condash-ui-redesign\napps:\n  - condash\n  - conception\n---\n\n# ${title}\n`,
          'utf8',
        );
      }
    },
  });
  try {
    const page = booted.window;
    const found: string[] = [];
    let cutCount = 0;
    let wholeCount = 0;
    for (const [index, title] of titles.entries()) {
      await page.locator('.row .title-text').getByText(title, { exact: true }).click();
      const preview = page.locator('.modal.project-preview');
      await expect(preview.locator('.modal-title')).toHaveText(title);
      for (const width of [1000, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
        // Fractional steps: the title has to survive a sub-pixel shortage too.
        const result = await preview.evaluate((modal) => {
          const head = modal.querySelector('.modal-head')!;
          const titleEl = head.querySelector<HTMLElement>('.modal-title')!;
          const widthOf = (selector: string) =>
            head.querySelector(selector)!.getBoundingClientRect().width;
          const probe = titleEl.cloneNode(true) as HTMLElement;
          probe.style.cssText = 'position: absolute; width: max-content; max-width: none';
          head.append(probe);
          const fullWidth = probe.getBoundingClientRect().width;
          probe.remove();

          const wrong: string[] = [];
          let cut = 0;
          let whole = 0;
          const start = modal.getBoundingClientRect().width;
          for (let shrink = 0; shrink <= 160; shrink += 0.3) {
            (modal as HTMLElement).style.width = `${start - shrink}px`;
            const shown = titleEl.getBoundingClientRect().width;
            if (shown >= fullWidth) {
              whole++;
              continue;
            }
            cut++;
            const apps = widthOf('.head-apps');
            const branch = widthOf('.head-branch');
            const free =
              head.querySelector('.modal-head-spacer')!.getBoundingClientRect().left -
              titleEl.getBoundingClientRect().right -
              parseFloat(getComputedStyle(head).columnGap);
            if (apps > 36 || branch > 36 || free > 0.1) {
              wrong.push(
                `modal ${start - shrink}: title ${shown} of ${fullWidth}, apps ${apps}, branch ${branch}, free ${free}`,
              );
            }
          }
          (modal as HTMLElement).style.width = '';
          return { wrong, cut, whole };
        });
        found.push(...result.wrong.map((line) => `title ${index} @${width}, ${line}`));
        cutCount += result.cut;
        wholeCount += result.whole;
      }
      await preview.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(preview).toHaveCount(0);
    }
    expect(found).toEqual([]);
    // Both outcomes occurred, so neither branch above was vacuous.
    expect(cutCount).toBeGreaterThan(0);
    expect(wholeCount).toBeGreaterThan(0);
  } finally {
    await booted.cleanup();
  }
});
