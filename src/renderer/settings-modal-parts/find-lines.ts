import { SETTINGS_LINES, type SettingsLine } from '@shared/settings-catalog';
import { SECTIONS, type SettingsScope } from './data';
import { isChangedFromDefault, scopeOf, type SettingsTrees, valueInEffect } from './setting-values';
import type { UnsavedChange } from './unsaved-changes';

interface LineFilter {
  query: string;
  /** One file only. */
  scope?: SettingsScope;
  isChangedOnly?: boolean;
}

const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

const hasEveryWord = (text: string, words: string[]): boolean =>
  words.every((word) => text.toLowerCase().includes(word));

/** The texts of a value. The names of its fields and its on/off values would match too much. */
function textOf(value: unknown): string {
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).map(textOf).join(' ');
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function searchedText(line: SettingsLine, trees: SettingsTrees): string {
  const section = SECTIONS.find(({ id }) => id === line.section)?.label;
  const settings = line.settings.flatMap((setting) => [
    setting.name,
    setting.key,
    setting.searchWords,
    textOf(valueInEffect(setting, trees[scopeOf(setting)])),
    textOf(setting.choices),
  ]);
  return [line.name, line.description, line.group, section, ...settings].join(' ');
}

/** The lines to show, those whose name is the closest to the search first. A line whose
 *  feature is off is found too. One that is not saved stays among the changed ones: it would
 *  vanish under the pointer on "Use default". */
export function findLines(
  { query, scope, isChangedOnly }: LineFilter,
  drafts: SettingsTrees,
  unsaved: readonly UnsavedChange[],
): SettingsLine[] {
  const words = wordsOf(query);
  const distanceOf = ({ name }: SettingsLine): number => {
    if (name.toLowerCase().startsWith(words.join(' '))) return 0;
    return hasEveryWord(name, words) ? 1 : 2;
  };
  return SETTINGS_LINES.filter(
    (line) =>
      (!scope || scopeOf(line) === scope) &&
      (!isChangedOnly ||
        isChangedFromDefault(line, drafts[scopeOf(line)]) ||
        unsaved.some((change) => change.line.key === line.key)) &&
      hasEveryWord(searchedText(line, drafts), words),
  ).sort((left, right) => distanceOf(left) - distanceOf(right));
}

/** How many lines each section has. */
export function countBySection(
  lines: readonly SettingsLine[],
): Partial<Record<SettingsLine['section'], number>> {
  const counts: Partial<Record<SettingsLine['section'], number>> = {};
  for (const { section } of lines) counts[section] = (counts[section] ?? 0) + 1;
  return counts;
}

/** A text cut where it matches the search, for the highlight. */
export function splitMatches(text: string, query: string): { text: string; isMatch: boolean }[] {
  const words = wordsOf(query);
  if (words.length === 0) return [{ text, isMatch: false }];
  // The longest first: the first one that fits is taken.
  const pattern = words
    .sort((left, right) => right.length - left.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  return text
    .split(new RegExp(`(${pattern})`, 'i'))
    .map((part, index) => ({ text: part, isMatch: index % 2 === 1 }))
    .filter((part) => part.text);
}
