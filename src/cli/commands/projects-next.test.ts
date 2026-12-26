/**
 * Tests for `projects next set|clear` and for how `list` and `read` show the state.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProjects } from './projects';
import {
  captureStdout,
  humanCtx,
  jsonCtx,
  makeTmpConception,
  parseJsonEnvelope,
  rmConception,
  writeProjectReadme,
} from './test-helpers';

let conceptionPath: string;

const API = '2026-05-01-api';
const SCHEMA = '2026-05-02-schema';
const CART = '2026-05-03-cart';

beforeEach(async () => {
  conceptionPath = await makeTmpConception();
  for (const slug of [API, SCHEMA, CART, '2026-05-04-cart-page']) {
    await writeProjectReadme(conceptionPath, slug.slice(11), {
      date: slug.slice(0, 10),
      kind: 'project',
      status: 'now',
      apps: ['shop'],
    });
  }
});

afterEach(async () => {
  await rmConception(conceptionPath);
});

const readmeOf = (slug: string): string =>
  join(conceptionPath, 'projects', '2026-05', slug, 'README.md');
const run = (
  verb: string,
  positional: string[],
  flags: Record<string, string> = {},
  ctx = jsonCtx(),
) =>
  captureStdout(() =>
    runProjects(verb, { noun: 'projects', verb, positional, flags }, ctx, conceptionPath),
  );
const text = async (verb: string, positional: string[], flags: Record<string, string> = {}) =>
  (await run(verb, positional, flags, humanCtx())).stdout;

interface Row {
  slug: string;
  next: string | null;
  nextReason: string | null;
  nextBlockedBy: string[];
  nextLifted: boolean;
}
const list = async (flags: Record<string, string>): Promise<Row[]> =>
  parseJsonEnvelope<Row[]>((await run('list', [], flags)).stdout).data!;

describe('projects next', () => {
  it('stores the blocking projects as full dated slugs and marks the index', async () => {
    const { stdout, threw } = await run('next', ['set', CART, 'blocked'], { by: 'api, schema' });
    expect(threw).toBeUndefined();
    expect(parseJsonEnvelope(stdout).data).toMatchObject({
      slug: CART,
      next: 'blocked',
      nextReason: null,
      nextBlockedBy: [API, SCHEMA],
      dirtyMarkerTouched: true,
    });
    expect(await fs.readFile(readmeOf(CART), 'utf8')).toContain(
      `status: now\nnext: blocked\nnext_blocked_by:\n  - ${API}\n  - ${SCHEMA}\napps:`,
    );
  });

  it('clears', async () => {
    const before = await fs.readFile(readmeOf(API), 'utf8');
    await run('next', ['set', 'api', 'user'], { reason: 'Test it' });
    const { threw } = await run('next', ['clear', 'api']);
    expect(threw).toBeUndefined();
    expect(await fs.readFile(readmeOf(API), 'utf8')).toBe(before);
  });

  it.each([
    ['an unknown blocking project', 'nothing', 4],
    ['an ambiguous one', 'cart', 6],
    ['the project itself', CART, 3],
    ['the project itself by a roundabout path', `2026-05/../2026-05/${CART}`, 4],
    ['a path that is not a slug', `2026-05/./${API}`, 4],
  ])('refuses %s, with nothing written', async (_name, by, exitCode) => {
    const before = await fs.readFile(readmeOf(CART), 'utf8');
    const { threw } = await run('next', ['set', CART, 'blocked'], { by });
    expect(threw).toMatchObject({ exitCode });
    expect(await fs.readFile(readmeOf(CART), 'utf8')).toBe(before);
  });

  it('refuses words left over, without guessing which value they come from', async () => {
    const before = await fs.readFile(readmeOf(API), 'utf8');
    const { threw } = await run('next', ['set', 'api', 'user', 'old'], { reason: 'Pick' });
    expect(threw).toMatchObject({
      exitCode: 2,
      message: "Unexpected 'old': quote a value that contains spaces",
    });
    expect((await run('next', ['clear', 'api', 'now'])).threw).toMatchObject({
      exitCode: 2,
      message: "Unexpected 'now'",
    });
    expect(await fs.readFile(readmeOf(API), 'utf8')).toBe(before);
  });

  it.each(['', ' , '])('refuses an empty --by: "%s"', async (by) => {
    const { threw } = await run('next', ['set', CART, 'blocked'], { by, reason: 'x' });
    expect(threw).toMatchObject({ exitCode: 2 });
  });

  it('reports a wrong call as a usage error', async () => {
    for (const positional of [[], ['get', 'api'], ['set', 'api'], ['clear']]) {
      expect((await run('next', positional)).threw).toMatchObject({ exitCode: 2 });
    }
    expect((await run('next', ['clear', 'api'], { reason: 'x' })).threw).toBeInstanceOf(Error);
  });
});

describe('list and read', () => {
  beforeEach(async () => {
    await run('next', ['set', 'api', 'user'], { reason: 'Choose: A or B' });
    await run('next', ['set', CART, 'blocked'], { by: 'api,schema' });
  });

  it('filters on one or several values', async () => {
    expect((await list({ next: 'user' })).map((row) => row.slug)).toEqual([API]);
    expect((await list({ next: 'user,blocked' })).map((row) => row.slug)).toEqual([API, CART]);
    expect(await list({ next: 'working' })).toEqual([]);
  });

  it('gives the fields on every row, stated or not', async () => {
    const rows = new Map((await list({})).map((row) => [row.slug, row]));
    expect(rows.get(API)).toMatchObject({
      next: 'user',
      nextReason: 'Choose: A or B',
      nextBlockedBy: [],
      nextLifted: false,
    });
    expect(rows.get(SCHEMA)).toMatchObject({
      next: null,
      nextReason: null,
      nextBlockedBy: [],
      nextLifted: false,
    });
  });

  it('says when the block is lifted, in list and in read', async () => {
    const readLifted = async () =>
      parseJsonEnvelope<Row>((await run('read', [CART])).stdout).data!.nextLifted;

    await run('close', ['api']);
    expect((await list({ next: 'blocked' }))[0].nextLifted).toBe(false);
    expect(await readLifted()).toBe(false);
    const partly = await text('list', [], { next: 'blocked' });
    expect(partly).toContain(`\n  Next:   blocked\n  Blocked by: ${API} (done), ${SCHEMA}\n`);

    await run('close', ['schema']);
    expect((await list({ next: 'blocked' }))[0].nextLifted).toBe(true);
    expect(await readLifted()).toBe(true);
    for (const output of [
      await text('list', [], { next: 'blocked' }),
      await text('read', [CART]),
    ]) {
      expect(output).toContain('blocked (no longer: every blocking project is done)');
    }
  });

  it('shows a blocking project that does not exist, which still blocks', async () => {
    const readme = readmeOf(CART);
    const raw = await fs.readFile(readme, 'utf8');
    await fs.writeFile(readme, raw.replace(SCHEMA, '2026-01-01-gone'), 'utf8');
    await run('close', ['api']);
    expect((await list({ next: 'blocked' }))[0]).toMatchObject({
      nextBlockedBy: [API, '2026-01-01-gone'],
      nextLifted: false,
    });
    expect(await text('read', [CART])).toContain('2026-01-01-gone (not found)');
  });

  it('adds the reason to the plain list only with --next', async () => {
    expect(await text('list', [], { next: 'user' })).toContain(
      '\n  Next:   user — Choose: A or B\n',
    );
    expect(await text('list', [])).not.toContain('Choose');
  });

  it('follows a blocking project that is renamed', async () => {
    await run('rename', [SCHEMA, 'tables']);
    expect((await list({ next: 'blocked' }))[0].nextBlockedBy).toEqual([API, '2026-05-02-tables']);
  });
});
