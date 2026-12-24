import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { holdFirstCalls } from './fixtures/ipc-hold';

/**
 * A project opens in the right side, in a tab, in front of the pane: the line at
 * the top never moves, the terminal is never touched, and a document opens over
 * the project without disturbing it.
 */

const TITLES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];

const projectDir = (root: string, title: string): string =>
  join(root, 'projects', '2026-05', `2026-05-01-${title.toLowerCase()}`);

const closeButton = (page: Page, title: string): Locator =>
  page.getByRole('button', { name: `Close ${title}`, exact: true });

/** Longer than the frames over which a terminal shown again asks for the focus. */
const TERMINAL_SETTLE_MS = 700;

/** Boot with the terminal open on a tab that has taken the focus. */
async function bootWithTerminal(prepare = seedProjects): Promise<BootedApp> {
  const booted = await bootApp({
    prepare,
    globalConfig: {
      layout: { terminal: true },
      agents: [{ id: 'fixture', label: 'Fixture', command: '/bin/echo' }],
    },
  });
  await booted.window.evaluate(() =>
    window.condash.termSpawn({ side: 'my', command: 'sleep 120' }),
  );
  await expect(booted.window.locator('.terminal-pane .xterm-helper-textarea')).toBeFocused();
  return booted;
}

/** The returning terminal must leave the focus on this tab. */
async function expectTabKeepsFocus(page: Page, title: string): Promise<void> {
  await expect(shownTitle(page)).toHaveText(title);
  await expect(page.locator('.terminal-pane.closed')).toHaveCount(0);
  await page.waitForTimeout(TERMINAL_SETTLE_MS);
  await expect(tabs(page).filter({ hasText: title })).toBeFocused();
}

/** One automation, for its unsaved edits. */
async function seedAutomation(root: string): Promise<void> {
  await seedProjects(root);
  const dir = join(root, 'tasks', 'fixture');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'task.json'),
    JSON.stringify({ name: 'Fixture task', agent: 'fixture' }),
  );
  await writeFile(join(dir, 'prompt.md'), 'Review');
}

/** Five projects, tall enough to scroll, each with a note. */
async function seedProjects(root: string): Promise<void> {
  await writeFile(join(root, 'knowledge', 'probe.md'), '# Knowledge probe\n');
  for (const title of TITLES) {
    const dir = projectDir(root, title);
    await mkdir(join(dir, 'notes'), { recursive: true });
    const steps = Array.from({ length: 30 }, (_, index) => `- [ ] ${title} step ${index + 1}`);
    await writeFile(
      join(dir, 'README.md'),
      `---\ndate: 2026-05-01\nkind: project\nstatus: now\n---\n\n# ${title}\n\n## Goal\n\n${title} goal.\n\n## Steps\n\n${steps.join('\n')}\n`,
    );
    await writeFile(join(dir, 'notes', '01-note.md'), `# ${title} note\n\nBody.\n`);
  }
}

const card = (page: Page, title: string): Locator =>
  page.locator('article.row', { has: page.locator('.title-text', { hasText: title }) });
const shownTitle = (page: Page): Locator => page.locator('.project-title:visible');
const tabs = (page: Page): Locator => page.locator('.project-tab-open');
const railButton = (page: Page, name: string): Locator =>
  page.locator('.rail').getByRole('button', { name, exact: true });
const scroller = (page: Page): Locator => page.locator('.preview-content:visible');
const scrollTop = (page: Page): Promise<number> =>
  scroller(page).evaluate((element) => element.scrollTop);

async function openProjects(page: Page, ...titles: string[]): Promise<void> {
  for (const title of titles) {
    await card(page, title).click();
    await expect(shownTitle(page)).toHaveText(title);
  }
}

test('projects open in up to four tabs, and the fifth replaces the one seen longest ago', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha', 'Bravo', 'Charlie', 'Delta');
    await expect(tabs(page)).toHaveText(['Alpha', 'Bravo', 'Charlie', 'Delta']);

    // Seeing a project again moves neither its tab nor the others.
    await tabs(page).filter({ hasText: 'Alpha' }).click();
    await expect(shownTitle(page)).toHaveText('Alpha');
    await expect(tabs(page)).toHaveText(['Alpha', 'Bravo', 'Charlie', 'Delta']);

    await openProjects(page, 'Echo');
    await expect(tabs(page)).toHaveText(['Alpha', 'Charlie', 'Delta', 'Echo']);
    await expect(page.locator('.project-tab-open[aria-current]')).toHaveText('Echo');

    // Closing the one on screen goes back through what was seen before it.
    const close = (title: string): Promise<void> =>
      page.getByRole('button', { name: `Close ${title}`, exact: true }).click();
    await close('Echo');
    await expect(shownTitle(page)).toHaveText('Alpha');
    await close('Charlie');
    await expect(shownTitle(page)).toHaveText('Alpha');
    await close('Alpha');
    await expect(shownTitle(page)).toHaveText('Delta');
    await close('Delta');
    await expect(page.locator('.project-preview')).toHaveCount(0);
    await expect(page.locator('.repos-pane, .pane-working .empty').first()).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('the way back names the last pane, and the tabs do not move', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    const line = page.locator('.right-side-line');
    const tabLeft = async (): Promise<number> => (await tabs(page).first().boundingBox())!.x;
    const pressed = page.locator('.rail-item[aria-pressed="true"]');

    await railButton(page, 'Knowledge').click();
    await expect(line).toHaveText('Knowledge');
    await openProjects(page, 'Alpha', 'Bravo');
    await expect(pressed).toHaveCount(0);
    await expect(page.locator('.pane-working')).toHaveCount(0);
    const left = await tabLeft();

    await page.getByRole('button', { name: 'Back to Knowledge' }).click();
    await expect(page.locator('.knowledge-pane')).toBeVisible();
    await expect(railButton(page, 'Knowledge')).toHaveAttribute('aria-pressed', 'true');
    await expect(tabs(page)).toHaveText(['Alpha', 'Bravo']);
    expect(await tabLeft()).toBe(left);

    // Any button shows its pane, the last one's included; a lit one hides the
    // right side.
    await tabs(page).first().click();
    await railButton(page, 'Knowledge').click();
    await expect(page.locator('.knowledge-pane')).toBeVisible();
    await tabs(page).first().click();
    await railButton(page, 'Logs').click();
    await expect(page.locator('.logs-pane')).toBeVisible();
    await tabs(page).first().click();
    await page.getByRole('button', { name: 'Back to Logs' }).click();
    await railButton(page, 'Logs').click();
    await expect(page.locator('.right-side')).toBeHidden();

    // With the right side hidden, a card brings it back.
    await card(page, 'Charlie').click();
    await expect(shownTitle(page)).toHaveText('Charlie');
    await expect(tabs(page)).toHaveText(['Alpha', 'Bravo', 'Charlie']);
    await expect(page.getByRole('button', { name: 'Back to Logs' })).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('a right side hidden since the start comes back with Code behind the project', async () => {
  const booted = await bootApp({
    prepare: seedProjects,
    globalConfig: { layout: { working: 'none' } },
  });
  try {
    const page = booted.window;
    await expect(page.locator('.right-side')).toBeHidden();
    await openProjects(page, 'Alpha');
    await page.getByRole('button', { name: 'Back to Code' }).click();
    await expect(railButton(page, 'Code (Ctrl+Shift+C)')).toHaveAttribute('aria-pressed', 'true');

    // Tabs are for the session: a restart opens on the pane.
    const { window } = await booted.restart();
    await expect(card(window, 'Alpha')).toBeVisible();
    await expect(window.locator('.project-tab')).toHaveCount(0);
    await expect(window.locator('.pane-working')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('the terminal keeps its height and its tab while projects come and go', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({
    prepare: seedProjects,
    globalConfig: { layout: { terminal: true } },
  });
  try {
    const page = booted.window;
    for (const command of ['printf one; sleep 60', 'printf two; sleep 60']) {
      const { id } = await page.evaluate(
        (value) => window.condash.termSpawn({ side: 'my', command: value }),
        command,
      );
      await expect(page.locator(`[data-sid="${id}"]`)).toBeAttached();
    }
    const terminal = async (): Promise<unknown> => ({
      box: await page.locator('.terminal-pane').boundingBox(),
      closed: await page.locator('.terminal-pane.closed').count(),
      tab: await page.locator('.terminal-tab.active').getAttribute('data-sid'),
    });
    await expect(page.locator('.terminal-tab.active')).toHaveCount(1);
    const before = await terminal();
    expect(before).toMatchObject({ closed: 0, tab: expect.any(String) });

    await openProjects(page, 'Alpha', 'Bravo');
    expect(await terminal()).toEqual(before);
    await tabs(page).first().click();
    expect(await terminal()).toEqual(before);
    await page.getByRole('button', { name: /^Back to/ }).click();
    expect(await terminal()).toEqual(before);
    await tabs(page).first().click();
    await page.getByRole('button', { name: 'Close Alpha', exact: true }).click();
    expect(await terminal()).toEqual(before);

    // A document may hide it while open, and gives it back as it was.
    await page.locator('.file-tree-name:visible', { hasText: '01-note.md' }).click();
    await expect(page.locator('.note-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.note-modal')).toHaveCount(0);
    await expect.poll(terminal).toEqual(before);
  } finally {
    await booted.cleanup();
  }
});

test('a project keeps its place behind a document, another project and a pane', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha');
    await page.getByRole('button', { name: /^Files/ }).click();
    const note = page.locator('.file-tree-name:visible', { hasText: '01-note.md' });
    await expect(note).toBeInViewport();
    // The header stays while the page scrolls under it.
    await expect(page.locator('.project-sections:visible')).toBeInViewport();
    await expect(shownTitle(page)).toBeInViewport();
    await expect
      .poll(async () => {
        const first = await scrollTop(page);
        await page.waitForTimeout(100);
        return first === (await scrollTop(page)) && first > 0;
      })
      .toBe(true);
    const place = await scrollTop(page);

    await note.click();
    await expect(page.locator('.note-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.note-modal')).toHaveCount(0);
    await expect(shownTitle(page)).toHaveText('Alpha');
    expect(await scrollTop(page)).toBe(place);

    await openProjects(page, 'Bravo');
    expect(await scrollTop(page)).toBe(0);
    await tabs(page).first().click();
    expect(await scrollTop(page)).toBe(place);
    await page.getByRole('button', { name: /^Back to/ }).click();
    await tabs(page).first().click();
    expect(await scrollTop(page)).toBe(place);
  } finally {
    await booted.cleanup();
  }
});

test('Escape cancels a step edit or closes a menu, and never closes the project', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha');
    await page.keyboard.press('Escape');
    await expect(shownTitle(page)).toHaveText('Alpha');

    await page.locator('.step-text-editable:visible').first().click();
    const field = page.locator('.step-edit-input:visible');
    await expect(field).toBeFocused();
    await field.fill('Changed');
    await field.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(page.locator('.step-text-editable:visible').first()).toHaveText('Alpha step 1');

    await page.locator('.status-select:visible').click();
    await expect(page.locator('.status-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.status-menu')).toHaveCount(0);
    await expect(shownTitle(page)).toHaveText('Alpha');
  } finally {
    await booted.cleanup();
  }
});

test('unsaved automation edits are asked about before a project takes the pane', async () => {
  const booted = await bootApp({
    globalConfig: { agents: [{ id: 'fixture', label: 'Fixture', command: '/bin/echo' }] },
    prepare: seedAutomation,
  });
  try {
    const page = booted.window;
    const prompt = page.getByRole('alertdialog', { name: 'Discard automation edits?' });
    await railButton(page, 'Automations').click();
    await page.locator('.tasks-row').click();
    const name = page.locator('.tasks-editor input[type="text"]').first();
    await name.fill('Unsaved edit');

    // The editor covers the window, so the card is clicked from script.
    const clickCard = (): Promise<void> =>
      card(page, 'Alpha').evaluate((element: HTMLElement) => element.click());
    await clickCard();
    await prompt.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await expect(name).toHaveValue('Unsaved edit');
    await expect(page.locator('.project-tab')).toHaveCount(0);

    await clickCard();
    await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(shownTitle(page)).toHaveText('Alpha');
    await expect(page.locator('.tasks-editor')).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to Automations' }).click();
    await expect(page.locator('.tasks-pane')).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

test('a project opened by search over Automations keeps the focus', async () => {
  const booted = await bootWithTerminal(seedAutomation);
  try {
    const page = booted.window;
    const searchFor = async (title: string): Promise<void> => {
      await sendMenu(booted.app, 'search');
      await page.locator('.search-modal-input').fill(`${title} goal`);
      await page.locator('.search-row', { hasText: title }).first().click();
    };
    await railButton(page, 'Automations').click();
    await expect(page.locator('.tasks-row')).toBeVisible();
    await searchFor('Alpha');
    await expectTabKeepsFocus(page, 'Alpha');

    // The same once unsaved edits have been asked about.
    await page.getByRole('button', { name: 'Back to Automations' }).click();
    await page.locator('.tasks-row').click();
    await page.locator('.tasks-editor input[type="text"]').first().fill('Unsaved edit');
    await searchFor('Bravo');
    await page
      .getByRole('alertdialog', { name: 'Discard automation edits?' })
      .getByRole('button', { name: 'Discard', exact: true })
      .click();
    await expectTabKeepsFocus(page, 'Bravo');
  } finally {
    await booted.cleanup();
  }
});

test('the terminal waits for the answer about unsaved edits, and only then changes', async () => {
  const booted = await bootWithTerminal(seedAutomation);
  try {
    const page = booted.window;
    const hidden = page.locator('.terminal-pane.closed');
    const prompt = page.getByRole('alertdialog', { name: 'Discard automation edits?' });
    const answer = async (name: string): Promise<void> => {
      await prompt.getByRole('button', { name, exact: true }).click();
      await expect(prompt).toHaveCount(0);
    };
    await railButton(page, 'Automations').click();
    await page.locator('.tasks-row').click();
    const editor = page.locator('.tasks-editor');
    await editor.locator('input[type="text"]').first().fill('Unsaved edit');
    await expect(hidden).toHaveCount(1);

    // The window closes and the project exists even when the edits are kept.
    await sendMenu(booted.app, 'new-project');
    const form = page.locator('.new-project-modal');
    await form.locator('input[type="text"]').first().fill('Fresh project');
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(prompt).toBeVisible();
    await expect(form).toHaveCount(0);
    await answer('Keep editing');
    await expect(editor).toBeVisible();
    await expect(card(page, 'Fresh project')).toHaveCount(1);
    await expect(page.locator('.project-tab')).toHaveCount(0);
    await expect(hidden).toHaveCount(1);

    // A pane change leaves alone a terminal the user has shown over the editor.
    await sendMenu(booted.app, 'toggle-terminal');
    await expect(hidden).toHaveCount(0);
    for (const name of ['Keep editing', 'Discard']) {
      await sendMenu(booted.app, 'show-code');
      await expect(prompt).toBeVisible();
      await expect(hidden).toHaveCount(0);
      await answer(name);
      await expect(hidden).toHaveCount(0);
    }
    await expect(editor).toHaveCount(0);

    // Hidden by the editor again, it returns once a pane change discards the edits.
    await railButton(page, 'Automations').click();
    await page.locator('.tasks-row').click();
    await editor.locator('input[type="text"]').first().fill('Unsaved edit');
    await expect(hidden).toHaveCount(1);
    await sendMenu(booted.app, 'show-code');
    await answer('Discard');
    await expect(hidden).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a note found by search opens over its project', async () => {
  const booted = await bootWithTerminal();
  try {
    const page = booted.window;
    await sendMenu(booted.app, 'search');
    await page.locator('.search-modal-input').fill('Charlie note');
    await page.locator('.search-row', { hasText: 'Charlie note' }).first().click();
    await expect(page.locator('.note-modal')).toBeVisible();
    await expect(page.locator('.search-modal')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expectTabKeepsFocus(page, 'Charlie');
  } finally {
    await booted.cleanup();
  }
});

test('a removed project loses its tab, and a new one opens in a tab', async () => {
  const booted = await bootWithTerminal();
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha', 'Bravo');
    await rm(projectDir(booted.conceptionDir, 'Bravo'), { recursive: true });
    await expect(tabs(page)).toHaveText(['Alpha'], { timeout: 10_000 });
    await expect(shownTitle(page)).toHaveText('Alpha');

    await sendMenu(booted.app, 'new-project');
    const form = page.locator('.new-project-modal');
    await form.locator('input[type="text"]').first().fill('Fresh project');
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(form).toHaveCount(0);
    await expectTabKeepsFocus(page, 'Fresh project');
    await expect(tabs(page)).toHaveText(['Alpha', 'Fresh project']);
  } finally {
    await booted.cleanup();
  }
});

test('a half-typed step outlives the loss of its tab, not its closing', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    const field = page.locator('.add-step-form input:visible');
    await openProjects(page, 'Alpha');
    await page.locator('.add-step-button:visible').click();
    await expect(field).toBeFocused();
    await field.fill('half-typed step');

    await openProjects(page, 'Bravo', 'Charlie', 'Delta', 'Echo');
    await expect(tabs(page)).toHaveText(['Bravo', 'Charlie', 'Delta', 'Echo']);
    await expect(field).toHaveCount(0);
    await openProjects(page, 'Alpha');
    await expect(field).toHaveValue('half-typed step');
    await expect(field).not.toBeFocused();

    await closeButton(page, 'Alpha').click();
    await openProjects(page, 'Alpha');
    await expect(field).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a project menu closes when another pane or a window takes its place', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    const menus = page.locator('.status-menu, .action-dropdown-menu');
    const triggers = [
      '.status-select:visible',
      '.project-terminal-actions:visible',
      '.project-header-actions:visible [aria-label="More"]',
    ];
    for (const command of ['show-code', 'search']) {
      for (const trigger of triggers) {
        await openProjects(page, 'Alpha');
        await page.locator(trigger).click();
        await expect(menus).toHaveCount(1);
        await sendMenu(booted.app, command);
        await expect(menus).toHaveCount(0);
        if (command === 'search') {
          await expect(page.locator('.search-modal')).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.locator('.search-modal')).toHaveCount(0);
        }
      }
    }
  } finally {
    await booted.cleanup();
  }
});

test('a project keeps its place when a search over it opens another', async () => {
  const booted = await bootWithTerminal();
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha');
    await scroller(page).evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    const place = await scrollTop(page);
    expect(place).toBeGreaterThan(0);

    await sendMenu(booted.app, 'search');
    // The terminal hides, so the taller view reaches its end sooner.
    await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
    await expect.poll(() => scrollTop(page)).toBeLessThan(place);
    await page.locator('.search-modal-input').fill('Bravo goal');
    await page.locator('.search-row', { hasText: 'Bravo' }).first().click();
    await expectTabKeepsFocus(page, 'Bravo');
    await tabs(page).filter({ hasText: 'Alpha' }).click();
    await expect.poll(() => scrollTop(page)).toBe(place);

    // Found again while it is already on screen, the project takes the focus too.
    await sendMenu(booted.app, 'search');
    await page.locator('.search-modal-input').fill('Alpha goal');
    await page.locator('.search-row', { hasText: 'Alpha' }).first().click();
    await expectTabKeepsFocus(page, 'Alpha');
  } finally {
    await booted.cleanup();
  }
});

test('closing a document gives the focus back to what opened it', async () => {
  test.setTimeout(60_000);
  const booted = await bootWithTerminal();
  try {
    const page = booted.window;
    const openAndClose = async (opener: Locator, focused = opener): Promise<void> => {
      await opener.click();
      await expect(page.locator('.note-modal')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.note-modal')).toHaveCount(0);
      await page.waitForTimeout(TERMINAL_SETTLE_MS);
      await expect(focused).toBeFocused();
    };
    const note = page.locator('.project-preview button:visible', { hasText: '01-note.md' });
    await openProjects(page, 'Alpha');
    await openAndClose(note);
    await page.getByRole('button', { name: /^Back to/ }).click();
    await railButton(page, 'Knowledge').click();
    // A knowledge card takes no focus: its pane does.
    await openAndClose(
      page.locator('.knowledge-card', { hasText: 'Knowledge probe' }),
      page.locator('.pane-working :focus'),
    );

    await sendMenu(booted.app, 'toggle-terminal');
    await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
    await tabs(page).first().click();
    await openAndClose(note);

    // Shown again, the terminal takes the focus as before.
    await sendMenu(booted.app, 'toggle-terminal');
    await expect(page.locator('.terminal-pane .xterm-helper-textarea')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the focus stays in the right side when its control goes away', async () => {
  const booted = await bootApp({
    prepare: async (root) => {
      await seedProjects(root);
      await writeFile(
        join(projectDir(root, 'Echo'), 'README.md'),
        '---\ndate: 2026-05-01\nkind: project\nstatus: now\n---\n\n# Echo\n\n## Steps\n',
      );
    },
  });
  try {
    const page = booted.window;
    const tab = (title: string): Locator => tabs(page).filter({ hasText: title });
    await openProjects(page, 'Alpha', 'Bravo', 'Charlie');

    const moreButton = page.locator('.project-header-actions:visible [aria-label="More"]');
    for (const trigger of [page.locator('.status-select:visible'), moreButton]) {
      await trigger.click();
      await page.locator('.status-menu button, .project-more-menu button').first().focus();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    }
    const addButton = page.locator('.add-step-button:visible');
    await addButton.click();
    await page.keyboard.press('Escape');
    await expect(addButton).toBeFocused();

    // The marker of a step takes over from the field that edited it.
    const firstStep = page.locator('.step:visible').first();
    for (const [key, typed, text] of [
      ['Escape', 'Dropped', 'Charlie step 1'],
      ['Enter', 'Changed', 'Changed'],
    ]) {
      await firstStep.locator('.step-text').click();
      await firstStep.locator('input').fill(typed);
      await page.keyboard.press(key);
      await expect(firstStep.locator('.step-text')).toHaveText(text);
      await expect(firstStep.locator('.step-toggle')).toBeFocused();
    }
    await expect(page.locator('.toast')).toHaveCount(0);

    // The first step of a project replaces the field by the button.
    await openProjects(page, 'Echo');
    await page.locator('.add-step-form input:visible').fill('First step');
    await page.keyboard.press('Enter');
    await expect(page.locator('.step-text:visible')).toHaveText('First step');
    await expect(addButton).toBeFocused();
    await closeButton(page, 'Echo').click();
    await expect(shownTitle(page)).toHaveText('Charlie');

    await closeButton(page, 'Charlie').click();
    await expect(tab('Bravo')).toBeFocused();
    await closeButton(page, 'Alpha').click();
    await expect(tab('Bravo')).toBeFocused();

    const focusInPane = (): Promise<boolean> =>
      page.evaluate(() => !!document.activeElement?.closest('.pane-working, .rail'));
    await page.getByRole('button', { name: /^Back to/ }).click();
    expect(await focusInPane()).toBe(true);
    await openProjects(page, 'Alpha');
    await page.getByRole('button', { name: /^Back to/ }).click();
    // Behind the pane, the neighbouring tab takes it, then the pane.
    await closeButton(page, 'Bravo').click();
    await expect(tab('Alpha')).toBeFocused();
    await closeButton(page, 'Alpha').click();
    expect(await focusInPane()).toBe(true);
  } finally {
    await booted.cleanup();
  }
});

test('a project that leaves the screen with the focus gives it to what replaces it', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    const focusInPane = (): Promise<boolean> =>
      page.evaluate(() => !!document.activeElement?.closest('.pane-working, .rail'));
    await openProjects(page, 'Alpha', 'Bravo');
    const status = page.locator('.status-select:visible');

    await status.focus();
    await sendMenu(booted.app, 'show-code');
    await expect(page.locator('.pane-project:visible')).toHaveCount(0);
    await expect.poll(focusInPane).toBe(true);

    // From inside an open menu, which is drawn outside the project.
    await tabs(page).filter({ hasText: 'Bravo' }).click();
    await status.click();
    await page.locator('.status-menu button').first().focus();
    await sendMenu(booted.app, 'show-code');
    await expect(page.locator('.status-menu')).toHaveCount(0);
    await expect.poll(focusInPane).toBe(true);

    await tabs(page).filter({ hasText: 'Bravo' }).click();
    await status.focus();
    await rm(projectDir(booted.conceptionDir, 'Bravo'), { recursive: true });
    await expect(tabs(page)).toHaveText(['Alpha'], { timeout: 10_000 });
    await expect(tabs(page).first()).toBeFocused();

    // A focus elsewhere stays where it is.
    const other = railButton(page, 'Knowledge');
    await other.focus();
    await sendMenu(booted.app, 'show-code');
    await expect(page.locator('.pane-project:visible')).toHaveCount(0);
    await expect(other).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

for (const [name, act] of [
  [
    'from a project, by accelerator',
    async (page, app) => {
      await openProjects(page, 'Alpha');
      await page.locator('.status-select:visible').focus();
      await sendMenu(app, 'show-knowledge');
      return page.locator('.pane-working :focus, .rail :focus');
    },
  ],
  [
    'from inside the pane that goes away, by accelerator',
    async (page, app) => {
      await page.locator('.pane-working .empty-cta').focus();
      await sendMenu(app, 'show-knowledge');
      return page.locator('.pane-working :focus, .rail :focus');
    },
  ],
  [
    'by a button of the right bar',
    async (page) => {
      await railButton(page, 'Knowledge').click();
      return railButton(page, 'Knowledge');
    },
  ],
  [
    'with the focus on another control',
    async (page, app) => {
      const control = page.locator('.projects-filter-input');
      await control.focus();
      await sendMenu(app, 'show-knowledge');
      return control;
    },
  ],
] as [string, (page: Page, app: BootedApp['app']) => Promise<Locator>][]) {
  test(`a pane change does not give the focus to the terminal: ${name}`, async () => {
    const booted = await bootWithTerminal();
    try {
      const page = booted.window;
      // A new tab repaints once more, and takes the focus with it.
      await page.waitForTimeout(TERMINAL_SETTLE_MS);
      const focused = await act(page, booted.app);
      await expect(page.locator('.knowledge-pane')).toBeVisible();
      await page.waitForTimeout(TERMINAL_SETTLE_MS);
      await expect(focused).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('the first opening of Resources keeps the focus once its files arrive', async () => {
  const booted = await bootWithTerminal(async (root) => {
    await seedProjects(root);
    await mkdir(join(root, 'resources'), { recursive: true });
    await writeFile(join(root, 'resources', 'probe.md'), '# Resource probe\n');
  });
  try {
    const page = booted.window;
    await page.waitForTimeout(TERMINAL_SETTLE_MS);
    const read = await holdFirstCalls(booted.app, 'readResourcesTree', 1);
    await page.locator('.pane-working .empty-cta').focus();
    await sendMenu(booted.app, 'show-resources');
    await expect(page.locator('.resources-pane')).toBeVisible();
    await expect.poll(() => read.count()).toBe(1);
    const focused = page.locator('.pane-working :focus, .rail :focus');
    await expect(focused).toHaveCount(1);

    await read.releaseWithOriginal(0);
    await expect(page.locator('.resources-card', { hasText: 'Resource probe' })).toBeVisible();
    await page.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(focused).toHaveCount(1);
  } finally {
    await booted.cleanup();
  }
});

test('a pane change by accelerator leaves the focus in the terminal that had it', async () => {
  const booted = await bootWithTerminal();
  try {
    const page = booted.window;
    await page.waitForTimeout(TERMINAL_SETTLE_MS);
    await sendMenu(booted.app, 'show-knowledge');
    await expect(page.locator('.knowledge-pane')).toBeVisible();
    await page.waitForTimeout(TERMINAL_SETTLE_MS);
    await expect(page.locator('.terminal-pane .xterm-helper-textarea')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the terminal takes the focus when it is shown, on a tab switch and on "Work on"', async () => {
  const booted = await bootWithTerminal();
  try {
    const page = booted.window;
    const terminalFocus = page.locator('.terminal-pane .xterm-helper-textarea:focus');
    const leaveTerminal = async (): Promise<void> => {
      await railButton(page, 'Knowledge').focus();
      await expect(terminalFocus).toHaveCount(0);
    };
    const toggle = page
      .locator('.terminal-header')
      .getByRole('button', { name: 'Terminal', exact: true });
    await toggle.click();
    await expect(page.locator('.terminal-pane.closed')).toHaveCount(1);
    await leaveTerminal();
    await toggle.click();
    await expect(terminalFocus).toHaveCount(1);

    await page.evaluate(() => window.condash.termSpawn({ side: 'my', command: 'sleep 120' }));
    await expect(page.locator('.terminal-tabs [data-sid]')).toHaveCount(2);
    await leaveTerminal();
    await page.locator('.terminal-tabs [data-sid]').first().click();
    await expect(terminalFocus).toHaveCount(1);

    await openProjects(page, 'Alpha');
    await leaveTerminal();
    await page.locator('.project-preview:visible').getByText('Work on', { exact: true }).click();
    await expect(terminalFocus).toHaveCount(1);
  } finally {
    await booted.cleanup();
  }
});

test('closing a document opened from another gives the focus back to the first', async () => {
  const booted = await bootApp({
    prepare: async (root) => {
      await seedProjects(root);
      const notes = join(projectDir(root, 'Alpha'), 'notes');
      await writeFile(join(notes, 'page.mdx'), '# Page\n');
      await writeFile(join(notes, '01-note.md'), '# Alpha note\n\n[The page](page.mdx)\n');
    },
  });
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha');
    const opener = page.locator('.project-preview button:visible', { hasText: '01-note.md' });
    await opener.click();
    const link = page.locator('.note-modal a', { hasText: 'The page' });
    await link.click();
    const document = page.locator('.mdx-modal');
    await document.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(document).toHaveCount(0);
    await expect(link).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.note-modal')).toHaveCount(0);
    await expect(opener).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a step that fails to save keeps its text', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha');
    await booted.app.evaluate(({ ipcMain }) => {
      for (const channel of ['addStep', 'editStepText']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => {
          throw new Error('Disk full');
        });
      }
    });
    const toast = page.locator('.toast');

    await page.locator('.add-step-button:visible').click();
    const newStep = page.locator('.add-step-form input:visible');
    await newStep.fill('Kept step');
    await newStep.press('Enter');
    await expect(toast).toContainText('Add step failed');
    await expect(newStep).toHaveValue('Kept step');
    await expect(newStep).toBeFocused();

    await page.locator('.step-text:visible').first().click();
    const edited = page.locator('.step input:visible');
    await edited.fill('Kept edit');
    await edited.press('Enter');
    await expect(toast).toContainText('Edit step failed');
    await expect(edited).toHaveValue('Kept edit');
    await expect(edited).toBeFocused();

    // The new step is still a draft: it outlives the loss of the tab.
    await openProjects(page, 'Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha');
    await expect(newStep).toHaveValue('Kept step');
  } finally {
    await booted.cleanup();
  }
});

test('a failed step edit keeps its text while another step is edited', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha');
    await booted.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('editStepText');
      ipcMain.handle('editStepText', () => {
        throw new Error('Disk full');
      });
    });
    const row = (index: number): Locator => page.locator('.step:visible').nth(index);
    await row(0).locator('.step-text').click();
    await row(0).locator('input').fill('Kept edit');
    await row(1).locator('.step-text').click();
    await expect(page.locator('.toast')).toContainText('Edit step failed');
    await expect(row(0).locator('input')).toHaveValue('Kept edit');
    await expect(row(1).locator('input')).toHaveValue('Alpha step 2');
    await expect(row(1).locator('input')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a failed step edit outlives the loss of its tab, not its closing', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await openProjects(page, 'Alpha');
    await booted.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('editStepText');
      ipcMain.handle('editStepText', () => {
        throw new Error('Disk full');
      });
    });
    const field = page.locator('.step input:visible');
    await page.locator('.step-text:visible').nth(1).click();
    await field.fill('Kept edit');
    await field.press('Enter');
    await expect(page.locator('.toast')).toContainText('Edit step failed');
    await openProjects(page, 'Bravo', 'Charlie', 'Delta', 'Echo');
    await expect(tabs(page)).toHaveText(['Bravo', 'Charlie', 'Delta', 'Echo']);
    await openProjects(page, 'Alpha');
    await expect(page.locator('.step:visible').nth(1).locator('input')).toHaveValue('Kept edit');

    await closeButton(page, 'Alpha').click();
    await openProjects(page, 'Alpha');
    await expect(field).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

/** The steps of a project on disk, and what each row of the project on screen shows. */
const stepsFile = (booted: BootedApp, title: string): string =>
  join(projectDir(booted.conceptionDir, title), 'README.md');
const writeSteps = (booted: BootedApp, title: string, steps: string[]): Promise<void> =>
  writeFile(
    stepsFile(booted, title),
    `---\ndate: 2026-05-01\nkind: project\nstatus: now\n---\n\n# ${title}\n\n## Steps\n\n${steps.map((step) => `- [ ] ${step}\n`).join('')}`,
  );
const stepsOnDisk = async (booted: BootedApp, title: string): Promise<string[]> =>
  (await readFile(stepsFile(booted, title), 'utf8'))
    .split('\n')
    .filter((line) => line.startsWith('- ['))
    .map((line) => line.slice(6));
const stepRows = (page: Page): Promise<string[]> =>
  page.locator('.preview-steps:visible .step').evaluateAll((rows) =>
    rows.map((row) => {
      const input = row.querySelector('input');
      return input ? `[${input.value}]` : row.querySelector('.step-text')!.textContent!;
    }),
  );

test('an open step field stays on its step when the README changes', async () => {
  test.setTimeout(60_000);
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await writeSteps(booted, 'Alpha', ['One', 'Same', 'Same', 'Last']);
    await openProjects(page, 'Alpha');
    const rows = () => expect.poll(() => stepRows(page));
    const note = page.locator('.step-edit-note:visible');
    const edit = async (index: number, typed: string): Promise<Locator> => {
      await page.locator('.step:visible').nth(index).locator('.step-text').click();
      const field = page.locator('.step input:visible');
      await field.fill(typed);
      return field;
    };
    await rows().toEqual(['One', 'Same', 'Same', 'Last']);

    // A line added above, with the same text twice: the field and the focus follow.
    const field = await edit(2, 'Second');
    await writeSteps(booted, 'Alpha', ['New', 'One', 'Same', 'Same', 'Last']);
    await rows().toEqual(['New', 'One', 'Same', '[Second]', 'Last']);
    await expect(field).toBeFocused();
    await page.keyboard.type('!');
    await page.keyboard.press('Enter');
    await rows().toEqual(['New', 'One', 'Same', 'Second!', 'Last']);
    expect(await stepsOnDisk(booted, 'Alpha')).toEqual(['New', 'One', 'Same', 'Second!', 'Last']);

    // Its text changed on disk: nothing is written until the user says so.
    await edit(1, 'Mine');
    await writeSteps(booted, 'Alpha', ['New', 'Theirs', 'Same', 'Last']);
    await expect(note).toContainText('now reads “Theirs”');
    await rows().toEqual(['New', '[Mine]', 'Same', 'Last']);
    await field.press('Enter');
    await page.locator('.project-title:visible').click();
    await expect(field).toHaveValue('Mine');
    expect(await stepsOnDisk(booted, 'Alpha')).toEqual(['New', 'Theirs', 'Same', 'Last']);
    await note.getByRole('button', { name: 'Replace with mine' }).click();
    await rows().toEqual(['New', 'Mine', 'Same', 'Last']);
    await expect(page.locator('.step:visible').nth(1).locator('.step-toggle')).toBeFocused();
    expect(await stepsOnDisk(booted, 'Alpha')).toEqual(['New', 'Mine', 'Same', 'Last']);

    // The last step removed, then another one on its line.
    await edit(3, 'Orphan');
    await writeSteps(booted, 'Alpha', ['New', 'Mine', 'Same']);
    await expect(note).toContainText('no longer in the README');
    await rows().toEqual(['New', 'Mine', 'Same', '[Orphan]']);
    await expect(field).toBeFocused();
    await writeSteps(booted, 'Alpha', ['New', 'Mine', 'Same', 'Other']);
    await rows().toEqual(['New', 'Mine', 'Same', '[Orphan]', 'Other']);
    await note.getByRole('button', { name: 'Add as a new step' }).click();
    await rows().toEqual(['New', 'Mine', 'Same', 'Other', 'Orphan']);
    await expect(page.locator('.add-step-button:visible')).toBeFocused();
    expect(await stepsOnDisk(booted, 'Alpha')).toEqual(['New', 'Mine', 'Same', 'Other', 'Orphan']);

    // A removed one, dropped on purpose.
    await edit(1, 'Dropped');
    await writeSteps(booted, 'Alpha', ['New', 'Same', 'Other', 'Orphan']);
    await rows().toEqual(['New', '[Dropped]', 'Same', 'Other', 'Orphan']);
    await note.getByRole('button', { name: 'Cancel' }).click();
    await rows().toEqual(['New', 'Same', 'Other', 'Orphan']);
    await expect(page.locator('.toast', { hasText: 'failed' })).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a step reopened just after a save starts from the saved text', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    await writeSteps(booted, 'Alpha', ['One', 'Two']);
    await openProjects(page, 'Alpha');
    await expect(page.locator('.step:visible')).toHaveCount(2);
    const step = page.locator('.step:visible').first();
    const field = step.locator('input');
    await step.locator('.step-text').click();
    await field.fill('One saved');
    await field.press('Enter');
    // Long before the list learns of the save.
    await step.locator('.step-text').click();
    expect(await field.inputValue()).toBe('One saved');
    await field.press('End');
    await page.keyboard.type(' twice');
    await field.press('Enter');
    await expect.poll(() => stepsOnDisk(booted, 'Alpha')).toEqual(['One saved twice', 'Two']);
    await expect(step.locator('.step-text')).toHaveText('One saved twice');
    await expect(page.locator('.toast', { hasText: 'failed' })).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a second step can be typed while the first one of a project arrives', async () => {
  const booted = await bootApp({
    prepare: async (root) => {
      await seedProjects(root);
      await writeFile(
        join(projectDir(root, 'Echo'), 'README.md'),
        '---\ndate: 2026-05-01\nkind: project\nstatus: now\n---\n\n# Echo\n\n## Steps\n',
      );
    },
  });
  try {
    const page = booted.window;
    await openProjects(page, 'Echo');
    // Answers before the file changes: the list learns of the step after the typing.
    await booted.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('addStep');
      ipcMain.handle('addStep', () => undefined);
    });
    const field = page.locator('.add-step-form input:visible');
    await field.fill('First step');
    await field.press('Enter');
    await expect(field).toHaveValue('');
    await expect(field).toBeFocused();
    await page.keyboard.type('Second');
    await writeFile(
      join(projectDir(booted.conceptionDir, 'Echo'), 'README.md'),
      '---\ndate: 2026-05-01\nkind: project\nstatus: now\n---\n\n# Echo\n\n## Steps\n\n- [ ] First step\n',
    );
    await expect(page.locator('.step-text:visible')).toHaveText('First step');
    await page.keyboard.type(' step');
    await expect(field).toHaveValue('Second step');
    await expect(field).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the shown tab stays in the strip, which an ordinary wheel scrolls', async () => {
  const booted = await bootApp({
    prepare: seedProjects,
    globalConfig: { layout: { projectsSplit: 0.7 } },
  });
  try {
    const page = booted.window;
    await page.setViewportSize({ width: 1600, height: 900 });
    await openProjects(page, 'Alpha', 'Bravo', 'Charlie', 'Delta');
    const strip = page.locator('.project-tabs');
    const cutOff = (): Promise<number> =>
      strip.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const shown = element.querySelector('.project-tab.current')!.getBoundingClientRect();
        return Math.round(Math.max(box.left - shown.left, shown.right - box.right, 0));
      });
    expect(await cutOff()).toBe(0);

    await page.setViewportSize({ width: 800, height: 900 });
    await expect
      .poll(() => strip.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeGreaterThan(20);
    await expect.poll(cutOff).toBeLessThanOrEqual(1);

    await strip.hover();
    await page.mouse.wheel(0, -2000);
    await expect.poll(() => strip.evaluate((element) => element.scrollLeft)).toBe(0);
    expect(await cutOff()).toBeGreaterThan(1);
    await card(page, 'Delta').click();
    await expect.poll(cutOff).toBeLessThanOrEqual(1);
  } finally {
    await booted.cleanup();
  }
});

test('the link of the section being read is marked', async () => {
  const booted = await bootApp({ prepare: seedProjects });
  try {
    const page = booted.window;
    const marked = page.locator('.project-section-link[aria-current]:visible');
    await openProjects(page, 'Alpha');
    await expect(marked).toHaveText(/^Goal/);
    await scroller(page).evaluate((element) => element.scrollTo({ top: 300 }));
    await expect(marked).toHaveText(/^Steps/);
    // Files and Activity both end the page: neither can reach the top.
    for (const name of ['Files', 'Activity', 'Files']) {
      await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
      await page.waitForTimeout(600);
      await expect(marked).toHaveText(new RegExp(`^${name}`));
    }
    await scroller(page).evaluate((element) => element.scrollTo({ top: 0 }));
    await expect(marked).toHaveText(/^Goal/);

    // Hidden on its way to the section clicked, the project stops where it was.
    await page.evaluate(async () => {
      const content = document.querySelector('.preview-content')!;
      document.querySelector<HTMLElement>('[title="Jump to Files"]')!.click();
      while (content.scrollTop < 100) await new Promise(requestAnimationFrame);
      document.querySelector<HTMLElement>('button.right-side-home')!.click();
    });
    await tabs(page).first().click();
    await expect(marked).toHaveText(/^Steps/);
  } finally {
    await booted.cleanup();
  }
});
