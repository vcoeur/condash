import { test, expect, type Locator } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bootApp } from './fixtures/electron-app';

const goalScreenshotDir = resolve(__dirname, 'screenshots-out', 'project-goal');

/**
 * Whole-card click, and what the card and the open project show of an item.
 *
 * The whole card body opens the item, except its interactive children, and a 4px
 * pointer threshold keeps a status drag from doubling as an open. How parents and
 * children are arranged is pinned by `projects-tree.spec.ts`.
 */

test('every known kind shows its glyph', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      for (const kind of ['document', 'mystery']) {
        const dir = join(conceptionDir, 'projects', '2026-04', `2026-04-22-${kind}`);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, 'README.md'),
          `---\ndate: 2026-04-22\nkind: ${kind}\nstatus: now\napps:\n  - condash\n---\n\n# Some ${kind}\n`,
          'utf8',
        );
      }
      const incidentDir = join(conceptionDir, 'projects', '2026-04', '2026-04-21-pager-fired');
      await mkdir(incidentDir, { recursive: true });
      await writeFile(
        join(incidentDir, 'README.md'),
        `---\ndate: 2026-04-21\nkind: incident\nstatus: now\nenvironment: PROD\nseverity: high — fixture\n---\n\n# Pager fired\n\n## Goal\n\nSecond-kind fixture.\n`,
        'utf8',
      );
    },
  });
  try {
    const win = booted.window;
    // Queried through the accessibility tree on purpose: the card's own
    // aria-label is `<title>, <status>` and never names the kind, so this glyph
    // is all that tells a screen-reader user an incident from a project, and its
    // aria-label only counts because of the role.
    const shapes = new Set<string>();
    const colours = new Set<string>();
    const grounds = new Set<string>();
    for (const [title, kind, label] of [
      ['Sample project', 'project', 'Project'],
      ['Pager fired', 'incident', 'Incident'],
      ['Some document', 'document', 'Document'],
    ] as const) {
      const card = win.locator('article.row').filter({ hasText: title });
      const glyph = card.getByRole('img', { name: label });
      await expect(glyph).toBeVisible();
      await expect(glyph).toHaveClass(/kind-glyph/);
      await expect(glyph).toHaveAttribute('title', label);
      await expect(glyph).toHaveAttribute('data-kind', kind);
      const look = await glyph.evaluate((element) => {
        const { color, backgroundColor } = getComputedStyle(element);
        return { shape: element.innerHTML, color, backgroundColor };
      });
      shapes.add(look.shape);
      colours.add(look.color);
      grounds.add(look.backgroundColor);
    }
    // The shape alone tells the kind: a colour would read as an app or a status.
    expect(shapes.size).toBe(3);
    expect(colours.size).toBe(1);
    expect([...grounds]).toEqual(['rgba(0, 0, 0, 0)']);

    const leftOf = async (card: Locator, selector: string) =>
      (await card.locator(selector).boundingBox())!.x;
    const known = win.locator('article.row').filter({ hasText: 'Some document' });
    expect(await leftOf(known, '.kind-glyph')).toBe(await leftOf(known, '.title'));
    expect(await leftOf(known, '.card-apps')).toBeGreaterThan(await leftOf(known, '.kind-glyph'));

    // A kind nobody knows has no icon, and the apps start the line.
    const unknown = win.locator('article.row').filter({ hasText: 'Some mystery' });
    await expect(unknown.locator('.kind-glyph')).toHaveCount(0);
    expect(await leftOf(unknown, '.card-apps')).toBe(await leftOf(unknown, '.title'));
  } finally {
    await booted.cleanup();
  }
});

test('clicking the card body (not the title) opens that project preview', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    await win.waitForSelector('article.row', { state: 'visible', timeout: 5000 });

    // The step count ends the meta line: a plain body click.
    await win.click('article.row .progress-text');

    await win.waitForSelector('.project-preview', { state: 'visible' });
    await expect(win.locator('.project-preview:visible .project-title')).toHaveText(
      'Sample project',
    );
  } finally {
    await booted.cleanup();
  }
});

test('project preview puts the Goal first, with every paragraph, then Steps', async () => {
  const firstParagraph = `Opening marker ${'complete source text '.repeat(20)}first paragraph marker.`;
  const finalParagraph = 'Final paragraph marker.';
  const goal = `${firstParagraph}\n\n${finalParagraph}`;
  await mkdir(goalScreenshotDir, { recursive: true });

  for (const theme of ['dark', 'light']) {
    const booted = await bootApp({
      globalConfig: { theme },
      prepare: async (conceptionDir) => {
        const projectDir = join(conceptionDir, 'projects', '2026-08', '2026-08-12-long-goal');
        await mkdir(projectDir, { recursive: true });
        await writeFile(
          join(projectDir, 'README.md'),
          `---\ndate: 2026-08-12\nkind: project\nstatus: now\n---\n\n# Long goal\n\n## Goal\n\n${firstParagraph}\n\n\n${finalParagraph}\n\n## Steps\n\n- [ ] Only step\n\n## Timeline\n\n- 2026-08-12 — Later section marker.\n`,
          'utf8',
        );
      },
    });
    try {
      const win = booted.window;
      await win.locator('article.row', { hasText: 'Long goal' }).click();

      const sections = win.locator('.project-preview .preview-content > .preview-section');
      const goalSection = sections.filter({
        has: win.locator('.preview-section-title', { hasText: /^Goal$/ }),
      });
      const goalProse = goalSection.locator('p');
      expect(goal.length).toBeGreaterThan(300);
      await expect(goalProse).toHaveText(goal);
      expect(await goalProse.evaluate((element) => element.textContent)).toBe(goal);
      expect(await goalProse.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe(
        'pre-line',
      );
      await expect(goalSection).not.toContainText('Later section marker');
      // The Goal reads at least as strong as the steps under it.
      const typeOf = (selector: string) =>
        win.locator(selector).evaluate((element) => {
          const { color, fontSize } = getComputedStyle(element);
          return { color, fontSize };
        });
      expect(await typeOf('.preview-section[data-section="goal"] > p')).toEqual(
        await typeOf('.preview-steps .step-text-editable'),
      );
      await expect(sections.locator('.preview-section-title')).toHaveText([
        'Goal',
        'Steps',
        'Files',
        'Activity',
      ]);
      await expect(win.locator('.project-section-link')).toHaveText([
        'Goal',
        'Steps0/1',
        'Files0',
        'Activity1',
      ]);
      await win.screenshot({ path: join(goalScreenshotDir, `goal-section-${theme}.png`) });
    } finally {
      await booted.cleanup();
    }
  }
});

test('project preview starts at Steps for an item without a Goal', async () => {
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const projectDir = join(conceptionDir, 'projects', '2026-08', '2026-08-12-no-goal');
      await mkdir(projectDir, { recursive: true });
      await writeFile(
        join(projectDir, 'README.md'),
        `---\ndate: 2026-08-12\nkind: project\nstatus: now\n---\n\n# No goal\n`,
        'utf8',
      );
    },
  });
  try {
    const win = booted.window;
    await win.locator('article.row', { hasText: 'No goal' }).click();
    await expect(win.locator('.preview-content .preview-section-title')).toHaveText([
      'Steps',
      'Files',
      'Activity',
    ]);
    await expect(win.locator('.project-section-link')).toHaveText(['Files0', 'Activity0']);
    // The Goal's stronger type must not leak onto the empty-steps message.
    const typeOf = (message: string) =>
      win.locator('.preview-empty', { hasText: message }).evaluate((element) => {
        const { color, fontSize } = getComputedStyle(element);
        return { color, fontSize };
      });
    expect(await typeOf('No steps yet.')).toEqual(await typeOf('No files besides README.md yet.'));
  } finally {
    await booted.cleanup();
  }
});

test('a half-typed step stays with its own project when another opens', async () => {
  // Both projects are stepless, so the add-step input shows in each. Text typed
  // on the child must neither reach the parent, whose README an Enter would
  // then change, nor be lost while the parent is on screen.
  const booted = await bootApp({
    prepare: async (conceptionDir) => {
      const month = join(conceptionDir, 'projects', '2026-04');
      await mkdir(join(month, '2026-04-20-parent-plan'), { recursive: true });
      await writeFile(
        join(month, '2026-04-20-parent-plan', 'README.md'),
        `---\ndate: 2026-04-20\nkind: project\nstatus: now\n---\n\n# Parent plan\n\n## Goal\n\nStepless parent fixture.\n`,
        'utf8',
      );
      await mkdir(join(month, '2026-04-21-child-impl'), { recursive: true });
      await writeFile(
        join(month, '2026-04-21-child-impl', 'README.md'),
        `---\ndate: 2026-04-21\nkind: project\nstatus: now\nparent: 2026-04-20-parent-plan\n---\n\n# Child impl\n\n## Goal\n\nStepless child fixture.\n`,
        'utf8',
      );
    },
  });
  try {
    const win = booted.window;

    await win.locator('.title-text', { hasText: 'Child impl' }).click();
    await win.waitForSelector('.project-preview', { state: 'visible' });
    await expect(win.locator('.project-preview:visible .project-title')).toHaveText('Child impl');

    // Opening a project never takes the focus, even with that input showing.
    const addInput = win.locator('.project-preview:visible .add-step-form input');
    await expect(addInput).not.toBeFocused();
    await addInput.fill('half-typed step');

    await win.click('.project-preview button.parent-banner-name');
    await expect(win.locator('.project-preview:visible .project-title')).toHaveText('Parent plan');
    await expect(addInput).toHaveValue('');

    await win.locator('.project-tab-open', { hasText: 'Child impl' }).click();
    await expect(addInput).toHaveValue('half-typed step');
  } finally {
    await booted.cleanup();
  }
});

test('a pointer gesture past the drag threshold does not open the preview', async () => {
  const booted = await bootApp();
  try {
    const win = booted.window;
    const card = win.locator('article.row').first();
    await expect(card).toHaveAttribute('data-status-card', 'now');

    // Press → move past the 4px DRAG_THRESHOLD_PX → release inside the same
    // lane. The gesture becomes a drag, so the click the browser synthesises
    // on release must be swallowed instead of opening the preview.
    const box = await card.boundingBox();
    if (!box) throw new Error('card has no bounding box');
    const startX = box.x + box.width / 2;
    const startY = box.y + 16;
    await win.mouse.move(startX, startY);
    await win.mouse.down();
    await win.mouse.move(startX, startY + 10, { steps: 3 });
    await win.mouse.up();

    // Modal-open is synchronous with the click, so a short settle is enough
    // to prove no preview appeared; the release over the card's own lane must
    // also leave the status untouched.
    await win.waitForTimeout(300);
    await expect(win.locator('.project-preview')).toHaveCount(0);
    await expect(card).toHaveAttribute('data-status-card', 'now');
  } finally {
    await booted.cleanup();
  }
});
