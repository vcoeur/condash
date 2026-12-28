/**
 * createProject IPC handler tests — the Medium-4 review findings:
 *
 *   1. The handler's `input` payload must go through `requireRecord`, so a
 *      null / non-object renderer payload rejects with the uniform
 *      `<channel>: expected an object` decoder error instead of a bare
 *      TypeError.
 *   2. `createProjectCore` (shared by CLI + GUI) must reject any status
 *      outside CREATE_STATUSES — which also closes the raw `status:`
 *      front-matter interpolation (a newline-injected status could otherwise
 *      smuggle extra YAML keys into the README).
 *
 * Handlers are private; we capture them off a mocked `ipcMain.handle` and
 * call them directly, exactly like system.test.ts. The mock `readSettings`
 * points at a tmp conception so createProjectCore can write for real.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../settings', async () => {
  const actual = await vi.importActual<typeof import('../settings')>('../settings');
  return {
    ...actual,
    readSettings: vi.fn(async () => ({
      lastConceptionPath: (globalThis as { __testConception?: string }).__testConception ?? null,
    })),
  };
});

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: () => '/tmp/electron-app' },
}));

let handlers: Record<string, (...args: any[]) => Promise<unknown>>;

/** Minimal event shape accepted by `requireMainWindowSender`. */
const trustedEvent = {
  sender: { getType: () => 'window' },
  senderFrame: { url: 'file:///app/dist/index.html', parent: null },
};

let tmp: string;

beforeEach(async () => {
  handlers = {};
  const { ipcMain } = await import('electron');
  (ipcMain.handle as any).mockImplementation(
    (channel: string, fn: (...args: any[]) => Promise<unknown>) => {
      handlers[channel] = fn;
    },
  );
  const { registerProjectsIpc } = await import('./projects');
  registerProjectsIpc();

  tmp = mkdtempSync(join(tmpdir(), 'condash-projects-ipc-'));
  (globalThis as { __testConception?: string }).__testConception = tmp;
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  delete (globalThis as { __testConception?: string }).__testConception;
});

/** Every README.md found anywhere under `<tmp>/projects/` — empty when
 * nothing was created. */
async function readmesUnderProjects(): Promise<string[]> {
  const found: string[] = [];
  try {
    const months = await fsp.readdir(join(tmp, 'projects'));
    for (const month of months) {
      const dirs = await fsp.readdir(join(tmp, 'projects', month));
      for (const dir of dirs) {
        const readmePath = join(tmp, 'projects', month, dir, 'README.md');
        try {
          await fsp.access(readmePath);
          found.push(readmePath);
        } catch {
          // dir without a README — not an item.
        }
      }
    }
  } catch {
    // projects/ doesn't exist — nothing was created.
  }
  return found;
}

describe('the project of an export', () => {
  const pixel = Buffer.from('89504e470d0a1a0a', 'hex');
  let readme: string;

  beforeEach(async () => {
    const folder = join(tmp, 'projects', '2026-01', '2026-01-02-plan');
    readme = join(folder, 'README.md');
    for (const name of ['notes', 'local']) {
      await fsp.mkdir(join(folder, name), { recursive: true });
      await fsp.writeFile(join(folder, name, 'a.png'), pixel);
    }
    await fsp.writeFile(readme, '# Plan');
    await fsp.writeFile(join(folder, 'notes', '01.md'), '# One');
  });

  it('is read without its local folder', async () => {
    const source = await handlers.readProjectForExport(trustedEvent, readme);
    expect(source).toMatchObject({
      folder: 'projects/2026-01/2026-01-02-plan',
      notes: [{ file: 'README.md' }, { file: 'notes/01.md' }],
    });
    expect(JSON.stringify(source)).not.toContain('local');
  });

  it('gives an image of its notes, and none from its local folder', async () => {
    const image = (folder: string) => `projects/2026-01/2026-01-02-plan/${folder}/a.png`;
    expect(
      await handlers.readProjectImage(trustedEvent, readme, image('notes'), 1000),
    ).toHaveProperty('data');
    expect(
      await handlers.readProjectImage(trustedEvent, readme, image('local'), 1000),
    ).toHaveProperty('problem');
  });

  it('refuses malformed arguments and an untrusted sender', async () => {
    const webview = { ...trustedEvent, sender: { getType: () => 'webview' } };
    await expect(handlers.readProjectForExport(trustedEvent, '')).rejects.toThrow();
    await expect(handlers.readProjectForExport(webview, readme)).rejects.toThrow();
    await expect(handlers.readProjectImage(webview, readme, 'a.png', 10)).rejects.toThrow();
    for (const room of [undefined, NaN, Infinity]) {
      await expect(handlers.readProjectImage(trustedEvent, readme, 'a.png', room)).rejects.toThrow(
        'a number',
      );
    }
  });
});

describe('two quick toggles of one step', () => {
  let readme: string;

  beforeEach(async () => {
    readme = join(tmp, 'README.md');
    await fsp.writeFile(readme, '- [ ] Step\n');
  });

  it('are written in the order they arrived when the first location check is slower', async () => {
    const { readSettings } = await import('../settings');
    vi.mocked(readSettings).mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { lastConceptionPath: tmp } as Awaited<ReturnType<typeof readSettings>>;
    });

    const results = await Promise.allSettled([
      handlers.toggleStep(trustedEvent, readme, 0, ' ', '~'),
      handlers.toggleStep(trustedEvent, readme, 0, '~', 'x'),
    ]);

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await fsp.readFile(readme, 'utf8')).toBe('- [x] Step\n');
  });

  it('write only the second when the first is refused by its location check', async () => {
    const { readSettings } = await import('../settings');
    vi.mocked(readSettings).mockResolvedValueOnce({
      lastConceptionPath: join(tmp, 'elsewhere'),
    } as Awaited<ReturnType<typeof readSettings>>);

    const refused = handlers.toggleStep(trustedEvent, readme, 0, ' ', '~');
    const valid = handlers.toggleStep(trustedEvent, readme, 0, ' ', 'x');

    await expect(refused).rejects.toThrow();
    await valid;
    expect(await fsp.readFile(readme, 'utf8')).toBe('- [x] Step\n');
  });
});

describe('createProject payload guard', () => {
  it('rejects a null payload with the uniform decoder error', async () => {
    await expect(handlers.createProject(trustedEvent, null)).rejects.toThrow(
      /createProject: expected an object/,
    );
  });

  it('rejects a non-object payload (string) with the uniform decoder error', async () => {
    await expect(handlers.createProject(trustedEvent, 'oops')).rejects.toThrow(
      /createProject: expected an object/,
    );
  });

  it('rejects an array payload with the uniform decoder error', async () => {
    await expect(handlers.createProject(trustedEvent, ['kind'])).rejects.toThrow(
      /createProject: expected an object/,
    );
  });
});

describe('createProject status validation', () => {
  it('rejects an unknown status via createProjectCore and writes nothing', async () => {
    await expect(
      handlers.createProject(trustedEvent, {
        kind: 'project',
        slug: 'foo',
        title: 'Foo',
        status: 'bogus',
      }),
    ).rejects.toThrow(/--status must be one of \{now, review, later, backlog\}/);
    expect(await readmesUnderProjects()).toEqual([]);
  });

  it('rejects a newline-injected status (YAML injection attempt) and writes nothing', async () => {
    await expect(
      handlers.createProject(trustedEvent, {
        kind: 'project',
        slug: 'foo',
        title: 'Foo',
        status: 'now\nparent: 2026-01-01-x',
      }),
    ).rejects.toThrow(/--status must be one of/);
    expect(await readmesUnderProjects()).toEqual([]);
  });

  it('creates a project with a valid status', async () => {
    const result = (await handlers.createProject(trustedEvent, {
      kind: 'project',
      slug: 'foo',
      title: 'Foo',
      status: 'now',
    })) as { path: string; readme: string };
    expect(result.path).toBeTruthy();
    expect(result.path).toMatch(/-foo$/);
    const readme = await fsp.readFile(result.readme, 'utf8');
    expect(readme).toMatch(/^status: now$/m);
  });
});
