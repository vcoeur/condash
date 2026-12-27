import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';

/** Every window takes the focus, keeps it and gives it back, with real keys only. */

/** Eight pages with their number, which the viewer can load and scroll. */
function pdfOfEightPages(): string {
  const pages = Array.from({ length: 8 }, (_, page) => {
    const text = `BT /F1 40 Tf 100 600 Td (Page ${page + 1}) Tj ET`;
    return [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + page * 2} 0 R>>`,
      `<</Length ${text.length}>>stream\n${text}\nendstream`,
    ];
  });
  const kids = pages.map((_, page) => `${4 + page * 2} 0 R`).join(' ');
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count ${pages.length}/Kids[${kids}]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ...pages.flat(),
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj${object}endobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const size = objects.length + 1;
  return `${text}xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}trailer<</Size ${size}/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF`;
}
const PARAGRAPHS = Array.from({ length: 80 }, (_, line) => `Line ${line} of the text.`);
const HTML_PARAGRAPHS = PARAGRAPHS.map((text) => `<p>${text}</p>`).join('\n');
const DRAWING =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 90" width="90" height="90"><rect width="90" height="90"/></svg>';
/** A radio group last: from its checked entry, Tab leaves the whole group. */
const HTML_NOTE = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="condash-note" content="note"><title>Asking</title><h1>Asking</h1>
<p><a href="01-long.md">The text</a> <a href="plan.mdx">The page</a></p>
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
    'notes/plan.mdx': `---\ntitle: Plan\n---\n\n[The text](01-long.md)\n\n<Svg id="flow" caption="A box" alt="A box">\n\n\`\`\`svg\n${DRAWING}\n\`\`\`\n\n</Svg>\n\n${PARAGRAPHS.join('\n\n')}\n`,
    'notes/form.mdx':
      '---\ntitle: Form\n---\n\n<QuestionForm id="form" questions={[{ id: "q", title: "Say", mode: "freeform" }]} />\n',
    'notes/page.html': `<!doctype html><meta charset="utf-8"><title>Page</title><button>First</button>${HTML_PARAGRAPHS}<button>Last</button>`,
    'notes/field.html':
      '<!doctype html><meta charset="utf-8"><title>Field</title><input value="two words" autofocus>',
    'notes/picture.svg': DRAWING,
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(project, name), text);
  await writeFile(join(project, 'notes', 'paper.pdf'), pdfOfEightPages());
  const started = new Date();
  const logs = join(
    root,
    '.condash',
    'logs',
    String(started.getFullYear()),
    String(started.getMonth() + 1).padStart(2, '0'),
    String(started.getDate()).padStart(2, '0'),
  );
  await mkdir(logs, { recursive: true });
  const meta = { sid: 't-long', side: 'my', cmd: 'long', kind: 'transcript', started };
  await writeFile(
    join(logs, '091203-t-long.txt'),
    `# condash: ${JSON.stringify(meta)}\n${PARAGRAPHS.join('\n')}\n`,
  );
}

/** Its shell is a `cat`, which shows each key it receives: `^E`, `^[`. */
async function boot(layout = { terminal: false }, withVoice = false): Promise<BootedApp> {
  const booted = await bootApp({
    prepare: seed,
    // A false microphone, and no key to send what it records.
    ...(withVoice && {
      env: {
        CONDASH_AGENTS_ENV: '/nonexistent/keys.env',
        PULSE_SERVER: 'unix:/nonexistent/pulse',
        PIPEWIRE_REMOTE: 'nonexistent-pipewire',
      },
      electronArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    }),
    globalConfig: {
      layout,
      voice: { enabled: withVoice },
      terminal: { shell: '/bin/cat', memory: { enabled: false }, logging: { retentionDays: 0 } },
    },
  });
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
  'session log': {
    dialog: '.logs-modal',
    name: 'Session log',
    first: '.logs-transcript',
    scrolls: '.logs-transcript',
    open: async ({ window }) => {
      await window.locator('.rail').getByRole('button', { name: 'Logs', exact: true }).click();
      const opener = window.locator('.logs-session-card').first();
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

type KeyEvent = Pick<Electron.KeyboardInputEvent, 'type' | 'keyCode' | 'modifiers'>;

/** Keys that main sees first when a page hears them, as it does real ones. */
async function sendThroughMain({ app, window }: BootedApp, ...keys: KeyEvent[]): Promise<void> {
  const isInPage = await window.evaluate(() => document.activeElement?.localName === 'webview');
  await app.evaluate(
    ({ BrowserWindow, webContents }, { isInPage, keys }) => {
      const page = webContents.getAllWebContents().find((one) => one.getType() === 'webview');
      const target =
        isInPage && page?.focusedFrame ? page : BrowserWindow.getAllWindows()[0].webContents;
      for (const key of keys) target.sendInputEvent(key);
    },
    { isInPage, keys },
  );
}

const pressThroughMain = (
  booted: BootedApp,
  keyCode: string,
  modifiers: 'control'[] = [],
): Promise<void> =>
  sendThroughMain(
    booted,
    { type: 'keyDown', keyCode, modifiers },
    { type: 'keyUp', keyCode, modifiers },
  );

/** A key that goes where a real one would, into a webview only if its page can hear it.
 *  Those of the driver do, but skip the step in main that takes Escape from a page. */
const pressAnywhere = (booted: BootedApp, key: string): Promise<void> =>
  key === 'Escape' ? pressThroughMain(booted, key) : booted.window.keyboard.press(key);

/** Run a script in the page of the open webview, for the test only. */
const inPage = <Result>({ app }: BootedApp, script: string): Promise<Result> =>
  app.evaluate(
    ({ webContents }, script) =>
      webContents
        .getAllWebContents()
        .find((one) => one.getType() === 'webview')!
        // That of the contents would wait for all the files of the page.
        .mainFrame.executeJavaScript(script),
    script,
  );

/** Wait until the open page has come and can hear the keys. */
async function pageHearsKeys({ app, window }: BootedApp): Promise<void> {
  await expect(window.locator('webview')).toBeFocused();
  await expect
    .poll(() =>
      app.evaluate(({ webContents }) => {
        const page = webContents.getAllWebContents().find((one) => one.getType() === 'webview');
        return !!page?.focusedFrame && !!page.getURL() && !page.isLoading();
      }),
    )
    .toBe(true);
}

async function openPage(booted: BootedApp, name: string): Promise<void> {
  await fromFile(name)(booted);
  await pageHearsKeys(booted);
}

/** Until its repaint is over, a terminal just shown takes the focus from nothing. The
 *  body needs `data-test-xterm-registry`. */
const terminalIsDrawn = (page: Page): Promise<void> =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const repaints = window.__condashRepaints;
        return !!repaints && repaints.started === repaints.settled;
      }),
    )
    .toBe(true);

/** Open the HTML page, check that it hears the keys, then close it. */
async function readPage(booted: BootedApp, reload = false): Promise<void> {
  const opener = await fromFile('page.html')(booted);
  await booted.window.locator('.html-webview').waitFor();
  for (const time of reload ? ['opened', 'loaded again'] : ['opened']) {
    if (time === 'loaded again') {
      await inPage(booted, 'window.isOld = true');
      await booted.app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .find((one) => one.getType() === 'webview')!
          .reload(),
      );
    }
    await expect
      .poll(() => inPage(booted, '!window.isOld && !!document.querySelector("button")'))
      .toBe(true);
    // Chromium drops a scroll key pressed before the page is drawn.
    await expect(async () => {
      await pressAnywhere(booted, 'PageDown');
      await expect
        .poll(() => inPage<number>(booted, 'scrollY'), { timeout: 500 })
        .toBeGreaterThan(100);
    }, `Page Down in the page ${time}`).toPass({ timeout: 5000 });
    await pressAnywhere(booted, 'Tab');
    await expect
      .poll(() => inPage(booted, 'document.activeElement.localName'), `Tab, page ${time}`)
      .toBe('button');
  }
  await pressAnywhere(booted, 'Escape');
  await expect(booted.window.locator('.html-modal')).toHaveCount(0);
  await expect(opener).toBeFocused();
}

/** Without the second focus, one opening in four hears the keys by chance. */
const OPENINGS = 6;

test('page.html: the page hears the keys each time it opens or loads again', async () => {
  test.setTimeout(90_000);
  const booted = await boot();
  try {
    for (let opening = 1; opening <= OPENINGS; opening++) await readPage(booted, opening > 3);
  } finally {
    await booted.cleanup();
  }
});

/** Hold every request for a file of this name, until the returned function is called. */
async function holdFile({ app }: BootedApp, name: string): Promise<() => Promise<void>> {
  await app.evaluate(({ session }, name) => {
    const held: (() => void)[] = ((globalThis as any).heldFiles = []);
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['condash-file://*/*'] },
      ({ url }, answer) => (url.endsWith(name) ? held.push(() => answer({})) : answer({})),
    );
  }, name);
  return () =>
    app.evaluate(() => {
      for (const release of (globalThis as any).heldFiles.splice(0)) release();
    });
}

test('page.html: the page hears the keys before all its files have come', async () => {
  test.setTimeout(90_000);
  const booted = await boot();
  try {
    const notes = join(booted.conceptionDir, 'projects/2026-04/2026-04-27-reader/notes');
    const page = await readFile(join(notes, 'page.html'), 'utf8');
    await writeFile(join(notes, 'page.html'), `${page}<script src="late.js"></script>`);
    await holdFile(booted, 'late.js');
    for (let opening = 1; opening <= OPENINGS; opening++) await readPage(booted);
  } finally {
    await booted.cleanup();
  }
});

test('page.html: a page that comes late leaves the focus where the user put it', async () => {
  test.setTimeout(60_000);
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    await window.evaluate(() => window.condash.termSpawn({ side: 'my' }));
    const terminal = window.locator('.terminal-pane .xterm-helper-textarea');
    await expect(terminal).toHaveCount(1);
    const preview = window.locator('.html-modal');
    for (const [elsewhere, go] of [
      [preview.locator('button').first(), () => pressAnywhere(booted, 'Tab')],
      [terminal, () => pressThroughMain(booted, '`', ['control'])],
    ] as const) {
      const release = await holdFile(booted, 'page.html');
      await fromFile('page.html')(booted);
      await expect
        .poll(() => preview.locator('webview').evaluate((page) => page === document.activeElement))
        .toBe(true);
      await go();
      await expect(elsewhere).toBeFocused();
      await release();
      await expect.poll(() => inPage(booted, 'document.querySelectorAll("button").length')).toBe(2);
      await window.waitForTimeout(300);
      await expect(elsewhere).toBeFocused();
      await preview.getByRole('button', { name: 'Close' }).click();
      await expect(preview).toHaveCount(0);
    }
  } finally {
    await booted.cleanup();
  }
});

for (const [file, webview] of [
  ['page.html', '.html-webview'],
  ['paper.pdf', '.pdf-webview'],
]) {
  test(`${file}: the shortcuts of the app work from the page`, async () => {
    test.setTimeout(60_000);
    const booted = await boot();
    const { window } = booted;
    try {
      await openPage(booted, file);
      const terminal = window.locator('.terminal-pane:not(.closed)');
      const search = window.locator('.search-modal');

      // Made by a script, or typed as text: neither is for the app.
      await inPage(
        booted,
        `for (const key of ['k', '\`'])
           for (const type of ['keydown', 'keyup'])
             document.body.dispatchEvent(
               new KeyboardEvent(type, { key, ctrlKey: true, bubbles: true, composed: true }));`,
      );
      await pressThroughMain(booted, '?');
      await window.waitForTimeout(300);
      await expect(terminal).toHaveCount(0);
      await expect(search).toHaveCount(0);
      await expect(window.locator('.shortcuts-grid')).toHaveCount(0);

      await pressThroughMain(booted, '`', ['control']);
      await expect(terminal).toHaveCount(1);
      await window.locator(webview).focus();
      await pressThroughMain(booted, '`', ['control']);
      await expect(terminal).toHaveCount(0);
      await window.locator(webview).focus();
      await pressThroughMain(booted, 'k', ['control']);
      await expect(search.locator('input').first()).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('page.html: push-to-talk stops when Space is released after Ctrl and Shift', async () => {
  test.setTimeout(60_000);
  const booted = await boot({ terminal: true }, true);
  const { window } = booted;
  try {
    await window.evaluate(() => window.condash.termSpawn({ side: 'my' }));
    const dictate = window.locator('[data-label="dictate"]');
    await expect(dictate).toBeVisible();
    await openPage(booted, 'page.html');
    await sendThroughMain(booted, {
      type: 'keyDown',
      keyCode: 'Space',
      modifiers: ['control', 'shift'],
    });
    await expect(dictate).toHaveClass(/recording/);
    await sendThroughMain(
      booted,
      { type: 'keyUp', keyCode: 'Control', modifiers: ['shift'] },
      { type: 'keyDown', keyCode: 'Space', modifiers: ['shift', 'isautorepeat'] },
      { type: 'keyUp', keyCode: 'Shift' },
      { type: 'keyDown', keyCode: 'Space', modifiers: ['isautorepeat'] },
      { type: 'keyUp', keyCode: 'Space' },
    );
    await expect(dictate).not.toHaveClass(/recording/);
  } finally {
    await booted.cleanup();
  }
});

test('field.html: Ctrl+Left moves in the field only, not to another terminal tab', async () => {
  test.setTimeout(60_000);
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
    const tabs = window.locator('.terminal-tab');
    for (const count of [1, 2]) {
      await window.evaluate(() => window.condash.termSpawn({ side: 'my' }));
      await expect(tabs).toHaveCount(count);
      await expect(tabs.nth(count - 1)).toHaveClass(/active/);
    }
    await openPage(booted, 'field.html');
    // The page hides the terminal as it opens.
    await pressThroughMain(booted, '`', ['control']);
    await expect.poll(() => isShellFocused(window)).toBe(true);
    await terminalIsDrawn(window);
    // `focus()` of the driver blurs the terminal first, which then takes the focus back.
    await window.locator('.html-webview').evaluate((page: HTMLElement) => page.focus());
    await pageHearsKeys(booted);
    await inPage(booted, 'document.querySelector("input").setSelectionRange(9, 9)');
    await pressThroughMain(booted, 'Left', ['control']);
    await window.waitForTimeout(300);
    await expect(tabs.nth(1)).toHaveClass(/active/);
    expect(await inPage(booted, 'document.querySelector("input").selectionStart')).toBe(4);
    await expect(window.locator('.html-webview')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('paper.pdf: Page Down scrolls once Tab has reached the pages', async () => {
  test.setTimeout(60_000);
  const booted = await boot();
  /** Whether the pages have the focus, and how far they are scrolled. */
  const viewer = (): Promise<{ onPages: boolean; top: number }> =>
    booted.app.evaluate(async ({ webContents }) => {
      const page = webContents.getAllWebContents().find((one) => one.getType() === 'webview');
      const isViewer = (frame: Electron.WebFrameMain): boolean =>
        frame.url.startsWith('chrome-extension:');
      const frame = page?.mainFrame.framesInSubtree.find(isViewer);
      // It throws until the viewer is ready.
      const top = await frame
        ?.executeJavaScript('document.querySelector("pdf-viewer").viewport.position.y')
        .catch(() => undefined);
      const parent = page?.focusedFrame?.parent;
      return { onPages: !!parent && isViewer(parent), top: top ?? -1 };
    });
  try {
    await fromFile('paper.pdf')(booted);
    await expect.poll(async () => (await viewer()).top).toBe(0);
    await expect(async () => {
      await pressAnywhere(booted, 'Tab');
      await booted.window.waitForTimeout(50);
      expect((await viewer()).onPages).toBe(true);
    }).toPass({ intervals: [0], timeout: 20_000 });
    await expect(booted.window.locator('.pdf-webview')).toBeFocused();
    await pressAnywhere(booted, 'PageDown');
    await expect.poll(async () => (await viewer()).top).toBeGreaterThan(100);
  } finally {
    await booted.cleanup();
  }
});

for (const { file, dialog, webview } of [
  { file: 'page.html', dialog: '.html-modal', webview: '.html-webview' },
  { file: 'paper.pdf', dialog: '.pdf-modal', webview: '.pdf-webview' },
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
          booted.app.evaluate(({ webContents }) => {
            const guest = webContents
              .getAllWebContents()
              .find((one) => one.getType() === 'webview');
            return !!guest?.focusedFrame && !guest.isLoading();
          }),
        )
        .toBe(true);
      for (const key of ['Tab', 'Shift+Tab']) {
        let hasLeft = false;
        const places: string[] = [];
        await expect(async () => {
          await pressAnywhere(booted, key);
          await window.waitForTimeout(50);
          const place = await focusedPlace(window, dialog);
          expect(place.inside, `${key} went to ${place.name}`).toBe(true);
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
    await expect(window.locator('.help-modal .modal-body h1')).toBeVisible();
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
    // A height of which the page step is no whole number of pixels.
    await window.setViewportSize({ width: 1200, height: 700 });
    const shown = await content.evaluate((element) => element.clientHeight);
    await window.setViewportSize({ width: 1200, height: 700 + ((12 - (shown % 8)) % 8) });
    await expect.poll(() => content.evaluate((element) => element.clientHeight % 8)).toBe(4);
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

test('a read-only note is neither edited nor saved', async () => {
  const booted = await boot();
  const { window, conceptionDir } = booted;
  try {
    const file = join(conceptionDir, 'projects/2026-04/2026-04-27-reader/notes/01-long.md');
    const written = await readFile(file, 'utf8');
    await fromFile('plan.mdx')(booted);
    await window.locator('.mdx-modal').getByRole('link', { name: 'The text' }).press('Enter');
    const note = window.locator('.note-modal');
    await expect(note.locator('.modal-readonly-tag')).toBeVisible();
    await expect(note.locator('.modal-body')).toBeFocused();
    await window.keyboard.press('Control+e');
    await expect(note.locator('.cm-host')).toHaveCount(0);
    await window.keyboard.type('Typed. ');
    await window.keyboard.press('Control+s');
    // Its other shortcuts still work.
    await window.keyboard.press('Control+f');
    await expect(note.locator('.find-input')).toBeFocused();
    expect(await readFile(file, 'utf8')).toBe(written);
  } finally {
    await booted.cleanup();
  }
});

test('an Enter held as a window closes does not press what opened it', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    const opener = await fromFile('01-long.md')(booted);
    const note = window.locator('.note-modal');
    await expect(note.locator('.modal-body')).toBeFocused();
    await note.getByRole('button', { name: 'Close', exact: true }).focus();
    await window.keyboard.down('Enter');
    await expect(opener).toBeFocused();
    for (let repeats = 0; repeats < 5; repeats++) await window.keyboard.down('Enter');
    await expect(note).toHaveCount(0);
    await window.keyboard.up('Enter');
    await window.keyboard.press('Enter');
    await expect(note.locator('.modal-body')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('one Escape closes Settings, the next one the note under it', async () => {
  const booted = await boot();
  const { app, window } = booted;
  try {
    const opener = await fromFile('01-long.md')(booted);
    const note = window.locator('.note-modal');
    const settings = window.locator('.settings-modal');
    await expect(note.locator('.modal-body')).toBeFocused();
    await sendMenu(app, 'open-settings');
    await expect(settings.locator('.settings-search')).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(note.locator('.modal-body')).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(note).toHaveCount(0);
    await expect(opener).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('one Escape closes one layer inside Settings', async () => {
  const booted = await boot();
  const { app, window } = booted;
  try {
    await fromFile('01-long.md')(booted);
    const note = window.locator('.note-modal');
    const settings = window.locator('.settings-modal');
    await expect(note.locator('.modal-body')).toBeFocused();
    await sendMenu(app, 'open-settings');
    await expect(settings.locator('.settings-search')).toBeFocused();

    const shortcut = settings.locator('.settings-shortcut').first();
    await shortcut.press('Enter');
    await expect(shortcut).toHaveClass(/capturing/);
    await window.keyboard.press('Escape');
    await expect(shortcut).not.toHaveClass(/capturing/);
    await expect(settings).toBeVisible();

    const field = settings.locator('.settings-scroll input[type="text"]').first();
    await field.focus();
    await window.keyboard.type('x');
    await window.keyboard.press('Escape');
    const question = settings.getByRole('dialog', { name: 'Unsaved edits' });
    await expect(question).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(settings).toBeVisible();
    await window.keyboard.press('Escape');
    await question.getByRole('button', { name: 'Discard and close' }).press('Enter');
    await expect(settings).toHaveCount(0);
    await expect(note.locator('.modal-body')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('one Escape closes the note on top, not the page under it that opened later', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    await fromFile('01-long.md')(booted);
    const note = window.locator('.note-modal');
    const plan = window.locator('.mdx-modal');
    await note.getByRole('link', { name: 'The page' }).press('Enter');
    await expect(plan.locator('.mdx-body')).toBeFocused();
    await plan.getByRole('link', { name: 'The text' }).press('Enter');
    await expect(note.locator('.modal-body')).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(note).toHaveCount(0);
    await expect(plan).toBeVisible();
  } finally {
    await booted.cleanup();
  }
});

/** Windows with keys of their own, each in a state that those keys would change. */
const BESIDE_THE_TERMINAL: Record<string, (booted: BootedApp) => Promise<Locator>> = {
  'a note being edited': async (booted) => {
    await fromFile('01-long.md')(booted);
    const note = booted.window.locator('.note-modal');
    await expect(note.locator('.modal-body')).toBeFocused();
    await booted.window.keyboard.press('Control+e');
    await expect(note.locator('.cm-content')).toBeFocused();
    await booted.window.keyboard.type('Unsaved. ');
    await expect(note.locator('.modal-dirty')).toBeVisible();
    return note;
  },
  'a note being searched': async (booted) => {
    await fromFile('01-long.md')(booted);
    const note = booted.window.locator('.note-modal');
    await expect(note.locator('.modal-body')).toBeFocused();
    await booted.window.keyboard.press('Control+f');
    await expect(note.locator('.find-input')).toBeFocused();
    await booted.window.keyboard.type('Line');
    await expect(note.locator('.find-count')).toHaveText('1 / 80');
    return note;
  },
  'an answered HTML note': async (booted) => {
    await fromFile('ask.note.html')(booted);
    const note = booted.window.locator('.html-note-modal');
    await note.locator('input[value="two"]').check();
    await expect(note.locator('.modal-dirty')).toBeVisible();
    return note;
  },
  'an answered MDX note': async (booted) => {
    await fromFile('form.mdx')(booted);
    const note = booted.window.locator('.mdx-modal');
    await note.locator('.plan-answer-text').fill('mine');
    await expect(note.locator('.modal-dirty')).toBeVisible();
    return note;
  },
  'a session log': async (booted) => {
    await WINDOWS['session log'].open(booted);
    const viewer = booted.window.locator('.logs-modal');
    await expect(viewer.locator('.logs-line').first()).toBeVisible();
    return viewer;
  },
  Search: async (booted) => {
    await WINDOWS.Search.open(booted);
    const search = booted.window.locator('.search-modal');
    await search.locator('.search-modal-input').fill('Reader');
    await expect(search.locator('.search-row').first()).toBeVisible();
    return search;
  },
  Shortcuts: async (booted) => {
    await WINDOWS.Shortcuts.open(booted);
    return booted.window.locator('.shortcuts-overlay');
  },
  Settings: async (booted) => {
    await WINDOWS.Settings.open(booted);
    return booted.window.locator('.settings-modal');
  },
};

for (const [title, open] of Object.entries(BESIDE_THE_TERMINAL)) {
  test(`keys typed in the terminal beside ${title} go to its shell only`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      const { id } = await window.evaluate(() => window.condash.termSpawn({ side: 'my' }));
      const shell = window.locator('.terminal-pane .xterm-helper-textarea');
      await expect(shell).toHaveCount(1);
      const panel = await open(booted);
      await window.keyboard.press('Control+`');
      await expect(shell).toBeFocused();
      // Without the long texts, which draw other lines as the terminal takes its height.
      const state = (): Promise<string> =>
        panel.evaluate((element) => {
          const copy = element.cloneNode(true) as Element;
          copy.querySelector('.logs-transcript, .cm-editor')?.remove();
          return copy.innerHTML;
        });
      const before = await state();

      // Ctrl+S stops what the shell shows, and Ctrl+Q resumes it.
      for (const key of ['Control+e', 'Control+s', 'Control+q', '?', 'ArrowDown', 'Enter'])
        await window.keyboard.press(key);
      await window.keyboard.press('Escape');
      const shown = (): Promise<string> =>
        window.evaluate(async (sid) => (await window.condash.termAttach(sid))?.output ?? '', id);
      await expect.poll(shown).toMatch(/^\^E\?\^\[\[B\r\n[^]*\^\[$/);
      expect(await state()).toBe(before);
      await window.keyboard.press('Control+f');
      await expect(window.locator('.terminal-search-input')).toBeFocused();
      expect(await state()).toBe(before);
    } finally {
      await booted.cleanup();
    }
  });
}

/** A session in the terminal, shown beside the window that `open` opens. */
async function showBeside(
  booted: BootedApp,
  open: (booted: BootedApp) => Promise<unknown>,
): Promise<void> {
  const { window } = booted;
  await window.evaluate(() => window.condash.termSpawn({ side: 'my' }));
  const shell = window.locator('.terminal-pane .xterm-helper-textarea');
  await expect(shell).toHaveCount(1);
  await open(booted);
  await window.keyboard.press('Control+`');
  await expect(shell).toBeFocused();
}

/** Escape from a button of the terminal strip closes what the window has open. The
 *  terminal, once shown, may take the focus back from its strip a few times. */
async function escapeFromStrip(page: Page, closes: Locator): Promise<void> {
  await expect(async () => {
    await page.locator('.terminal-tab-dropdown').press('Escape');
    await expect(closes).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

for (const { title, open, menu, chosen } of [
  {
    title: 'menu of a tab',
    open: (page: Page) => page.locator('.terminal-tab').click({ button: 'right' }),
    menu: '.terminal-tab-context-menu',
    chosen: '.terminal-tab-context-menu-item:focus',
  },
  {
    title: 'menu that opens a tab',
    open: (page: Page) => page.locator('.terminal-tab-dropdown').click(),
    menu: '.terminal-tab-dropdown-menu',
    chosen: '.highlighted',
  },
]) {
  test(`the ${title} keeps its keys beside a window`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await showBeside(booted, BESIDE_THE_TERMINAL.Search);
      const search = window.locator('.search-modal');
      await open(window);
      await window.keyboard.press('ArrowDown');
      await expect(window.locator(menu).locator(chosen)).toHaveCount(1);
      await expect(search.locator('.search-row[data-selected]')).toHaveCount(0);
      await window.keyboard.press('Escape');
      await expect(window.locator(menu)).toHaveCount(0);
      await expect(search).toBeVisible();
      await escapeFromStrip(window, search);
    } finally {
      await booted.cleanup();
    }
  });
}

for (const terminal of ['collapsed', 'shown']) {
  test(`the name field of a tab keeps its keys beside a window, terminal ${terminal}`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await showBeside(booted, BESIDE_THE_TERMINAL.Search);
      const search = window.locator('.search-modal');
      await search.locator('.search-modal-input').press('ArrowDown');
      await expect(search.locator('.search-row[data-selected]')).toHaveCount(1);
      if (terminal === 'collapsed') await window.keyboard.press('Control+`');
      await expect(window.locator('.terminal-pane.closed')).toHaveCount(
        terminal === 'collapsed' ? 1 : 0,
      );
      const label = window.locator('.terminal-tab-label');
      const oldName = await label.innerText();
      const field = window.locator('.terminal-tab-rename');
      for (const [key, name] of [
        ['Escape', oldName],
        ['Enter', 'renamed'],
      ]) {
        await window.locator('.terminal-tab').click({ button: 'right' });
        await window.getByRole('menuitem', { name: 'Rename' }).click();
        await expect(field).toBeFocused();
        await window.keyboard.type('renamed');
        await window.keyboard.press(key);
        await expect(label).toHaveText(name);
        await expect(search).toBeVisible();
      }
    } finally {
      await booted.cleanup();
    }
  });
}

test('beside a note, Escape closes the Find field of the terminal, then the note from a button', async () => {
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    await showBeside(booted, BESIDE_THE_TERMINAL['a note being searched']);
    const note = window.locator('.note-modal');
    const field = window.locator('.terminal-search-input');
    await window.keyboard.press('Control+f');
    await expect(field).toBeFocused();
    await window.keyboard.type('x');
    await window.keyboard.press('Enter');
    await expect(note.locator('.find-count')).toHaveText('1 / 80');
    await window.keyboard.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(note.locator('.find-bar')).toBeVisible();
    await escapeFromStrip(window, note.locator('.find-bar'));
    await escapeFromStrip(window, note);
  } finally {
    await booted.cleanup();
  }
});

test('an Enter held on a shortcut field is not recorded', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    await WINDOWS.Settings.open(booted);
    const shortcut = window.locator('.settings-modal .settings-shortcut').first();
    await shortcut.focus();
    await window.keyboard.down('Enter');
    await expect(shortcut).toHaveClass(/capturing/);
    for (let repeats = 0; repeats < 3; repeats++) await window.keyboard.down('Enter');
    await window.keyboard.up('Enter');
    await expect(shortcut).toHaveClass(/capturing/);
    await window.keyboard.press('Control+j');
    await expect(shortcut).toHaveText('Ctrl+J');
  } finally {
    await booted.cleanup();
  }
});

test('a window replaced by another leaves it what had opened it', async () => {
  const booted = await boot();
  const { app, window } = booted;
  try {
    const opener = await fromFile('01-long.md')(booted);
    const note = window.locator('.note-modal');
    const link = note.getByRole('link', { name: 'The page' });
    await link.focus();
    await sendMenu(app, 'about');
    await expect(window.locator('.about-modal')).toBeVisible();
    await sendMenu(app, 'help-configuration');
    await expect(window.locator('.help-modal .modal-body')).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(link).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(opener).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('a note chosen in Search gives the focus to its project, not to what opened Search', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    await WINDOWS.Search.open(booted);
    const search = window.locator('.search-modal');
    await search.locator('.search-modal-input').fill('Line 7 of');
    await search.locator('.search-file-row', { hasText: '01-long' }).first().click();
    await expect(window.locator('.note-modal .modal-body')).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(window.locator('.project-tab.current .project-tab-open')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

for (const [name, dialog] of [
  ['The text', '.note-modal'],
  ['The page', '.mdx-modal'],
]) {
  test(`a note opened in place of an HTML note gives the focus back: ${name}`, async () => {
    const booted = await boot();
    const { window } = booted;
    try {
      const opener = await fromFile('ask.note.html')(booted);
      const note = window.locator('.html-note-modal');
      await note.getByRole('link', { name }).press('Enter');
      const next = window.locator(dialog);
      await expect(next.locator('.modal-body, .mdx-body')).toBeFocused();
      await expect(note).toHaveCount(0);
      await window.keyboard.press('Escape');
      await expect(next).toHaveCount(0);
      await expect(opener).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

/** Buttons that are disabled while they work, by the window and what has the focus after. */
const BUSY_BUTTONS: Record<
  string,
  { open: (booted: BootedApp) => Promise<unknown>; dialog: string; button: string; then: string }
> = {
  'Reload of a note': {
    open: fromFile('01-long.md'),
    dialog: '.note-modal',
    button: 'Reload',
    then: '.modal-body',
  },
  'Export of a note': {
    open: fromFile('01-long.md'),
    dialog: '.note-modal',
    button: 'Export as PDF',
    then: '.modal-body',
  },
  'Save answers of an HTML note': {
    open: (booted) => BESIDE_THE_TERMINAL['an answered HTML note'](booted),
    dialog: '.html-note-modal',
    button: 'Save answers',
    then: '.html-note-frame',
  },
  'Export of an HTML note': {
    open: fromFile('ask.note.html'),
    dialog: '.html-note-modal',
    button: 'Export as PDF',
    then: '.html-note-frame',
  },
  'Save answers of an MDX note': {
    open: (booted) => BESIDE_THE_TERMINAL['an answered MDX note'](booted),
    dialog: '.mdx-modal',
    button: 'Save answers',
    then: '.mdx-body',
  },
  'Export of an MDX note': {
    open: fromFile('plan.mdx'),
    dialog: '.mdx-modal',
    button: 'Export as PDF',
    then: '.mdx-body',
  },
};

for (const [title, { open, dialog, button, then }] of Object.entries(BUSY_BUTTONS)) {
  test(`${title}: the text takes the focus of the disabled button`, async () => {
    const booted = await boot();
    const { app, window } = booted;
    try {
      await app.evaluate(({ dialog }) => {
        dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
      });
      await open(booted);
      const panel = window.locator(dialog);
      await panel.getByRole('button', { name: button, exact: true }).press('Enter');
      await expect(panel.locator(then)).toBeFocused();
      // Still there once the work is over.
      if (button === 'Save answers') await expect(panel.locator('.modal-saved')).toBeVisible();
      else await expect(panel.getByRole('button', { name: button, exact: true })).toBeEnabled();
      await expect(panel.locator(then)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('Save by its button leaves the focus in the editor, at the same place', async () => {
  const booted = await boot();
  const { window, conceptionDir } = booted;
  try {
    const file = join(conceptionDir, 'projects/2026-04/2026-04-27-reader/notes/01-long.md');
    const note = await BESIDE_THE_TERMINAL['a note being edited'](booted);
    const editor = note.locator('.cm-content');
    await note.getByRole('button', { name: 'Save', exact: true }).press('Enter');
    await expect(editor).toBeFocused();
    await expect(note.locator('.modal-dirty')).toHaveCount(0);
    await window.keyboard.type('More. ');
    await expect(editor).toContainText('Unsaved. More. # Long');

    // The file changed since, so the note cannot be saved.
    await writeFile(file, 'Changed elsewhere.\n');
    await window.keyboard.press('Control+e');
    const question = window.getByRole('alertdialog', { name: 'Unsaved changes' });
    await question.getByRole('button', { name: 'Save' }).press('Enter');
    await expect(note.locator('.modal-error')).toBeVisible();
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(editor).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

for (const [title, first] of [
  ['a note', '.modal-body'],
  ['a note being edited', '.cm-content'],
  ['an answered HTML note', '.html-note-frame'],
  ['an answered MDX note', '.mdx-body'],
  ['a session log', '.logs-transcript'],
]) {
  test(`hiding the terminal beside ${title} gives the focus to the window`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await showBeside(booted, BESIDE_THE_TERMINAL[title] ?? fromFile('01-long.md'));
      await window.keyboard.press('Control+`');
      await expect(window.locator('[aria-modal="true"]').locator(first)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('the buttons of the Find bar of a note answer Enter themselves', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    const note = await BESIDE_THE_TERMINAL['a note being searched'](booted);
    await note.locator('.find-bar').getByTitle('Previous').press('Enter');
    await expect(note.locator('.find-count')).toHaveText('80 / 80');
    await note.locator('.find-bar').getByTitle('Close').press('Enter');
    await expect(note.locator('.find-bar')).toHaveCount(0);
    await expect(note.locator('.modal-body')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('Ctrl+E closes the Find bar, so Enter and Escape are for the editor', async () => {
  const booted = await boot();
  const { window } = booted;
  try {
    const note = await BESIDE_THE_TERMINAL['a note being searched'](booted);
    await window.keyboard.press('Control+e');
    const editor = note.locator('.cm-content');
    await expect(editor).toBeFocused();
    await window.keyboard.type('Typed.');
    await window.keyboard.press('Enter');
    await expect(editor.locator('.cm-line').first()).toHaveText('Typed.');
    await window.keyboard.press('Escape');
    const prompt = window.getByRole('alertdialog', { name: 'Close with unsaved changes?' });
    await expect(prompt).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    await expect(editor).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

/** What each button answers itself while a result of Search is selected. */
const BESIDE_A_RESULT: Record<string, (page: Page, selected: Locator) => Promise<void>> = {
  'an arrow on New shell': async (page, selected) => {
    await page.locator('.terminal-tab-dropdown').press('ArrowUp');
    await page.locator('.terminal-tab-dropdown').press('ArrowDown');
    await page.locator('.terminal-tab-dropdown').press('ArrowDown');
    await expect(selected).toHaveCount(1);
    await expect(page.locator('.search-row').first()).toHaveAttribute('data-selected');
  },
  'Enter on a button of the terminal strip': async (page, selected) => {
    await page.locator('.terminal-header-action[data-label="find"]').press('Enter');
    await expect(page.locator('.terminal-search-input')).toBeFocused();
    await expect(selected).toHaveCount(1);
  },
  'Enter on a filter': async (page, selected) => {
    const filter = page.locator('.search-modal').getByRole('radio', { name: 'Projects' });
    await filter.press('Enter');
    await expect(filter).toHaveAttribute('aria-checked', 'true');
    await expect(selected).toHaveCount(0);
    // An arrow then Enter still opens the result.
    await page.keyboard.press('ArrowDown');
    await expect(selected).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.locator('.search-modal')).toHaveCount(0);
  },
};

for (const [title, act] of Object.entries(BESIDE_A_RESULT)) {
  test(`${title} leaves the selected result of Search alone`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await showBeside(booted, BESIDE_THE_TERMINAL.Search);
      await expect(window.locator('.search-row').nth(1)).toBeVisible();
      await window.locator('.search-modal-input').press('ArrowDown');
      const selected = window.locator('.search-row[data-selected]');
      await expect(selected).toHaveCount(1);
      await act(window, selected);
    } finally {
      await booted.cleanup();
    }
  });
}

for (const button of ['Reload and keep my answers', 'Export as PDF']) {
  test(`${button}, pressed under the question of its note, gives the focus to the question`, async () => {
    const booted = await boot();
    const { app, window, conceptionDir } = booted;
    try {
      await app.evaluate(({ dialog }) => {
        dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
      });
      const note = await BESIDE_THE_TERMINAL['an answered HTML note'](booted);
      const file = join(conceptionDir, 'projects/2026-04/2026-04-27-reader/notes/ask.note.html');
      await writeFile(file, HTML_NOTE.replace('</h1>', '</h1><p>Changed elsewhere.</p>'));
      await window.keyboard.press('Control+s');
      await expect(note.locator('.modal-error')).toBeVisible();
      await window.keyboard.press('Escape');
      const cancel = window
        .getByRole('alertdialog', { name: 'Unsaved answers' })
        .getByRole('button', { name: 'Cancel' });
      await expect(cancel).toBeFocused();
      await note.getByRole('button', { name: button, exact: true }).click();
      await expect(note.locator('.modal-error')).toHaveCount(0);
      await expect(note.getByRole('button', { name: 'Export as PDF' })).toBeEnabled();
      await expect(cancel).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

for (const terminal of ['collapsed', 'shown']) {
  test(`the menu of a tab gives the focus to the window, terminal ${terminal}`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
      await showBeside(booted, BESIDE_THE_TERMINAL.Search);
      await terminalIsDrawn(window);
      const field = window.locator('.search-modal-input');
      if (terminal === 'collapsed') {
        await window.keyboard.press('Control+`');
        await expect(field).toBeFocused();
      }
      const tab = window.locator('.terminal-tab');
      const menu = window.locator('.terminal-tab-context-menu');
      for (const arrows of [0, 1]) {
        await tab.click({ button: 'right' });
        await expect(menu).toBeVisible();
        for (let press = 0; press < arrows; press++) await window.keyboard.press('ArrowDown');
        await expect(menu.locator(':focus')).toHaveCount(arrows);
        await window.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(field).toBeFocused();
      }
    } finally {
      await booted.cleanup();
    }
  });
}

test('the menu of a tab, closed before the end of its press is handled, gives the focus to the window', async () => {
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
    await showBeside(booted, BESIDE_THE_TERMINAL.Search);
    await terminalIsDrawn(window);
    // The browser may run a timer without a delay after the next key: here it always does.
    await window.evaluate(() => {
      const setTimer = window.setTimeout;
      const held: (() => void)[] = [];
      window.setTimeout = ((run: () => void, delay?: number) =>
        delay === undefined ? held.push(run) : setTimer(run, delay)) as typeof setTimeout;
      (window as any).__runHeldTimers = () => {
        window.setTimeout = setTimer;
        for (const run of held) run();
        return held.length;
      };
    });
    await window.locator('.terminal-tab').click({ button: 'right' });
    const menu = window.locator('.terminal-tab-context-menu');
    await expect(menu).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    const field = window.locator('.search-modal-input');
    await expect(field).toBeFocused();
    expect(await window.evaluate(() => (window as any).__runHeldTimers())).toBeGreaterThan(0);
    await expect(field).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

for (const { terminal, key } of ['collapsed', 'shown'].flatMap((state) =>
  ['Escape', 'Enter'].map((key) => ({ terminal: state, key })),
)) {
  test(`${key} in the name field of a tab beside a window places the focus, terminal ${terminal}`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await showBeside(booted, BESIDE_THE_TERMINAL.Search);
      if (terminal === 'collapsed') await window.keyboard.press('Control+`');
      await window.locator('.terminal-tab').click({ button: 'right' });
      await window.getByRole('menuitem', { name: 'Rename' }).click();
      const field = window.locator('.terminal-tab-rename');
      await expect(field).toBeFocused();
      await window.keyboard.press(key);
      await expect(field).toHaveCount(0);
      const then =
        terminal === 'collapsed' ? '.search-modal-input' : '.terminal-pane .xterm-helper-textarea';
      await expect(window.locator(then)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('beside a window, a terminal that is asked for or left by another takes the focus', async () => {
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    const field = window.locator('.search-modal-input');
    await showBeside(booted, BESIDE_THE_TERMINAL.Search);
    const tabs = window.locator('.terminal-tab');
    const activeSid = (): Promise<string | null> =>
      window.locator('.terminal-tab.active').getAttribute('data-sid');
    const first = await activeSid();
    const isShellFocused = (): Promise<boolean> =>
      window.evaluate(() => !!document.activeElement?.closest('.terminal-pane .xterm'));

    await field.focus();
    await window.locator('.terminal-tab-dropdown').click();
    await window.locator('.terminal-tab-dropdown-menu').getByText('New shell').click();
    await expect(tabs).toHaveCount(2);
    await expect.poll(activeSid).not.toBe(first);
    await expect.poll(isShellFocused).toBe(true);

    await field.focus();
    await tabs.first().click();
    await expect.poll(activeSid).toBe(first);
    await expect.poll(isShellFocused).toBe(true);

    // The end of a shell leaves the focus to the next one, and the last one to the window.
    await window.evaluate((sid) => window.condash.termClose(sid!), first);
    await expect(tabs).toHaveCount(1);
    await expect.poll(isShellFocused).toBe(true);
    await window.evaluate((sid) => window.condash.termClose(sid!), await activeSid());
    await expect(tabs).toHaveCount(0);
    await expect(field).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

const isShellFocused = (page: Page): Promise<boolean> =>
  page.evaluate(() => !!document.activeElement?.closest('.terminal-pane .xterm'));

for (const closed of ['selected', 'other']) {
  test(`beside a window, closing the ${closed} tab from its menu leaves the focus in the terminal`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await showBeside(booted, BESIDE_THE_TERMINAL.Search);
      await window.evaluate(() => window.condash.termSpawn({ side: 'my' }));
      const tabs = window.locator('.terminal-tab');
      await expect(tabs).toHaveCount(2);
      // A click made before the new tab is selected loses to it.
      await expect(tabs.nth(1)).toHaveClass(/active/);
      await tabs.first().click();
      await expect.poll(() => isShellFocused(window)).toBe(true);
      await window.keyboard.type('before');
      const kept = await tabs.nth(closed === 'selected' ? 1 : 0).getAttribute('data-sid');
      await tabs.nth(closed === 'selected' ? 0 : 1).click({ button: 'right' });
      await window.getByRole('menuitem', { name: 'Close', exact: true }).click();
      await expect(tabs).toHaveCount(1);
      await expect.poll(() => isShellFocused(window)).toBe(true);
      await window.keyboard.type('after');
      const shown = (): Promise<string> =>
        window.evaluate(async (sid) => (await window.condash.termAttach(sid!))?.output ?? '', kept);
      await expect.poll(shown).toBe(closed === 'selected' ? 'after' : 'beforeafter');

      // The last tab leaves nothing to type in.
      await tabs.click({ button: 'right' });
      await window.getByRole('menuitem', { name: 'Close', exact: true }).click();
      await expect(tabs).toHaveCount(0);
      await expect(window.locator('.search-modal-input')).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

for (const { beside, item } of ['a window', 'no window'].flatMap((beside) =>
  ['Unlink from', 'Unlink all'].map((item) => ({ beside, item })),
)) {
  test(`beside ${beside}, ${item} in the menu of a tab leaves the focus in the terminal`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      await window.evaluate(() => window.condash.termSpawn({ side: 'my' }));
      const shell = window.locator('.terminal-pane .xterm-helper-textarea');
      await expect(shell).toHaveCount(1);
      const link = window.locator('article.row .link-button');
      await expect(link).toHaveCount(2);
      await link.first().click();
      await expect(link).toHaveCount(1);
      await link.first().click();
      await expect(link).toHaveCount(0);
      if (beside === 'a window') {
        await BESIDE_THE_TERMINAL.Search(booted);
        await window.keyboard.press('Control+`');
      }
      await shell.focus();
      await window.locator('.terminal-tab').click({ button: 'right' });
      await window.getByRole('menuitem', { name: item }).first().click();
      await expect(window.getByRole('menuitem')).toHaveCount(0);
      await expect(link).toHaveCount(item === 'Unlink from' ? 1 : 2);
      await expect(shell).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('beside a window, a click on the empty part of the tab strip leaves the focus in the terminal', async () => {
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    await showBeside(booted, BESIDE_THE_TERMINAL.Search);
    const strip = window.locator('.terminal-column.active .terminal-tabs');
    const { width, height } = (await strip.boundingBox())!;
    await strip.click({ position: { x: width - 8, y: height / 2 } });
    await expect(window.locator('.terminal-pane .xterm-helper-textarea')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

/** Every new session fails, once `failSpawn` says so. */
async function holdSpawns({ app }: BootedApp): Promise<{ failSpawn: () => Promise<void> }> {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('termSpawn');
    const failure = new Promise((_, reject) => {
      (globalThis as any).__failSpawn = () => reject(new Error('No shell.'));
    });
    failure.catch(() => undefined);
    ipcMain.handle('termSpawn', () => failure);
  });
  return { failSpawn: () => app.evaluate(() => (globalThis as any).__failSpawn()) };
}

async function chooseNewShell(page: Page): Promise<void> {
  await page.locator('.terminal-tab-dropdown').click();
  await page.locator('.terminal-tab-dropdown-menu').getByText('New shell').click();
}

for (const { title, isWindowClosed, then } of [
  { title: 'gives the focus to the window', isWindowClosed: false, then: '.search-modal-input' },
  {
    title: 'whose window is closed gives the focus to the project',
    isWindowClosed: true,
    then: '.project-tab.current .project-tab-open',
  },
]) {
  test(`a first shell that fails to start ${title}`, async () => {
    const booted = await boot({ terminal: true });
    const { window } = booted;
    try {
      const search = await BESIDE_THE_TERMINAL.Search(booted);
      await window.keyboard.press('Control+`');
      await expect(window.locator('.terminal-pane.closed')).toHaveCount(0);
      const { failSpawn } = await holdSpawns(booted);
      await chooseNewShell(window);
      await expect(window.locator('.terminal-column.active .terminal-host')).toBeFocused();
      if (isWindowClosed) {
        await window.keyboard.press('Escape');
        await expect(search).toHaveCount(0);
      }
      await failSpawn();
      await expect(window.locator(then)).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

test('beside a window, showing a terminal with no tab leaves the focus in the window', async () => {
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    const search = await BESIDE_THE_TERMINAL.Search(booted);
    await window.keyboard.press('Control+`');
    await expect(window.locator('.terminal-pane.closed')).toHaveCount(0);
    await expect(search.locator('.search-modal-input')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

test('beside a window, a shell that fails to start leaves the focus in the terminal', async () => {
  const booted = await boot({ terminal: true });
  const { window } = booted;
  try {
    await showBeside(booted, BESIDE_THE_TERMINAL.Search);
    const { failSpawn } = await holdSpawns(booted);
    await chooseNewShell(window);
    await failSpawn();
    await expect(window.locator('.terminal-pane .xterm-helper-textarea')).toBeFocused();
  } finally {
    await booted.cleanup();
  }
});

for (const leave of ['a click', 'a press, then Tab before its end,']) {
  test(`${leave} that loses the focus without a blur keeps the next key in the window`, async () => {
    const booted = await boot();
    const { window } = booted;
    try {
      await WINDOWS['New project'].open(booted);
      const panel = window.locator('.new-project-modal');
      const field = panel.locator('.new-project-input');
      await expect(field).toBeFocused();
      // The form is drawn again as the field is left, while the browser moves the focus.
      await field.evaluate((element) => {
        element.addEventListener('change', () => {
          const body = element.closest('.new-project-body')!;
          body.replaceWith(body.cloneNode(true));
        });
      });
      await window.keyboard.type('typed');
      await panel.getByRole('button', { name: 'edit' }).hover();
      await window.mouse.down();
      if (leave === 'a click') await window.mouse.up();
      else {
        await expect
          .poll(() => window.evaluate(() => document.activeElement === document.body))
          .toBe(true);
        await window.keyboard.press('Tab');
      }
      // On the window itself or in it.
      await expect
        .poll(async () => (await focusedPlace(window, '.new-project-modal')).inside)
        .toBe(true);
    } finally {
      await booted.cleanup();
    }
  });
}

for (const answer of ['Discard', 'Save']) {
  test(`${answer}, then the note of a link: closing it gives the focus back`, async () => {
    const booted = await boot();
    const { window } = booted;
    try {
      const note = await BESIDE_THE_TERMINAL['an answered HTML note'](booted);
      await note.getByRole('link', { name: 'The text' }).press('Enter');
      await window
        .getByRole('alertdialog', { name: 'Unsaved answers' })
        .getByRole('button', { name: answer })
        .press('Enter');
      const next = window.locator('.note-modal');
      await expect(next.locator('.modal-body')).toBeFocused();
      await expect(note).toHaveCount(0);
      await window.keyboard.press('Escape');
      await expect(next).toHaveCount(0);
      await expect(fileButton(window, 'ask.note.html')).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}

for (const action of ['moved', 'removed']) {
  test(`a launcher ${action} in Settings leaves the focus in the window`, async () => {
    const booted = await boot();
    const { window } = booted;
    try {
      await WINDOWS.Settings.open(booted);
      const settings = window.locator('.settings-modal');
      const cards = settings.locator('.settings-agent-card');
      for (let count = 1; count <= 3; count++) {
        await settings.getByRole('button', { name: '+ Add agent' }).press('Enter');
        await expect(cards).toHaveCount(count);
      }
      if (action === 'removed') {
        await cards.nth(1).getByTitle('Remove agent').press('Enter');
        await expect(cards).toHaveCount(2);
      } else {
        await cards.nth(0).getByTitle('Move down').press('Enter');
        await expect(cards.nth(1).getByTitle('Move down')).toBeFocused();
        // At the end of the list, the button is disabled.
        await window.keyboard.press('Enter');
        await expect(cards.nth(1).getByTitle('Move down')).not.toBeFocused();
      }
      await expect(settings.locator('.settings-search')).toBeFocused();
    } finally {
      await booted.cleanup();
    }
  });
}
