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

/** Without case nor accents, so that `editeur` finds `Éditeur`. */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const wordsOf = (query: string): string[] => fold(query).split(/\s+/).filter(Boolean);

const hasEveryWord = (text: string, words: string[]): boolean =>
  words.every((word) => fold(text).includes(word));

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
  const texts = [line.name, line.description, line.details, line.group, section];
  return [...texts, ...settings].join(' ');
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
    if (fold(name).startsWith(words.join(' '))) return 0;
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
  let folded = '';
  // Where each folded character starts in the text: an accent may be a character of its own.
  const starts: number[] = [];
  let position = 0;
  for (const character of text) {
    const letters = fold(character);
    folded += letters;
    starts.push(...Array<number>(letters.length).fill(position));
    position += character.length;
  }
  const cutAt = (index: number): number => starts[index] ?? text.length;

  const parts: { text: string; isMatch: boolean }[] = [];
  let end = 0;
  for (const match of folded.matchAll(new RegExp(pattern, 'g'))) {
    const start = cutAt(match.index);
    parts.push({ text: text.slice(end, start), isMatch: false });
    end = cutAt(match.index + match[0].length);
    parts.push({ text: text.slice(start, end), isMatch: true });
  }
  parts.push({ text: text.slice(end), isMatch: false });
  return parts.filter((part) => part.text);
}
