/** Unit tests for the question asked at the start when settings.json cannot be used. */
import type { MessageBoxOptions } from 'electron';
import { mkdtempSync, promises as fs, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { canStart } from './settings-start';

const folder = vi.hoisted(() => ({ path: '' }));
vi.mock('./user-data-dir', () => ({ userDataDir: () => folder.path }));

const BROKEN = '{ "agents": "sk-fake-key" oops';
let settingsFile: string;
let asked: MessageBoxOptions[];

/** Answer each question with the next button, after what happens during the question. */
const answering = (...answers: (string | [string, () => Promise<unknown>])[]) => {
  return async (question: MessageBoxOptions): Promise<number> => {
    asked.push(question);
    const [button, meanwhile] = [answers.shift() ?? 'none left'].flat() as [
      string,
      (() => Promise<unknown>)?,
    ];
    await meanwhile?.();
    expect(question.buttons).toContain(button);
    return question.buttons!.indexOf(button);
  };
};
const DEFAULTS = 'Start with the defaults';
const files = (): Promise<string[]> => fs.readdir(folder.path);

beforeEach(() => {
  folder.path = mkdtempSync(join(tmpdir(), 'condash-start-'));
  settingsFile = join(folder.path, 'settings.json');
  asked = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.chmod(folder.path, 0o700);
  rmSync(folder.path, { recursive: true, force: true });
});

it('asks nothing for a good file, and for none', async () => {
  expect(await canStart(answering())).toBe(true);
  expect(await files()).toEqual([]);
  await fs.writeFile(settingsFile, '{}');
  expect(await canStart(answering())).toBe(true);
  expect(await fs.readFile(settingsFile, 'utf8')).toBe('{}');
});

it.each([
  ['with a JSON mistake', BROKEN, 'The file is broken: invalid JSON'],
  ['empty', '', 'The file is broken: the file is empty.'],
  ['that holds a list', '[]', 'The file is broken: it is not a JSON object.'],
])('Quit leaves a file %s as it is', async (_name, content, problem) => {
  await fs.writeFile(settingsFile, content);
  expect(await canStart(answering('Quit'))).toBe(false);
  expect(await files()).toEqual(['settings.json']);
  expect(await fs.readFile(settingsFile, 'utf8')).toBe(content);
  expect(asked).toHaveLength(1);
  expect(asked[0].detail).toContain(settingsFile);
  expect(asked[0].detail).toContain(problem);
  expect(JSON.stringify(asked)).not.toContain('sk-fake');
  // Escape and Enter are the answer that changes nothing.
  expect(asked[0].buttons![asked[0].cancelId!]).toBe('Quit');
  expect(asked[0].buttons![asked[0].defaultId!]).toBe('Quit');
});

it('the defaults keep the file under the name that the question gives', async () => {
  await fs.writeFile(settingsFile, BROKEN);
  expect(await canStart(answering(DEFAULTS))).toBe(true);
  const [kept, ...others] = await files();
  expect(others).toEqual([]);
  expect(asked[0].detail).toContain(kept);
  expect(await fs.readFile(join(folder.path, kept), 'utf8')).toBe(BROKEN);
});

it('a file repaired during the question is not moved', async () => {
  await fs.writeFile(settingsFile, BROKEN);
  const repair = () => fs.writeFile(settingsFile, '{"theme":"dark"}');
  expect(await canStart(answering([DEFAULTS, repair]))).toBe(true);
  expect(await files()).toEqual(['settings.json']);
  expect(await fs.readFile(settingsFile, 'utf8')).toBe('{"theme":"dark"}');
});

it('a file that cannot be read can be kept, too', async () => {
  await fs.writeFile(settingsFile, '{}');
  await fs.chmod(settingsFile, 0o000);
  expect(await canStart(answering(DEFAULTS))).toBe(true);
  expect(asked[0].detail).toContain('cannot be read: you do not have permission to read it.');
  expect(await files()).toEqual([expect.stringMatching(/^settings\.json\.corrupt-\d+$/)]);
});

it('offers no defaults when the file can neither be read nor renamed', async () => {
  await fs.writeFile(settingsFile, '{}');
  await fs.chmod(settingsFile, 0o000);
  await fs.chmod(folder.path, 0o500);
  const repair = async (): Promise<void> => {
    await fs.chmod(settingsFile, 0o600);
  };
  expect(await canStart(answering('Try again', ['Try again', repair]))).toBe(true);
  expect(asked).toHaveLength(2);
  expect(asked[0].buttons).toEqual(['Try again', 'Quit']);
  expect(asked[0].detail).toContain('It cannot be renamed either');
  expect(await files()).toEqual(['settings.json']);
});

it('a rename that is refused is said, and the app does not start on it', async () => {
  await fs.writeFile(settingsFile, BROKEN);
  vi.spyOn(fs, 'rename').mockRejectedValue(new Error('refused'));
  expect(await canStart(answering(DEFAULTS, 'Quit'))).toBe(false);
  expect(asked[1].buttons).toEqual(['Try again', 'Quit']);
  expect(await fs.readFile(settingsFile, 'utf8')).toBe(BROKEN);
});
