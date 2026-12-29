import { pickByDottedPath } from '@shared/dotted-path';
import { type CatalogSetting, SETTINGS_LINES, type SettingsLine } from '@shared/settings-catalog';
import { buildSavePayload, type RawConfig, type SettingsScope, stableEqual } from './data';
import { findWrongItem } from './item-problems';
import { ownValue, scopeOf, setValue, type SettingsTrees } from './setting-values';

/** A line of Settings that is not saved yet. */
export interface UnsavedChange {
  line: SettingsLine;
  /** Tells its file. */
  scope: SettingsScope;
  /** The settings of the line that differ. */
  values: ChangedValue[];
}

interface ChangedValue {
  setting: CatalogSetting;
  /** Undefined for a value that is not in the file. */
  before: unknown;
  /** The text itself while it is being typed or is wrong. */
  after: unknown;
  /** What is wrong with a typed text or with an item of a list, which holds back Save. */
  problem?: string;
}

/** The texts that are typed and not staged, by the id of their field. */
type TypedTexts = Record<string, { text: string; problem?: string; isUnreadable?: boolean }>;

/** The id to give `bindText` for the field of a setting. In a list, the key of the row and
 *  the name of the field follow, after dots. */
export const fieldIdOf = (setting: CatalogSetting): string => `${scopeOf(setting)}.${setting.key}`;

/** Whether a field belongs to a line. */
export const isFieldOf = (line: SettingsLine, fieldId: string): boolean =>
  line.settings.some((setting) => `${fieldId}.`.startsWith(`${fieldIdOf(setting)}.`));

function changeOf(
  setting: CatalogSetting,
  saved: RawConfig,
  draft: RawConfig,
  typed: TypedTexts,
): ChangedValue | undefined {
  const before = ownValue(setting, saved);
  const staged = ownValue(setting, draft);
  const fieldId = fieldIdOf(setting);
  if (typed[fieldId]) {
    const { text, problem, isUnreadable } = typed[fieldId];
    // The browser does not give the text of a number field that holds none.
    if (isUnreadable) return { setting, before, after: 'not a number', problem };
    const isSavedText = !problem && text === String(before ?? '');
    return isSavedText ? undefined : { setting, before, after: text || undefined, problem };
  }
  const inRows = Object.keys(typed).filter((id) => id.startsWith(`${fieldId}.`));
  if (inRows.length === 0 && stableEqual(before, staged)) return undefined;
  return { setting, before, after: staged, problem: findWrongItem(setting.key, staged)?.problem };
}

/** What Save would write, and what it would refuse, in the order of the window. */
export function findUnsavedChanges(
  saved: SettingsTrees,
  drafts: SettingsTrees,
  typed: TypedTexts,
): UnsavedChange[] {
  // As they are written: a repository with a name only is the same in its two forms.
  const written = (trees: SettingsTrees): SettingsTrees => ({
    global: buildSavePayload(trees.global),
    conception: buildSavePayload(trees.conception),
  });
  const [before, after] = [written(saved), written(drafts)];
  return SETTINGS_LINES.map((line) => {
    const scope = scopeOf(line);
    const values = line.settings.flatMap(
      (setting) => changeOf(setting, before[scope], after[scope], typed) ?? [],
    );
    return { line, scope, values };
  }).filter(({ values }) => values.length > 0);
}

/** The place, in its list, of the item to show for a change: a wrong one, else one that was
 *  edited or added, else one that moved, else the last one. */
export function changedItemOf({ values }: UnsavedChange): number | undefined {
  const [{ setting, before, after }] = values;
  if (!Array.isArray(after)) return undefined;
  const saved = (before ?? []) as unknown[];
  const isNew = (item: unknown): boolean => !saved.some((other) => stableEqual(other, item));
  const places = [
    findWrongItem(setting.key, after)?.index ?? -1,
    after.findIndex(isNew),
    after.findIndex((item, index) => !stableEqual(item, saved[index])),
  ];
  return places.find((place) => place >= 0) ?? after.length - 1;
}

/** Give a line of a draft its saved values back. */
export function restoreSaved(draft: RawConfig, saved: RawConfig, line: SettingsLine): void {
  // Copies: the draft shares nothing with what the file holds.
  line.settings.forEach(({ key }) =>
    setValue(draft, key, structuredClone(pickByDottedPath(saved, key))),
  );
}
