import { createContext, For, type JSX, useContext } from 'solid-js';
import type { CatalogSetting, SettingsLine } from '@shared/settings-catalog';
import type { Theme } from '@shared/types';
import type { RawConfig, SettingsScope } from './data';
import type { SettingsDrafts } from './drafts';
import { splitMatches } from './find-lines';
import { scopeOf, valueInEffect } from './setting-values';

/** What every part of the Settings window shares. */
export interface SettingsWindow {
  drafts: SettingsDrafts;
  /** The text of the search. */
  query: () => string;
  /** While lines are searched or filtered, the groups are open and have no heading. */
  isFiltering: () => boolean;
  isGroupOpen: (groupId: string) => boolean;
  toggleGroup: (groupId: string) => void;
  /** Tell which file holds a line. */
  showPlace: (line: SettingsLine) => void;
  theme: () => Theme;
  previewTheme: (theme: Theme | null) => void;
  /** Switches the whole app, unsaved edits asked about first. */
  openConception: (path: string) => void;
}

export const SettingsWindowContext = createContext<SettingsWindow>();

export function useSettings(): SettingsWindow & {
  /** The content of a file, as edited. */
  configOf: (scope: SettingsScope) => RawConfig;
  /** The value that a setting has with the edits, its default included. */
  valueOf: (setting: CatalogSetting) => unknown;
} {
  const settings = useContext(SettingsWindowContext)!;
  const configOf = (scope: SettingsScope): RawConfig =>
    scope === 'global' ? settings.drafts.globalParsed() : settings.drafts.parsed();
  return {
    ...settings,
    configOf,
    valueOf: (setting) => valueInEffect(setting, configOf(scopeOf(setting))),
  };
}

/** A text with what the search matches in it. */
export function Marked(props: { text: string }): JSX.Element {
  const { query } = useSettings();
  return (
    <span>
      <For each={splitMatches(props.text, query())}>
        {(part) => (part.isMatch ? <mark>{part.text}</mark> : part.text)}
      </For>
    </span>
  );
}
