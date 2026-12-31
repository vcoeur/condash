import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bootApp, sendMenu, type BootedApp } from './fixtures/electron-app';
import { addToNote, editButton } from './fixtures/note-editing';

// Plain absolute paths printed as terminal text (issue #617): the link
// provider underlines an existing path on hover and routes the click — a
// .md/.mdx to the document viewer, any other file through openPath (bounded
// to the workspace roots, refused with a toast outside them), and nothing at
// all for a path that does not exist. OSC 8 labels and bare URLs keep their
// routes and their priority over the provider.

const PROTOCOL_TUI = resolve(__dirname, 'fixtures/path-links-tui.mjs');

async function instrument(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain, shell }) => {
    const state = { resolves: 0, external: [] as string[], opened: [] as string[] };
    (globalThis as any).__pathLinks = state;
    const handlers = (ipcMain as any)._invokeHandlers;
    const original = handlers.get('termResolveDocument');
    handlers.set('termResolveDocument', (event: unknown, ...args: any[]) => {
      state.resolves++;
      return original(event, ...args);
    });
    shell.openExternal = async (uri) => {
      state.external.push(uri);
    };
    shell.openPath = async (path) => {
      state.opened.push(path);
      return '';
    };
  });
}

async function state(app: ElectronApplication) {
  return app.evaluate(
    () =>
      (globalThis as any).__pathLinks as {
        resolves: number;
        external: string[];
        opened: string[];
      },
  );
}

async function reset(app: ElectronApplication) {
  await app.evaluate(() => {
    const state = (globalThis as any).__pathLinks;
    state.resolves = 0;
    state.external = [];
    state.opened = [];
  });
}

async function point(window: Page, id: string, label: string) {
  return window.evaluate(
    ({ id, label }) => {
      const term = window.__condashXterms?.get(id);
      if (!term) throw new Error('Terminal not mounted');
      const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!screen) throw new Error('Terminal screen missing');
      for (let row = 0; row < term.rows; row++) {
        const text =
          term.buffer.active.getLine(term.buffer.active.viewportY + row)?.translateToString() ?? '';
        const column = text.indexOf(label);
        if (column >= 0)
          return {
            x: screen.left + ((column + 1.5) / term.cols) * screen.width,
            y: screen.top + ((row + 0.5) / term.rows) * screen.height,
          };
      }
      throw new Error(`Label not visible: ${label}`);
    },
    { id, label },
  );
}

async function grid(window: Page, id: string) {
  return window.evaluate((id) => {
    const term = window.__condashXterms?.get(id);
    if (!term) return '';
    return Array.from(
      { length: term.rows },
      (_, row) =>
        term.buffer.active.getLine(term.buffer.active.viewportY + row)?.translateToString(true) ??
        '',
    ).join('\n');
  }, id);
}

async function ready(window: Page, id: string, label: string) {
  await expect.poll(() => grid(window, id), { timeout: 20_000 }).toContain(label);
  await expect
    .poll(() =>
      window.evaluate(() => {
        const counts = window.__condashRepaints;
        return !!counts && counts.started === counts.settled;
      }),
    )
    .toBe(true);
}

async function hoverLabel(window: Page, id: string, label: string) {
  const position = await point(window, id, label);
  await window.mouse.move(position.x, position.y);
  return position;
}

async function clickLabel(window: Page, id: string, label: string) {
  const position = await hoverLabel(window, id, label);
  await expect
    .poll(() =>
      window.evaluate(
        (id) =>
          window.__condashXterms
            ?.get(id)
            ?.element?.querySelector('.xterm-screen')
            ?.classList.contains('xterm-cursor-pointer'),
        id,
      ),
    )
    .toBe(true);
  await window.mouse.down();
  await window.mouse.up();
}

/** Assert the pointer never appears on the hovered label, settling long enough
 *  for the provider's existence probe to have answered first. */
async function expectNoLink(window: Page, id: string) {
  await window.waitForTimeout(500);
  await expect
    .poll(() =>
      window.evaluate(
        (id) =>
          window.__condashXterms
            ?.get(id)
            ?.element?.querySelector('.xterm-screen')
            ?.classList.contains('xterm-cursor-pointer'),
        id,
      ),
    )
    .toBe(false);
}

test('plain terminal paths open by existence: viewer, openPath, outside refusal and unchanged neighbours', async () => {
  test.setTimeout(180_000);
  let docs = '';
  let outside = '';
  const booted = await bootApp({
    globalConfig: {
      layout: { terminal: true },
      terminal: { shell: '/bin/bash', memory: { enabled: false } },
    },
    prepare: async (root) => {
      docs = join(root, 'resources');
      await mkdir(docs);
      await writeFile(join(docs, 'note.md'), '# Plain path note\n\nNative Markdown viewer.');
      await writeFile(join(docs, 'chart.png'), 'png');
      await writeFile(join(docs, 'spaced name.md'), 'never linked in v1');
      await writeFile(join(docs, 'guide.md'), '# Synthetic guide\n\nLabelled OSC 8 viewer.');
      outside = await mkdtemp(join(tmpdir(), 'terminal-paths-outside-'));
      await writeFile(join(outside, 'shot.png'), 'png');
    },
  });
  const { window, app, cleanup } = booted;
  try {
    await window.setViewportSize({ width: 1280, height: 1000 });
    await window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
    await instrument(app);
    const osc = (uri: string, label: string) => `\x1b]8;;${uri}\x1b\\${label}\x1b]8;;\x1b\\`;
    const spawned = await window.evaluate(
      ({ initialCwd, docs, script, lines }) =>
        window.condash.termSpawn({
          side: 'my',
          cwd: initialCwd,
          command: `cd '${docs}' && PATH_LINES='${JSON.stringify(lines).replaceAll("'", `'\\''`)}' node '${script}'`,
        }),
      {
        initialCwd: resolve(docs, '..'),
        docs,
        script: PROTOCOL_TUI,
        lines: [
          `Note: ${join(docs, 'note.md')}`,
          `Chart: ${join(docs, 'chart.png')}`,
          `Spaced: ${join(docs, 'spaced name.md')}`,
          `Outside: ${join(outside, 'shot.png')}`,
          `Missing: ${join(docs, 'missing.md')}`,
          osc('guide.md', 'Labelled: guide.md'),
          `Bare: https://example.com`,
        ],
      },
    );
    await ready(window, spawned.id, 'Spaced:');

    // An existing .md path opens condash's viewer through the document event.
    await reset(app);
    await clickLabel(window, spawned.id, join(docs, 'note.md'));
    await expect(window.locator('.note-modal')).toBeVisible();
    await expect(window.locator('.note-modal')).toContainText('Native Markdown viewer.');
    expect((await state(app)).resolves).toBe(1);
    expect((await state(app)).opened).toEqual([]);
    expect((await state(app)).external).toEqual([]);
    await window.keyboard.press('Escape');

    // An existing non-document file goes through openPath (stubbed here).
    await ready(window, spawned.id, 'Chart:');
    await reset(app);
    await clickLabel(window, spawned.id, join(docs, 'chart.png'));
    await expect(window.locator('.note-modal, .mdx-modal')).toHaveCount(0);
    await expect.poll(async () => (await state(app)).opened).toHaveLength(1);
    expect((await state(app)).opened[0]).toContain('chart.png');
    expect((await state(app)).resolves).toBe(0);
    expect((await state(app)).external).toEqual([]);

    // A file outside the workspace roots is underlined but refused on click.
    await ready(window, spawned.id, 'Outside:');
    await reset(app);
    await clickLabel(window, spawned.id, join(outside, 'shot.png'));
    await expect(window.locator('.toast')).toContainText('Cannot open terminal file');
    await expect(window.locator('.toast')).toContainText('outside the workspace');
    expect((await state(app)).opened).toEqual([]);
    await expect(window.locator('.note-modal, .mdx-modal')).toHaveCount(0);

    // A nonexistent path never becomes a link: no pointer, no open route.
    await ready(window, spawned.id, 'Missing:');
    await reset(app);
    await hoverLabel(window, spawned.id, join(docs, 'missing.md'));
    await expectNoLink(window, spawned.id);
    await window.mouse.down();
    await window.mouse.up();
    await expect(window.locator('.toast')).toHaveCount(0);
    await expect(window.locator('.note-modal, .mdx-modal')).toHaveCount(0);
    expect((await state(app)).resolves).toBe(0);
    expect((await state(app)).opened).toEqual([]);
    expect((await state(app)).external).toEqual([]);

    // A path whose name contains a space is not detected in v1: the token
    // stops at the whitespace and the truncated prefix does not exist.
    await ready(window, spawned.id, 'Spaced:');
    await reset(app);
    await hoverLabel(window, spawned.id, 'resources/spaced');
    await expectNoLink(window, spawned.id);
    await window.mouse.down();
    await window.mouse.up();
    expect((await state(app)).opened).toEqual([]);
    expect((await state(app)).resolves).toBe(0);

    // The labelled OSC 8 route is unchanged and keeps priority.
    await reset(app);
    await clickLabel(window, spawned.id, 'Labelled: guide.md');
    await expect(window.locator('.note-modal')).toBeVisible();
    await expect(window.locator('.note-modal')).toContainText('Labelled OSC 8 viewer.');
    expect((await state(app)).resolves).toBe(1);
    expect((await state(app)).opened).toEqual([]);
    await window.keyboard.press('Escape');
    await ready(window, spawned.id, 'Bare:');

    // The bare-URL Linkifier callback is unchanged.
    await reset(app);
    await clickLabel(window, spawned.id, 'https://example.com');
    await expect.poll(async () => (await state(app)).external).toEqual(['https://example.com']);
    expect((await state(app)).resolves).toBe(0);
    expect((await state(app)).opened).toEqual([]);
  } finally {
    await cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});

const PROJECT = '2026-01-02-example';
const LINKED = '2026-01-03-linked';

interface TargetFixture {
  booted: BootedApp;
  root: string;
  work: string;
  example: string;
  linked: string;
}

/** A conception with two projects, and a folder of its own for the terminal. */
async function bootTargets(
  prepare?: (root: string) => Promise<void>,
  options: Pick<NonNullable<Parameters<typeof bootApp>[0]>, 'env' | 'extraConfig'> = {},
): Promise<TargetFixture> {
  let root = '';
  const booted = await bootApp({
    ...options,
    globalConfig: {
      layout: { terminal: true },
      terminal: { shell: '/bin/bash', memory: { enabled: false } },
    },
    prepare: async (conception) => {
      root = await realpath(conception);
      for (const [slug, title] of [
        [PROJECT, 'Example'],
        [LINKED, 'Linked'],
      ]) {
        const dir = join(root, 'projects', '2026-01', slug);
        await mkdir(join(dir, 'local', 'shots'), { recursive: true });
        await writeFile(
          join(dir, 'README.md'),
          `---\ndate: ${slug.slice(0, 10)}\nkind: project\nstatus: now\n---\n\n# ${title}\n\n## Goal\n\n${title} goal.\n`,
        );
      }
      await mkdir(join(root, 'resources', 'work', 'shots'), { recursive: true });
      await writeFile(join(root, 'resources', 'work', 'shots', 'a.png'), 'png');
      await writeFile(join(root, 'resources', 'work', 'shots', 'plan.md'), '# Relative plan\n');
      await writeFile(join(root, 'resources', 'root.txt'), 'text');
      await prepare?.(root);
    },
  });
  await booted.window.setViewportSize({ width: 1280, height: 1000 });
  await booted.window.evaluate(() => document.body.setAttribute('data-test-xterm-registry', ''));
  await instrument(booted.app);
  return {
    booted,
    root,
    work: join(root, 'resources', 'work'),
    example: join(root, 'projects', '2026-01', PROJECT),
    linked: join(root, 'projects', '2026-01', LINKED),
  };
}

/** Print lines from a program that takes the mouse, and keep what it receives. */
async function printLines(
  { booted, work }: TargetFixture,
  lines: string[],
): Promise<{ id: string; received(): Promise<string> }> {
  const log = join(booted.userDataDir, 'mouse-reports');
  await writeFile(log, '');
  const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
  const { id } = await booted.window.evaluate(
    (request) => window.condash.termSpawn({ side: 'my', ...request }),
    {
      cwd: work,
      command: `cd ${quote(work)} && PATH_INPUT_LOG=${quote(log)} PATH_LINES=${quote(JSON.stringify(lines))} node ${quote(PROTOCOL_TUI)}`,
    },
  );
  await ready(booted.window, id, lines.at(-1)!);
  return { id, received: () => readFile(log, 'utf8') };
}

const openTab = (window: Page) => window.locator('.project-tab-open[aria-current="page"]');

test('folders, relative paths, punctuation and project names are links', async () => {
  test.setTimeout(120_000);
  const fixture = await bootTargets();
  const { booted, root, work } = fixture;
  const { window, app } = booted;
  try {
    const { id } = await printLines(fixture, [
      `Folder: ${join(work, 'shots')}/`,
      `Punctuated: ("${join(work, 'shots', 'a.png')}").`,
      'Relative: `shots/a.png`, then resources/root.txt;',
      'Document: [shots/plan.md]:',
      `Project: (${PROJECT}), done`,
      'Words: and/or 1/2 2026-01-09-missing',
    ]);
    const opens = async (label: string, path: string): Promise<void> => {
      await reset(app);
      await clickLabel(window, id, label);
      await expect.poll(async () => (await state(app)).opened).toEqual([path]);
    };
    await opens(join(work, 'shots') + '/', join(work, 'shots'));
    await opens(join(work, 'shots', 'a.png'), join(work, 'shots', 'a.png'));
    await opens('shots/a.png`', join(work, 'shots', 'a.png'));
    await opens('resources/root.txt', join(root, 'resources', 'root.txt'));

    for (const word of ['and/or', '1/2', '2026-01-09-missing']) {
      await hoverLabel(window, id, word);
      await expectNoLink(window, id);
    }

    await clickLabel(window, id, 'shots/plan.md');
    await expect(window.locator('.note-modal')).toContainText('Relative plan');
    await window.keyboard.press('Escape');
    await expect(window.locator('.note-modal')).toHaveCount(0);

    await ready(window, id, 'Project:');
    await reset(app);
    await clickLabel(window, id, PROJECT);
    await expect(openTab(window)).toHaveText('Example');
    await expect(openTab(window)).toBeFocused();
    expect((await state(app)).opened).toEqual([]);
  } finally {
    await booted.cleanup();
  }
});

test('a note of the conception is edited and saved, a skill or a note outside is only read', async () => {
  test.setTimeout(120_000);
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'terminal-paths-outside-')));
  await writeFile(join(outside, 'outside.md'), '# Outside note\n');
  const skill = '.agents/skills/sample/SKILL.md';
  const fixture = await bootTargets(async (root) => {
    await mkdir(join(root, '.agents', 'skills', 'sample'), { recursive: true });
    await writeFile(join(root, skill), '# Sample skill\n');
  });
  const { booted, work } = fixture;
  const { window } = booted;
  const note = window.locator('.note-modal');
  try {
    const { id } = await printLines(fixture, [
      `Outside: ${join(outside, 'outside.md')}`,
      `Skill: ${skill}`,
      'Note: shots/plan.md',
    ]);
    for (const [label, text] of [
      [join(outside, 'outside.md'), 'Outside note'],
      [skill, 'Sample skill'],
    ]) {
      await clickLabel(window, id, label);
      await expect(note.locator('.md-rendered')).toContainText(text);
      await expect(editButton(note)).toHaveCount(0);
      await window.keyboard.press('Escape');
      await expect(note).toHaveCount(0);
      await ready(window, id, 'Note:');
    }

    await clickLabel(window, id, 'shots/plan.md');
    await expect(note.locator('.md-rendered')).toContainText('Relative plan');
    await addToNote(note, 'Added from the terminal.');
    await expect
      .poll(() => readFile(join(work, 'shots', 'plan.md'), 'utf8'))
      .toBe('# Relative plan\nAdded from the terminal.');
  } finally {
    await booted.cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});

test('a path in the home folder opens like any other', async () => {
  test.setTimeout(120_000);
  const home = await realpath(await mkdtemp(join(tmpdir(), 'terminal-paths-home-')));
  await mkdir(join(home, 'pictures'));
  await writeFile(join(home, 'pictures', 'a.png'), 'png');
  await writeFile(join(home, 'outside.md'), '# Home note\n');
  const fixture = await bootTargets((root) => symlink(root, join(home, 'tree')), {
    env: { HOME: home },
    extraConfig: { workspace_path: home },
  });
  const { booted, work } = fixture;
  const { window, app } = booted;
  const note = window.locator('.note-modal');
  try {
    const { id } = await printLines(fixture, [
      'File: (~/pictures/a.png).',
      'Folder: ~/pictures/ here',
      'Missing: ~/missing.png',
      'Outside: ~/outside.md',
      'Inside: ~/tree/resources/work/shots/plan.md',
    ]);
    for (const [label, path] of [
      ['~/pictures/a.png', join(home, 'pictures', 'a.png')],
      ['~/pictures/ here', join(home, 'pictures')],
    ]) {
      await reset(app);
      await clickLabel(window, id, label);
      await expect.poll(async () => (await state(app)).opened).toEqual([path]);
    }
    await hoverLabel(window, id, '~/missing.png');
    await expectNoLink(window, id);

    await clickLabel(window, id, '~/outside.md');
    await expect(note.locator('.md-rendered')).toContainText('Home note');
    await expect(note.locator('.outside-banner')).toBeVisible();
    await expect(editButton(note)).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(note).toHaveCount(0);
    await ready(window, id, 'Inside:');

    await clickLabel(window, id, '~/tree/resources');
    await expect(note.locator('.md-rendered')).toContainText('Relative plan');
    await addToNote(note, 'Added through home.');
    await expect
      .poll(() => readFile(join(work, 'shots', 'plan.md'), 'utf8'))
      .toBe('# Relative plan\nAdded through home.');
  } finally {
    await booted.cleanup();
    await rm(home, { recursive: true, force: true });
  }
});

test('every kind of target answers the plain click and the Ctrl-click like a file', async () => {
  test.setTimeout(120_000);
  const fixture = await bootTargets();
  const { booted, root, work, example } = fixture;
  const { window, app } = booted;
  try {
    const file = join(work, 'shots', 'a.png');
    const targets = [
      { label: file, opened: file },
      { label: join(example, 'local'), opened: join(example, 'local') },
      { label: '../root.txt', opened: join(root, 'resources', 'root.txt') },
      { label: `(${PROJECT})`, opened: null },
    ];
    const { id, received } = await printLines(
      fixture,
      targets.map(({ label }) => `Target: ${label}`),
    );
    for (const modifier of [null, 'Control'] as const) {
      for (const { label, opened } of targets) {
        await ready(window, id, label);
        await reset(app);
        const before = (await received()).length;
        if (modifier) await window.keyboard.down(modifier);
        await clickLabel(window, id, label);
        if (modifier) await window.keyboard.up(modifier);
        if (opened) await expect.poll(async () => (await state(app)).opened).toEqual([opened]);
        else {
          await expect(openTab(window)).toHaveText('Example');
          await window.getByRole('button', { name: 'Close Example', exact: true }).click();
          await expect(openTab(window)).toHaveCount(0);
        }
        // A plain click opens and still reaches the program; a Ctrl-click only opens.
        const reported = async () => (await received()).slice(before).match(/\x1b\[<0;/g)?.length;
        if (modifier) {
          await window.waitForTimeout(200);
          expect((await received()).slice(before), label).toBe('');
        } else await expect.poll(reported, { message: label }).toBe(2);
      }
    }
  } finally {
    await booted.cleanup();
  }
});

test('a relative path follows the folder of the terminal, then its linked projects', async () => {
  test.setTimeout(120_000);
  const fixture = await bootTargets();
  const { booted, root, work, linked } = fixture;
  const { window, app } = booted;
  try {
    const { id } = await window.evaluate(
      (cwd) => window.condash.termSpawn({ side: 'my', cwd, command: 'bash --norc --noprofile' }),
      work,
    );
    const run = (line: string) =>
      window.evaluate(([sid, data]) => window.condash.termWrite(sid, data), [id, `${line}\r`]);
    await ready(window, id, '$');
    await run("PS1='> '; clear; echo 'See local/shots/ here'; echo 'Next row'");
    await ready(window, id, '\nNext row');

    const opens = async (path: string): Promise<void> => {
      await hoverLabel(window, id, 'Next row');
      await reset(app);
      await clickLabel(window, id, 'local/shots/');
      await expect.poll(async () => (await state(app)).opened).toEqual([path]);
    };
    await hoverLabel(window, id, 'local/shots/');
    await expectNoLink(window, id);

    const card = window.locator('article.row', { hasText: 'Linked' });
    await card.hover();
    await card.locator('.link-button').click();
    await opens(join(linked, 'local', 'shots'));

    await mkdir(join(root, 'resources', 'other', 'local', 'shots'), { recursive: true });
    await run('cd ../other && echo moved');
    await ready(window, id, '\nmoved');
    await opens(join(root, 'resources', 'other', 'local', 'shots'));

    await run('cd ../work && echo returned');
    await ready(window, id, '\nreturned');
    await opens(join(linked, 'local', 'shots'));
  } finally {
    await booted.cleanup();
  }
});

test('a project name opens its project over a pane, and nothing over an open window', async () => {
  test.setTimeout(120_000);
  const fixture = await bootTargets((root) =>
    writeFile(join(root, 'knowledge', 'probe.md'), '# Open note\n'),
  );
  const { window, app } = fixture.booted;
  const note = window.locator('.note-modal');
  try {
    const { id } = await printLines(fixture, [`Project: ${PROJECT}`]);
    await window.locator('.rail').getByRole('button', { name: 'Knowledge', exact: true }).click();
    await window.locator('.knowledge-card', { hasText: 'Open note' }).click();
    await expect(note).toBeVisible();
    // The user can show the terminal again over the window.
    await sendMenu(app, 'toggle-terminal');
    await expect(window.locator('.terminal-pane.closed')).toHaveCount(0);
    await ready(window, id, PROJECT);
    // From another row: xterm ignores a pointer that returns to the same cell.
    await hoverLabel(window, id, 'Synthetic');
    await clickLabel(window, id, PROJECT);
    await window.waitForTimeout(500);
    await expect(note).toBeVisible();
    await expect(openTab(window)).toHaveCount(0);

    await note.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(note).toHaveCount(0);
    await ready(window, id, PROJECT);
    await hoverLabel(window, id, 'Synthetic');
    await clickLabel(window, id, PROJECT);
    await expect(openTab(window)).toHaveText('Example');
    await expect(window.locator('.terminal-pane.closed')).toHaveCount(0);
  } finally {
    await fixture.booted.cleanup();
  }
});

test('a repaint between press and release keeps every kind of link', async () => {
  test.setTimeout(120_000);
  const fixture = await bootTargets();
  const { booted, work } = fixture;
  const { window, app } = booted;
  try {
    const file = join(work, 'shots', 'a.png');
    const { id } = await printLines(fixture, [
      `File: ${file}`,
      'Folder: shots/ here',
      'Web: https://example.com',
    ]);
    // Main answers late, so a link that waits for it is missing at the release.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get('termFindLinks');
      handlers.set('termFindLinks', async (event: unknown, ...args: any[]) => {
        if (!args[3]) await new Promise((resolve) => setTimeout(resolve, 400));
        return original(event, ...args);
      });
    });
    const repaint = () =>
      window.evaluate(
        (id) =>
          new Promise<void>((resolve) => {
            const rendered = window.__condashXterms!.get(id)!.onRender(() => {
              rendered.dispose();
              // The link is dropped and asked for in the same event.
              setTimeout(resolve);
            });
            void window.condash.termWrite(id, 'r');
          }),
        id,
      );
    for (const [label, modifier, route, target] of [
      [file, null, 'opened', file],
      ['shots/ here', null, 'opened', join(work, 'shots')],
      ['https://example.com', 'Control', 'external', 'https://example.com'],
    ] as const) {
      const position = await point(window, id, label);
      await window.mouse.move(position.x, position.y);
      await expect(window.locator('.xterm-screen.xterm-cursor-pointer')).toHaveCount(1);
      await reset(app);
      if (modifier) await window.keyboard.down(modifier);
      for (let click = 1; click <= 3; click++) {
        await repaint();
        await window.mouse.down();
        await repaint();
        await window.mouse.up();
        await expect.poll(async () => (await state(app))[route]).toHaveLength(click);
      }
      if (modifier) await window.keyboard.up(modifier);
      expect(new Set((await state(app))[route])).toEqual(new Set([target]));
    }
  } finally {
    await booted.cleanup();
  }
});

test('a click never opens what was printed before under the pointer', async () => {
  test.setTimeout(120_000);
  const fixture = await bootTargets();
  const { booted, work } = fixture;
  const { window, app } = booted;
  const pointer = window.locator('.xterm-screen.xterm-cursor-pointer');
  const viewer = window.locator('.note-modal');
  try {
    const { id } = await window.evaluate(
      (cwd) => window.condash.termSpawn({ side: 'my', cwd, command: 'bash --norc --noprofile' }),
      work,
    );
    const type = (data: string) =>
      window.evaluate(([sid, text]) => window.condash.termWrite(sid, text), [id, data]);
    await ready(window, id, '$');
    // Each Enter prints over a part of a row, and leaves the rest of it as it is.
    await type(
      "clear; printf 'See shots/\\n%*s\\nLast row' $((COLUMNS + 7)) shots/plan.md; " +
        "read -s; printf '\\e[1;11Hplan.md\\e[4;1HFirst change'; " +
        "read -s; printf '\\e[3;1Ha.png  \\e[4;1HSecond change'; read -s\r",
    );
    await ready(window, id, '\nLast row');

    // The page knows what a click opens before anything shows it.
    await window.evaluate(() => {
      const texts: string[] = [];
      (window as any).__clickedTexts = texts;
      window.addEventListener('condash-terminal-link', (event) =>
        texts.push((event as CustomEvent<{ text: string }>).detail.text),
      );
    });
    const takeClickedTexts = () =>
      window.evaluate(() => (window as any).__clickedTexts.splice(0) as string[]);
    const closeViewer = async () => {
      await expect(viewer).toContainText('Relative plan');
      await window.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
      // The closed viewer repaints the terminal, and a resize clears a hovered link.
      await ready(window, id, '\nFirst change');
    };
    /** Click right after a change, then leave for a row without links. The click opens
     *  nothing or, if xterm has looked again since the change, what is printed now. */
    const clickAfterChange = async (
      printed: string,
      beside: string,
      opened: () => Promise<void>,
    ) => {
      await window.mouse.down();
      await window.mouse.up();
      await hoverLabel(window, id, beside);
      const texts = await takeClickedTexts();
      if (texts.length > 0) {
        expect(texts).toEqual([printed]);
        await opened();
      } else {
        // The move has given up the click. A press makes sure that none is left waiting.
        await window.mouse.down();
        await window.mouse.up();
      }
    };

    // The row holds its links while the pointer rests beside them.
    await hoverLabel(window, id, 'shots/');
    await expect(pointer).toHaveCount(1);
    await hoverLabel(window, id, 'See');
    await expect(pointer).toHaveCount(0);
    await type('\r');
    await ready(window, id, '\nFirst change');
    await hoverLabel(window, id, 'shots/plan.md');
    await clickAfterChange('shots/plan.md', 'First change', closeViewer);
    // Asked about anew, the same cells open what they now show.
    await hoverLabel(window, id, 'First change');
    await clickLabel(window, id, 'shots/plan.md');
    await closeViewer();
    expect((await state(app)).opened).toEqual([]);
    expect(await takeClickedTexts()).toEqual(['shots/plan.md']);

    // The path that wraps: only its second row is printed over, under the pointer.
    await hoverLabel(window, id, 'First change');
    const second = await window.evaluate((id) => {
      const term = window.__condashXterms!.get(id)!;
      const screen = term.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
      return {
        x: screen.left + (1.5 / term.cols) * screen.width,
        y: screen.top + (2.5 / term.rows) * screen.height,
      };
    }, id);
    await window.mouse.move(second.x, second.y);
    await expect(pointer).toHaveCount(1);
    await type('\r');
    await ready(window, id, '\nSecond change');
    const image = join(work, 'shots', 'a.png');
    await clickAfterChange('shots/a.png', 'Second change', async () => {
      await expect.poll(async () => (await state(app)).opened).toEqual([image]);
      await reset(app);
    });
    await hoverLabel(window, id, 'Second change');
    await window.mouse.move(second.x, second.y);
    await expect(pointer).toHaveCount(1);
    await window.mouse.down();
    await window.mouse.up();
    await expect.poll(async () => (await state(app)).opened).toEqual([image]);
    expect(await takeClickedTexts()).toEqual(['shots/a.png']);
    await expect(viewer).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a left click opens once, however many times; right, middle and drag open nothing', async () => {
  test.setTimeout(180_000);
  const fixture = await bootTargets();
  const { booted, work } = fixture;
  const { window, app } = booted;
  const viewer = window.locator('.note-modal');
  try {
    const file = join(work, 'shots', 'a.png');
    const osc = '\x1b]8;;https://example.org\x1b\\Labelled site\x1b]8;;\x1b\\';
    const labels = [file, 'shots/ here', PROJECT, 'https://example.com', 'Labelled site'];
    const { id } = await printLines(fixture, [
      `File: ${file}`,
      'Folder: shots/ here',
      `Project: ${PROJECT}`,
      'Web: https://example.com',
      osc,
      'Document: shots/plan.md',
    ]);
    // A plain shell, where a plain click opens a labelled address too.
    await window.evaluate((id) => window.condash.termWrite(id, 's'), id);
    await expect
      .poll(() =>
        window.evaluate((id) => window.__condashXterms!.get(id)!.modes.mouseTrackingMode, id),
      )
      .toBe('none');
    // Opening an open project again shows nothing: count the lookups of the clicks.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get('termFindLinks');
      (globalThis as any).__clickLookups = 0;
      handlers.set('termFindLinks', (event: unknown, ...args: any[]) => {
        if (args[3]) (globalThis as any).__clickLookups++;
        return original(event, ...args);
      });
    });
    const openings = async () => {
      const { opened, external } = await state(app);
      const lookups = await app.evaluate(() => (globalThis as any).__clickLookups as number);
      return { opened: opened.length, external: external.length, lookups };
    };
    const over = async (label: string) => {
      await ready(window, id, 'Document:');
      await hoverLabel(window, id, 'Synthetic');
      const position = await hoverLabel(window, id, label);
      await expect(window.locator('.xterm-screen.xterm-cursor-pointer')).toHaveCount(1);
      await reset(app);
      await app.evaluate(() => ((globalThis as any).__clickLookups = 0));
      return position;
    };
    const settle = () => window.waitForTimeout(300);

    for (const label of [...labels, 'shots/plan.md']) {
      for (const button of ['right', 'middle'] as const) {
        const { x, y } = await over(label);
        await window.mouse.click(x, y, { button });
        await settle();
        expect(await openings(), `${button} ${label}`).toEqual({
          opened: 0,
          external: 0,
          lookups: 0,
        });
        await window.keyboard.press('Escape');
      }
      const { x, y } = await over(label);
      await window.mouse.down();
      await window.mouse.move(x + 25, y, { steps: 5 });
      await window.mouse.up();
      await settle();
      expect(await openings(), `drag ${label}`).toEqual({ opened: 0, external: 0, lookups: 0 });
    }
    for (const label of labels) {
      for (const clickCount of [1, 2, 3]) {
        const { x, y } = await over(label);
        await window.mouse.click(x, y, { clickCount });
        const web = label.includes('example.com') || label === 'Labelled site';
        const path = !web && label !== PROJECT;
        const expected = {
          opened: path ? 1 : 0,
          external: web ? 1 : 0,
          lookups: web ? 0 : 1,
        };
        const message = `${clickCount} on ${label}`;
        await expect.poll(openings, { message }).toEqual(expected);
        // No second opening follows.
        await settle();
        expect(await openings(), message).toEqual(expected);
      }
    }
    await expect(openTab(window)).toHaveText('Example');
    // The second click of a double click may land on the backdrop of the viewer
    // that the first one opened: it must not close it, as a new click does.
    await over('shots/plan.md');
    await window.mouse.down();
    await window.mouse.up();
    await expect(viewer).toContainText('Relative plan');
    await window.mouse.down({ clickCount: 2 });
    await window.mouse.up({ clickCount: 2 });
    await expect.poll(async () => (await openings()).lookups).toBe(1);
    // The second click neither closes the viewer nor opens again.
    await settle();
    await expect(viewer).toHaveCount(1);
    expect((await openings()).lookups).toBe(1);
    await window.mouse.down();
    await window.mouse.up();
    await expect(viewer).toHaveCount(0);
  } finally {
    await booted.cleanup();
  }
});

test('a project deleted since the hover says so, and an ended terminal underlines no document', async () => {
  test.setTimeout(120_000);
  const fixture = await bootTargets();
  const { booted, example, work } = fixture;
  const { window } = booted;
  try {
    const file = join(work, 'shots', 'a.png');
    const { id } = await printLines(fixture, [
      `Project: ${PROJECT}`,
      'Document: shots/plan.md',
      `Full: ${join(work, 'shots', 'plan.md')}`,
      `File: ${file}`,
    ]);
    await hoverLabel(window, id, PROJECT);
    await expect(window.locator('.xterm-screen.xterm-cursor-pointer')).toHaveCount(1);
    await rm(example, { recursive: true });
    await window.mouse.down();
    await window.mouse.up();
    await expect(window.locator('.toast')).toContainText(`${PROJECT} is not there`);
    await expect(window.locator('.project-tab')).toHaveCount(0);

    await window.evaluate((id) => window.condash.termWrite(id, 'q'), id);
    await expect
      .poll(() =>
        window.evaluate(async (id) => {
          const sessions = await window.condash.termList();
          return sessions.find((session) => session.id === id)?.exited !== undefined;
        }, id),
      )
      .toBe(true);
    await hoverLabel(window, id, join(work, 'shots', 'plan.md'));
    await expectNoLink(window, id);
    await hoverLabel(window, id, file);
    await expect(window.locator('.xterm-screen.xterm-cursor-pointer')).toHaveCount(1);
  } finally {
    await booted.cleanup();
  }
});
