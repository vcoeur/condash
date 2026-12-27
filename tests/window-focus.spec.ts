import { expect, test, type Locator, type Page } from '@playwright/test';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

/** Every window takes the focus, keeps it and gives it back, with real keys only. */

const PDF = resolve(
  __dirname,
  'fixtures/conception-demo/projects/2026-04/2026-04-08-search-crash-large-logs/deliverables/incident-report.pdf',
);
const PARAGRAPHS = Array.from({ length: 80 }, (_, line) => `Line ${line} of the text.`);
const HTML_PARAGRAPHS = PARAGRAPHS.map((text) => `<p>${text}</p>`).join('\n');
const DRAWING =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 90" width="90" height="90"><rect width="90" height="90"/></svg>';
/** A radio group last: from its checked entry, Tab leaves the whole group. */
const HTML_NOTE = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="condash-note" content="note"><title>Asking</title><h1>Asking</h1>
${HTML_PARAGRAPHS}
<fieldset class="question" name="which"><legend>Which?</legend>
<label><input type="radio" name="which" value="one" checked> One</label>
<label><input type="radio" name="which" value="two"> Two</label></fieldset></html>`;

async function seed(root: string): Promise<void> {
  const project = join(root, 'projects', '2026-04', '2026-04-27-reader');
  await mkdir(join(project, 'notes'), { recursive: true });
  const files: Record<string, string> = {
    'README.md': `# Reader\n\n**Status**: now\n**Kind**: project\n\n## Goal\n\nRead.\n\n## Steps\n\n${PARAGRAPHS.map((text) => `- [ ] ${text}\n`).join('')}`,
    'notes/01-long.md': `# Long\n\n[The page](plan.mdx)\n\n${PARAGRAPHS.join('\n\n')}\n`,
    'notes/ask.note.html': HTML_NOTE,
    'notes/plan.mdx': `---\ntitle: Plan\n---\n\n<Svg id="flow" caption="A box" alt="A box">\n\n\`\`\`svg\n${DRAWING}\n\`\`\`\n\n</Svg>\n\n${PARAGRAPHS.join('\n\n')}\n`,
    'notes/page.html': `<!doctype html><meta charset="utf-8"><title>Page</title><button>First</button>${HTML_PARAGRAPHS}<button>Last</button>`,
    'notes/picture.svg': DRAWING,
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(project, name), text);
  await copyFile(PDF, join(project, 'notes', 'paper.pdf'));
}

async function boot(): Promise<BootedApp> {
  const booted = await bootApp({ prepare: seed, globalConfig: { layout: { terminal: false } } });
  const { window } = booted;
  await window.locator('article.row', { hasText: 'Reader' }).focus();
  await window.keyboard.press('Enter');
  await expect(window.locator('.project-title')).toHaveText('Reader');
  return booted;
}

/** What has the focus, by its place in the page. Shadow roots are looked into. */
function focusedPlace(page: Page, dialog: string): Promise<{ inside: boolean; name: string }> {
  return page.evaluate((selector) => {
    let element = document.activeElement!;
    const inside = !!element.closest(selector);
    while (element.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    // Counted inside the window: the page behind it may still change.
    const root = element.closest(selector) ?? (element.getRootNode() as ParentNode);
    const siblings = [...root.querySelectorAll('*')];
    return {
      inside,
      name: `${element.localName} ${element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 20)} #${siblings.indexOf(element)}`,
    };
  }, dialog);
}

/** Press `key` until the focus is back where it was. */
async function goRound(page: Page, dialog: string, key: string): Promise<string[]> {
  const start = await focusedPlace(page, dialog);
  expect(start.inside, `${key} starts on ${start.name}`).toBe(true);
  const places: string[] = [];
  for (let presses = 1; presses <= 200; presses++) {
    await page.keyboard.press(key);
    const place = await focusedPlace(page, dialog);
    expect(place.inside, `${key} ${presses} went from ${places.at(-1)} to ${place.name}`).toBe(
      true,
    );
    if (place.name === start.name) return places;
    places.push(place.name);
  }
  throw new Error(`${key} never came back to ${start.name}`);
}

const fileButton = (page: Page, name: string): Locator =>
  page.locator('.project-preview .file-tree-main', { hasText: name });

interface WindowCase {
  dialog: string;
  /** Its name for a screen reader. */
  name: string | RegExp;
  /** What takes the focus first. */
  first: string;
  /** What Page Down scrolls. */
  scrolls?: string;
  /** Opens it from the keyboard, and returns what must have the focus after. */
  open: (booted: BootedApp) => Promise<Locator>;
}

const fromFile =
  (name: string) =>
  async ({ window }: BootedApp): Promise<Locator> => {
    const opener = fileButton(window, name);
    await opener.press('Enter');
    return opener;
  };
/** By a menu or a shortcut, from a button that has the focus. */
const fromAnywhere =
  (open: (booted: BootedApp) => Promise<void>) =>
  async (booted: BootedApp): Promise<Locator> => {
    const opener = booted.window.getByRole('button', { name: 'Knowledge', exact: true });
    await opener.focus();
    await open(booted);
    return opener;
  };

const WINDOWS: Record<string, WindowCase> = {
  'Markdown note': {
    dialog: '.note-modal',
    name: /01-long\.md$/,
    first: '.modal-body',
    scrolls: '.modal-body',
    open: fromFile('01-long.md'),
  },
  'HTML note': {
    dialog: '.html-note-modal',
    name: 'note: Asking',
    first: '.html-note-frame',
    scrolls: '.html-note-frame',
    open: fromFile('ask.note.html'),
  },
  'MDX note': {
    dialog: '.mdx-modal',
    name: 'note: Plan',
    first: '.mdx-body',
    scrolls: '.mdx-body',
    open: fromFile('plan.mdx'),
  },
  image: {
    dialog: '.image-modal',
    name: 'Image: picture.svg',
    first: '.image-body',
    open: fromFile('picture.svg'),
  },
  Help: {
    dialog: '.help-modal',
    name: 'Configuration',
    first: '.modal-body',
    scrolls: '.modal-body',
    open: fromAnywhere(({ app }) => sendMenu(app, 'help-configuration')),
  },
  Shortcuts: {
    dialog: '.shortcuts-overlay',
    name: 'Keyboard shortcuts',
    first: '.shortcuts-grid',
    scrolls: '.shortcuts-grid',
    open: fromAnywhere(({ window }) => window.keyboard.press('?')),
  },
  About: {
    dialog: '.about-modal',
    name: 'About Condash',
    first: '[aria-label="Close"]',
    open: fromAnywhere(({ app }) => sendMenu(app, 'about')),
  },
  Search: {
    dialog: '.search-modal',
    name: 'Search',
    first: '.search-modal-input',
    open: fromAnywhere(({ window }) => window.keyboard.press('Control+k')),
  },
  'New project': {
    dialog: '.new-project-modal',
    name: 'New project',
    first: '.new-project-input',
    open: async ({ window }) => {
      const opener = window.locator('.new-project-button');
      await opener.press('Enter');
      await expect(window.locator('.action-dropdown-menu-default')).toBeFocused();
      await window.keyboard.press('Enter');
      return opener;
    },
  },
  'name of a note': {
    dialog: '.prompt-modal',
    name: /note/i,
    first: '.prompt-input',
    open: async ({ window }) => {
      const opener = window.locator('.project-preview .file-tree-add', { hasText: 'note' });
      await opener.press('Enter');
      return opener;
    },
  },
  Settings: {
    dialog: '.settings-modal',
    name: 'Settings',
    first: '.settings-search',
    open: async ({ window }) => {
      const opener = window.locator('.status-bar').getByRole('button', { name: 'Settings' });
      await opener.press('Enter');
      return opener;
    },
  },
};

for (const [title, { dialog, name, first, scrolls, open }] of Object.entries(WINDOWS)) {
  test(`${title}: takes the focus, keeps it, scrolls and gives it back`, async () => {
    test.setTimeout(60_000);
    const booted = await boot();
    const { window } = booted;
    try {
      if (title === 'Shortcuts') await window.setViewportSize({ width: 900, height: 420 });
      const opener = await open(booted);
      const panel = window.locator(dialog);
      await expect(panel).toBeVisible();
      await expect(panel.locator(first).first()).toBeFocused();
      await expect(window.getByRole('dialog', { name, exact: true })).toHaveCount(1);

      if (scrolls) {
        const place = (): Promise<number> =>
          panel.locator(scrolls).evaluate((element) => element.scrollTop);
        await expect
          .poll(() =>
            panel
              .locator(scrolls)
              .evaluate((element) => element.scrollHeight > element.clientHeight),
          )
          .toBe(true);
        // Chromium drops a scroll key pressed as the text is drawn or still moves.
        const pressUntil = (key: string, isThere: (top: number) => boolean): Promise<void> =>
          expect(async () => {
            await window.keyboard.press(key);
            await expect.poll(async () => isThere(await place()), { timeout: 1000 }).toBe(true);
          }).toPass({ timeout: 10_000 });
        await pressUntil('PageDown', (top) => top > 100);
        await pressUntil('Home', (top) => top === 0);
      }

      const forward = await goRound(window, dialog, 'Tab');
      expect(forward.length).toBeGreaterThan(0);
      const back = await goRound(window, dialog, 'Shift+Tab');
      expect(back.toReversed()).toEqual(forward);

      await window.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(opener).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

/** A real key for whichever page has the focus, the one inside a webview included.
 *  `getFocusedWebContents` cannot tell by itself: it still names a page the focus has left. */
async function pressAnywhere(
  { app, window }: BootedApp,
  keyCode: string,
  modifiers: 'shift'[] = [],
): Promise<void> {
  const isInPage = await window.evaluate(() => document.activeElement?.localName === 'webview');
  await app.evaluate(
    ({ BrowserWindow, webContents }, { isInPage, ...key }) => {
      const target = isInPage
        ? webContents.getFocusedWebContents()
        : BrowserWindow.getAllWindows()[0].webContents;
      target?.sendInputEvent({ type: 'keyDown', ...key });
      target?.sendInputEvent({ type: 'keyUp', ...key });
    },
    { isInPage, keyCode, modifiers },
  );
}

for (const { file, dialog, webview, takesKeys } of [
  { file: 'page.html', dialog: '.html-modal', webview: '.html-webview', takesKeys: true },
  // The PDF viewer hears real keys only: these tests can enter it, not leave it.
  { file: 'paper.pdf', dialog: '.pdf-modal', webview: '.pdf-webview', takesKeys: false },
]) {
  test(`${file}: Tab goes through the page and stays in the window`, async () => {
    test.setTimeout(60_000);
    const booted = await boot();
    const { window } = booted;
    try {
      const opener = await fromFile(file)(booted);
      const page = window.locator(`${dialog} ${webview}`);
      await expect(page).toBeFocused();
      await expect
        .poll(() =>
          booted.app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getType()),
        )
        .toBe('webview');
      for (const modifiers of [[], ['shift']] as 'shift'[][]) {
        let hasLeft = !takesKeys;
        if (!takesKeys) await window.locator(`${dialog} button`).first().focus();
        const places: string[] = [];
        await expect(async () => {
          await pressAnywhere(booted, 'Tab', modifiers);
          await window.waitForTimeout(50);
          const place = await focusedPlace(window, dialog);
          expect(place.inside, `Tab ${modifiers} went to ${place.name}`).toBe(true);
          const isPage = await page.evaluate((element) => element === document.activeElement);
          hasLeft ||= !isPage;
          places.push(place.name);
          expect(hasLeft && isPage, places.slice(-12).join(' > ')).toBe(true);
        }).toPass({ intervals: [0], timeout: 30_000 });
      }
      await pressAnywhere(booted, 'Escape');
      await expect(window.locator(dialog)).toHaveCount(0);
      await expect(opener).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('windows over windows give the focus back one by one', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    const opener = await fromFile('plan.mdx')(booted);
    await expect(window.locator('.mdx-body')).toBeFocused();
    const drawing = window.locator('.mdx-modal').getByRole('button', { name: /open full size/ });
    await drawing.first().press('Enter');
    const picture = window.locator('.svg-lightbox');
    await expect(picture.locator('.image-body')).toBeFocused();
    await goRound(window, '.svg-lightbox', 'Tab');
    await window.keyboard.press('Escape');
    await expect(picture).toHaveCount(0);
    await expect(drawing.first()).toBeFocused();
    await sendMenu(booted.app, 'help-configuration');
    await expect(window.locator('.help-modal .modal-body')).toBeFocused();
    await goRound(window, '.help-modal', 'Tab');
    await window.keyboard.press('Escape');
    await expect(window.locator('.help-modal')).toHaveCount(0);
    await expect(drawing.first()).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(opener).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('the question about unsaved answers takes the focus and gives it back', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    const opener = await fromFile('ask.note.html')(booted);
    await expect(window.locator('.html-note-frame')).toBeFocused();
    await expect(async () => {
      await window.keyboard.press('Tab');
      const place = await focusedPlace(window, '.html-note-modal');
      expect(place.name).toMatch(/^input/);
    }).toPass({ intervals: [0] });
    await window.keyboard.press('ArrowDown');
    const answer = window.locator('.html-note-modal input[value="two"]');
    await expect(answer).toBeChecked();
    await window.keyboard.press('Escape');
    const question = window.getByRole('alertdialog', { name: 'Unsaved answers' });
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(answer).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await window.keyboard.press('Shift+Tab');
    await expect(question.getByRole('button', { name: 'Discard' })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(window.locator('.html-note-modal')).toHaveCount(0);
    await expect(opener).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('Ctrl+E types in the note, and leaving the editor gives the text the focus', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    await fromFile('01-long.md')(booted);
    const text = window.locator('.note-modal .modal-body');
    await expect(text).toBeFocused();
    await window.keyboard.press('Control+e');
    const editor = window.locator('.note-modal .cm-content');
    await expect(editor).toBeFocused();
    await window.keyboard.type('Typed at once. ');
    await expect(editor).toContainText('Typed at once.');
    await window.keyboard.press('Control+e');
    const question = window.getByRole('alertdialog', { name: 'Unsaved changes' });
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await window.keyboard.press('Control+e');
    await question.getByRole('button', { name: 'Discard' }).press('Enter');
    await expect(editor).toHaveCount(0);
    await expect(text).toBeFocused();
    await window.keyboard.press('PageDown');
    await expect.poll(() => text.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  } finally {
    await booted.cleanup();
  }
});

test('the page keys scroll an open project from its tab and its section links', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    const content = window.locator('.preview-content');
    const place = (): Promise<number> => content.evaluate((element) => element.scrollTop);
    for (const from of ['.project-tab.current .project-tab-open', '.project-section-link']) {
      await window.locator(from).first().focus();
      await window.keyboard.press('PageDown');
      await expect.poll(place).toBeGreaterThan(100);
      await window.keyboard.press('PageUp');
      await expect.poll(place).toBe(0);
      await window.keyboard.press('End');
      await expect.poll(place).toBeGreaterThan(100);
      await window.keyboard.press('Home');
      await expect.poll(place).toBe(0);
    }
  } finally {
    await booted.cleanup();
  }
});

test('choices and checkboxes show the focus', async () => {
  const booted = await boot();
  const { window } = booted;
  const outline = (selector: string): Promise<string> =>
    window.evaluate((shown) => {
      const element = document.activeElement?.closest(shown);
      return element ? getComputedStyle(element).outlineStyle : 'not focused';
    }, selector);
  /** Tab on to the next element that matches. */
  const tabTo = async (selector: string): Promise<void> => {
    await expect(async () => {
      await window.keyboard.press('Tab');
      expect(await window.evaluate((s) => document.activeElement?.matches(s), selector)).toBe(true);
    }).toPass({ intervals: [0], timeout: 20_000 });
  };
  try {
    await WINDOWS['New project'].open(booted);
    await expect(window.locator('.new-project-input').first()).toBeFocused();
    await tabTo('.new-project-radio input');
    expect(await outline('.new-project-radio')).toBe('solid');
    await window.keyboard.press('Escape');
    await WINDOWS.Settings.open(booted);
    await expect(window.locator('.settings-search')).toBeFocused();
    await tabTo('.settings-modal input[type="checkbox"]');
    expect(await outline('input')).toBe('solid');
  } finally {
    await booted.cleanup();
  }
});
