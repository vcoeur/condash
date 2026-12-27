import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseHeader } from '../shared/header';
import { changeNext, clearNext, setNext } from './mutate';

const SLUG = '2026-05-01-cart';
const API = '2026-04-01-api';
const SCHEMA = '2026-04-02-schema';

let root: string;
let readme: string;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'condash-next-'));
  await fs.mkdir(join(root, SLUG));
  readme = join(root, SLUG, 'README.md');
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const write = (content: string): Promise<void> => fs.writeFile(readme, content, 'utf8');
const read = (): Promise<string> => fs.readFile(readme, 'utf8');

const PLAIN = `---
date: 2026-05-01   # a comment
kind: project
status: now
apps:
  - shop
custom:   'kept   as is'
---

# Cart

next: a line of the body
`;
const withNext = (lines: string): string => PLAIN.replace('status: now\n', `status: now\n${lines}`);

describe('setNext', () => {
  it('adds the fields after status and changes no other line', async () => {
    await write(PLAIN);
    await setNext(readme, 'blocked', 'Two parts', [API, SCHEMA]);
    expect(await read()).toBe(
      withNext(
        `next: blocked\nnext_reason: "Two parts"\nnext_blocked_by:\n  - ${API}\n  - ${SCHEMA}\n`,
      ),
    );
  });

  it('replaces the three together', async () => {
    await write(PLAIN);
    await setNext(readme, 'blocked', 'Two parts', [API, SCHEMA]);
    await setNext(readme, 'blocked', null, [SCHEMA, SCHEMA]);
    expect(await read()).toBe(withNext(`next: blocked\nnext_blocked_by:\n  - ${SCHEMA}\n`));
    await setNext(readme, 'agent', null, []);
    expect(await read()).toBe(withNext('next: agent\n'));
  });

  it.each([
    ['a list at the margin', `next: blocked\nnext_blocked_by:\n- ${API}\n- ${SCHEMA}\n`],
    ['a list on one line', `next_blocked_by: [${API},\n  ${SCHEMA}]\nnext: blocked\n`],
    ['a folded reason', 'next_reason: >\n  Several\n  lines\nnext: user\n'],
    ['values of the wrong type', 'next: [user]\nnext_reason: {a: b}\n'],
  ])('replaces fields written by hand: %s', async (_name, lines) => {
    await write(withNext(lines));
    await setNext(readme, 'working', null, []);
    expect(await read()).toBe(withNext('next: working\n'));
  });

  it.each([
    'Choose: A or B',
    'See #12 # not a comment',
    `"double" and 'single' and \\ and \ttab`,
    'Décider où, dès l’été — déjà prêt',
    '- [x] {a: b} & *c | > %',
    'null',
    '42',
  ])('writes a reason that reads back the same: %s', async (reason) => {
    await write(PLAIN);
    await setNext(readme, 'user', ` ${reason} `, []);
    const header = parseHeader(await read());
    expect(header.nextReason).toBe(reason);
    expect(header).toMatchObject({ status: 'now', apps: ['shop'] });
  });

  it('keeps CRLF line ends, a BOM and a header without status', async () => {
    const crlf = `\uFEFF${PLAIN.replace('status: now\n', '')}`.replaceAll('\n', '\r\n');
    await write(crlf);
    await setNext(readme, 'user', 'Test it', []);
    expect(await read()).toBe(
      crlf.replace("as is'\r\n", `as is'\r\nnext: user\r\nnext_reason: "Test it"\r\n`),
    );
    await clearNext(readme);
    expect(await read()).toBe(crlf);
  });

  it('keeps the line ends of a file that mixes them', async () => {
    await write(PLAIN.replace('kind: project\n', 'kind: project\r\n'));
    await setNext(readme, 'agent', null, []);
    expect(await read()).toBe(
      withNext('next: agent\n').replace('kind: project\n', 'kind: project\r\n'),
    );
  });

  const refusals: [string, string, string, string | null, string[]][] = [
    ['an unknown value', PLAIN, 'reviewer', 'x', []],
    ['a reason of two lines', PLAIN, 'user', 'one\ntwo', []],
    ['a reason with a Unicode line separator', PLAIN, 'user', 'one\u2028two', []],
    ['user without a reason', PLAIN, 'user', '  ', []],
    ['blocked without a reason or a project', PLAIN, 'blocked', null, []],
    ['a blocking project in another state', PLAIN, 'agent', null, [API]],
    ['a project that blocks itself', PLAIN, 'blocked', null, [SLUG]],
    ['a done project', PLAIN.replace('status: now', 'status: done'), 'agent', null, []],
    ['a bold-prose header', '# Cart\n\n**Status**: now\n\n## Goal\n', 'agent', null, []],
    ['a header that never ends', '---\nstatus: now\n\n# Cart\n', 'agent', null, []],
    ['invalid YAML', PLAIN.replace('kind: project', 'kind: a: b'), 'agent', null, []],
    [
      'a blank line inside the list',
      withNext(`next: blocked\nnext_blocked_by:\n  - ${API}\n\n  - ${SCHEMA}\n`),
      'agent',
      null,
      [],
    ],
    [
      'a comment inside the list',
      withNext(`next_blocked_by:\n# why\n  - ${API}\n`),
      'agent',
      null,
      [],
    ],
  ];
  it.each(refusals)(
    'refuses %s and leaves the file as it was',
    async (_n, raw, value, reason, by) => {
      await write(raw);
      await expect(setNext(readme, value, reason, by)).rejects.toMatchObject({ exitCode: 3 });
      expect(await read()).toBe(raw);
    },
  );

  it('says that the YAML is invalid only when it is', async () => {
    const invalid = PLAIN.replace('kind: project', 'kind: a: b');
    const blankLine = withNext(`next_blocked_by:\n  - ${API}\n\n  - ${SCHEMA}\n`);
    const comment = withNext(`next_blocked_by:\n# why\n  - ${API}\n`);
    for (const change of [() => setNext(readme, 'agent', null, []), () => clearNext(readme)]) {
      await write(invalid);
      await expect(change()).rejects.toThrow('YAML of the header is invalid');
      for (const layout of [blankLine, comment]) {
        await write(layout);
        const error = await change().catch((err: Error) => err);
        expect(String(error)).toContain('layout');
        expect(String(error)).not.toContain('YAML');
        expect(await read()).toBe(layout);
      }
    }
  });

  it('names the command that converts an old header', async () => {
    await write('# Cart\n\n**Status**: now\n');
    await expect(setNext(readme, 'agent', null, [])).rejects.toThrow(
      'condash projects rewrite-headers',
    );
  });
});

describe('changeNext', () => {
  const NOTHING = { next: null, nextReason: null, nextBlockedBy: [] };
  const AGENT = { ...NOTHING, next: 'agent' };

  beforeEach(async () => {
    const dir = join(root, 'projects', '2026-04', API);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(join(dir, 'README.md'), '# API\n', 'utf8');
  });

  it('writes over what the user had seen, and says what it wrote', async () => {
    await write(PLAIN);
    const blocked = { next: 'blocked', nextReason: ' Two parts ', nextBlockedBy: [API] };
    const fields = { ...blocked, nextReason: 'Two parts' };
    expect(await changeNext(root, readme, blocked, NOTHING)).toEqual({ outcome: 'saved', fields });
    expect(parseHeader(await read())).toMatchObject(fields);
    expect(await changeNext(root, readme, NOTHING, fields)).toEqual({
      outcome: 'saved',
      fields: NOTHING,
    });
    expect(await read()).toBe(PLAIN);
  });

  it.each([
    ['another state', 'next: working\n', { ...NOTHING, next: 'working' }],
    ['another reason', 'next: agent\nnext_reason: "New"\n', { ...AGENT, nextReason: 'New' }],
    [
      'another project',
      `next: agent\nnext_blocked_by:\n  - ${API}\n`,
      { ...AGENT, nextBlockedBy: [API] },
    ],
  ])('writes nothing over %s', async (_name, lines, current) => {
    await write(withNext(lines));
    for (const fields of [NOTHING, { ...NOTHING, next: 'user', nextReason: 'Mine' }]) {
      expect(await changeNext(root, readme, fields, AGENT)).toEqual({
        outcome: 'changed',
        current,
      });
      expect(await read()).toBe(withNext(lines));
    }
  });

  it('refuses a state on a project done meanwhile, but still clears it', async () => {
    const done = withNext('').replace('status: now', 'status: done');
    await write(done);
    expect(await changeNext(root, readme, { ...NOTHING, next: 'working' }, AGENT)).toEqual({
      outcome: 'refused',
      message: 'The project is done: nothing moves it next',
    });
    expect(await read()).toBe(done);
    expect(await changeNext(root, readme, NOTHING, AGENT)).toEqual({
      outcome: 'changed',
      current: NOTHING,
    });
  });

  it.each([
    ['next_reason', 'next: user\nnext_reason: [A, or B]\n', { ...NOTHING, next: 'user' }],
    ['next_blocked_by', `next: agent\nnext_blocked_by: {a: b}\n`, AGENT],
  ])('refuses to replace a %s of the wrong type', async (field, lines, seen) => {
    await write(withNext(lines));
    for (const fields of [NOTHING, { ...NOTHING, next: 'working' }]) {
      expect(await changeNext(root, readme, fields, seen)).toEqual({
        outcome: 'refused',
        message: `The README has a value that condash cannot read in \`${field}\`: correct it by hand`,
      });
      expect(await read()).toBe(withNext(lines));
    }
  });

  it('compares after the writes that came before it', async () => {
    await write(PLAIN);
    const [first, second] = await Promise.all([
      changeNext(root, readme, AGENT, NOTHING),
      changeNext(root, readme, { ...NOTHING, next: 'working' }, NOTHING),
    ]);
    expect(first.outcome).toBe('saved');
    expect(second).toEqual({ outcome: 'changed', current: AGENT });
    expect(await read()).toBe(withNext('next: agent\n'));
  });

  it.each([
    [
      'a blocking project that does not exist',
      { next: 'blocked', nextBlockedBy: [SCHEMA] },
      SCHEMA,
    ],
    ['what the writer refuses', { next: 'user' }, 'needs a reason'],
  ])('gives the message for %s', async (_name, fields, message) => {
    await write(PLAIN);
    expect(await changeNext(root, readme, { ...NOTHING, ...fields }, NOTHING)).toEqual({
      outcome: 'refused',
      message: expect.stringContaining(message),
    });
    expect(await read()).toBe(PLAIN);
  });
});

describe('clearNext', () => {
  it('removes the three, on a done project too', async () => {
    const lines = `next: blocked\nnext_reason: "x"\nnext_blocked_by:\n  - ${API}\n`;
    for (const status of ['now', 'done']) {
      await write(withNext(lines).replace('status: now', `status: ${status}`));
      await clearNext(readme);
      expect(await read()).toBe(PLAIN.replace('status: now', `status: ${status}`));
    }
  });

  it('changes nothing when there is nothing to remove', async () => {
    await write(PLAIN);
    await clearNext(readme);
    expect(await read()).toBe(PLAIN);
  });
});
