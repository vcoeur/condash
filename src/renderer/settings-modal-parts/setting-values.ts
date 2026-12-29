import { SCOPE_OF } from '@shared/config-scope';
import { pickByDottedPath } from '@shared/dotted-path';
import type { CatalogSetting, SettingsLine } from '@shared/settings-catalog';
import { type RawConfig, type SettingsScope, stableEqual } from './data';

/** The content of the two files, as saved or as edited. */
export type SettingsTrees = Record<SettingsScope, RawConfig>;

/** The file that owns a setting or a line, by its key. */
export const scopeOf = ({ key }: { key: string }): SettingsScope => SCOPE_OF[key.split('.')[0]];

const isEmpty = (value: unknown): boolean =>
  value === null || value === '' || (Array.isArray(value) && value.length === 0);

/** The value of a setting in its file, or undefined. An empty text or list counts as none. */
export function ownValue({ key }: CatalogSetting, config: RawConfig): unknown {
  const value = pickByDottedPath(config, key);
  return isEmpty(value) ? undefined : value;
}

/** The value that condash uses, or undefined when the default is computed or there is none. */
export function valueInEffect(setting: CatalogSetting, config: RawConfig): unknown {
  const { default: fallback } = setting;
  const hasFixedDefault = fallback !== null && !Object.hasOwn(Object(fallback), 'computed');
  return ownValue(setting, config) ?? (hasFixedDefault ? fallback : undefined);
}

/** Whether a line has a value other than its default. One that Save does not write never has:
 *  "Use default" could not put it back. */
export const isChangedFromDefault = (line: SettingsLine, config: RawConfig): boolean =>
  line.settings.some((setting) => {
    if (setting.isReadOnly || setting.isAppliedAtOnce) return false;
    const value = ownValue(setting, config);
    return value !== undefined && !stableEqual(value, setting.default);
  });

/** A value as the window writes it. Without one, the default, told as such. */
export function describeValue(setting: CatalogSetting, value: unknown): string {
  if (value === undefined) {
    const fallback = valueInEffect(setting, {});
    if (fallback === undefined) return setting.default === null ? 'empty' : 'the default';
    return `${describeValue(setting, fallback)} (default)`;
  }
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'string')) return value.join(', ') || 'empty';
    return `${value.length} item${value.length === 1 ? '' : 's'}`;
  }
  return setting.choices?.find((choice) => choice.value === value)?.label ?? String(value);
}

type Tree = Record<string, unknown>;

/** Copies of the objects on the path: a memo that holds one must see the change. */
function withValue(tree: Tree, [name, ...rest]: string[], value: unknown): Tree {
  const isLeaf = rest.length === 0;
  const next = isLeaf ? value : withValue((tree[name] ?? {}) as Tree, rest, value);
  const isGone = next === undefined || (!isLeaf && Object.keys(next as Tree).length === 0);
  if (!isGone) return { ...tree, [name]: next };
  const { [name]: _removed, ...others } = tree;
  return others;
}

/** Set a value in a draft. Without a value, the key goes, and the objects it leaves empty. */
export function setValue(draft: RawConfig, key: string, value: unknown): void {
  const [topKey] = key.split('.');
  const changed = withValue(draft as Tree, key.split('.'), value);
  if (topKey in changed) (draft as Tree)[topKey] = changed[topKey];
  else delete (draft as Tree)[topKey];
}

/** "Use default": the keys go from the file, so that a later default applies. */
export const removeValues = (draft: RawConfig, line: SettingsLine): void =>
  line.settings.forEach(({ key }) => setValue(draft, key, undefined));
