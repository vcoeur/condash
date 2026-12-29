import { pickByDottedPath } from '@shared/dotted-path';
import { parseJson } from '@shared/parse-json';
import { SETTINGS_CATALOG } from '@shared/settings-catalog';
import type { RawConfig } from './data';

/** What Settings holds of a file it has read. */
export interface ReadyFile {
  status: 'ready';
  text: string;
  /** Without the nulls of the text: a null counts as absent, as Save writes it. */
  config: RawConfig;
}

/** What Settings knows of a file. Only a ready one is edited, merged or written: without its
 *  content, a draft would replace everything the file holds. */
export type FileState = { status: 'reading' } | ReadyFile | { status: 'unreadable'; error: string };

type Kind = 'a text' | 'a list' | 'an object';

/** The lists of the catalog, its colours, and the objects that its keys go through. An
 *  object comes before what it holds. */
const KIND_OF_SETTING: [path: string, kind: Kind][] = SETTINGS_CATALOG.flatMap(({ key, type }) => {
  const names = key.split('.');
  const objects = names.slice(1).map((_, index) => names.slice(0, index + 1).join('.'));
  const kinds: [string, Kind][] = objects.map((path) => [path, 'an object']);
  if (type === 'list') kinds.push([key, 'a list']);
  if (type === 'colour') kinds.push([key, 'a text']);
  return kinds;
});

/** What the lists hold, by the last name of their key; texts for the others. */
const KINDS_OF_ITEMS = new Map<string, Kind[]>([
  ['repositories', ['a text', 'an object']],
  ['submodules', ['a text', 'an object']],
  ['agents', ['an object']],
  ['projectActions', ['an object']],
  ['newProjectActions', ['an object']],
  ['retired_apps', ['an object']],
]);

/** What the items of any list hold, except their on/off values. */
const KIND_OF_FIELD: Record<string, Kind> = {
  id: 'a text',
  name: 'a text',
  handle: 'a text',
  path: 'a text',
  label: 'a text',
  section: 'a text',
  run: 'a text',
  force_stop: 'a text',
  install: 'a text',
  pinned_branch: 'a text',
  command: 'a text',
  template: 'a text',
  agent: 'a text',
  env: 'a list',
  aliases: 'a list',
  submodules: 'a list',
};

function kindOf(value: unknown): Kind | undefined {
  if (typeof value === 'string') return 'a text';
  if (Array.isArray(value)) return 'a list';
  return typeof value === 'object' ? 'an object' : undefined;
}

/** Check a value that is there, and the items of a list. The error quotes nothing of the
 *  file but the key. */
function checkKind(path: string, value: unknown, expected: Kind[]): void {
  if (value === undefined || value === null) return;
  const kind = kindOf(value);
  if (!kind || !expected.includes(kind)) {
    throw new Error(`“${path}” must be ${expected.join(' or ')}`);
  }
  if (!Array.isArray(value)) return;
  const kindsOfItems = KINDS_OF_ITEMS.get(path.split('.').at(-1)!) ?? ['a text'];
  value.forEach((item, index) => {
    const place = `${path}[${index}]`;
    checkKind(place, item, kindsOfItems);
    for (const [name, fieldKind] of Object.entries(KIND_OF_FIELD)) {
      checkKind(`${place}.${name}`, item?.[name], [fieldKind]);
    }
  });
}

function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((item) => item !== null).map(withoutNulls);
  if (typeof value !== 'object' || value === null) return value;
  const kept = Object.entries(value).filter(([, part]) => part !== null);
  return Object.fromEntries(kept.map(([key, part]) => [key, withoutNulls(part)]));
}

/** The state of a file that holds `text`; empty when there is no file yet. The rest of
 *  Settings relies on this check: a list or an object it reads is one, or is absent.
 *
 * @throws Error when the text is not a JSON object, or when a list or an object in it is
 *   something else. */
export function readyFile(text: string): ReadyFile {
  const config: unknown = text ? parseJson(text) : {};
  if (config === null || kindOf(config) !== 'an object') {
    throw new Error('it is not a JSON object');
  }
  for (const [path, kind] of KIND_OF_SETTING) {
    checkKind(path, pickByDottedPath(config, path), [kind]);
  }
  return { status: 'ready', text, config: withoutNulls(config) as RawConfig };
}
