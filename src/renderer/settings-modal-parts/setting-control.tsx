import type { Component, JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { SettingsLine } from '@shared/settings-catalog';
import type { Theme } from '@shared/types';
import {
  ChoiceField,
  LinesField,
  MemorySizeField,
  NumberField,
  type SettingFieldProps,
  SettingInput,
  Switch,
} from './fields/bound';
import { TerminalColors } from './fields/color';
import { OpenWithFields } from './fields/open-with';
import { ShortcutField } from './fields/shortcut';
import { ThemePicker } from './fields/theme';
import { UiFontFields } from './fields/ui-fonts';
import { Launchers, MenuActions } from './launchers';
import { PerfRecordingSwitch } from './perf-recording';
import { RecentConceptions } from './recent-conceptions';
import { Repositories } from './repositories';
import { RetiredApps } from './retired-apps';
import { useSettings } from './settings-context';

function SwitchField(props: SettingFieldProps): JSX.Element {
  const { drafts, valueOf } = useSettings();
  return (
    <Switch
      id={props.id}
      isOn={valueOf(props.setting) === true}
      isDisabled={props.isDisabled}
      onChange={(isOn) => drafts.changeValue(props.setting, isOn)}
    />
  );
}

/** The field of a setting that is alone on its line, by its type. */
const FIELDS: Record<SettingsLine['settings'][number]['type'], Component<SettingFieldProps>> = {
  switch: SwitchField,
  number: NumberField,
  text: SettingInput,
  path: SettingInput,
  colour: SettingInput,
  'memory-size': MemorySizeField,
  choice: ChoiceField,
  shortcut: ShortcutField,
  list: LinesField,
};

function ThemeField(props: { line: SettingsLine }): JSX.Element {
  const { drafts, theme, previewTheme } = useSettings();
  return (
    <ThemePicker
      current={theme()}
      onChange={(next: Theme) => drafts.changeValue(props.line.settings[0], next)}
      onPreview={previewTheme}
    />
  );
}

interface LineControl {
  component: Component<{ line: SettingsLine; id: string }>;
  /** Drawn under the texts of the line, over its whole width. */
  isWide?: boolean;
}

/** The lines that need more than the field of a type. */
const LINE_CONTROLS: Record<string, LineControl> = {
  theme: { component: ThemeField, isWide: true },
  'terminal.xterm.colors': { component: TerminalColors },
  'terminal.projectActions': { component: MenuActions, isWide: true },
  'terminal.newProjectActions': { component: MenuActions, isWide: true },
  'terminal.perf.enabled': { component: PerfRecordingSwitch },
  agents: { component: Launchers, isWide: true },
  recentConceptionPaths: { component: RecentConceptions, isWide: true },
  repositories: { component: Repositories, isWide: true },
  retired_apps: { component: RetiredApps, isWide: true },
};

function controlOf(line: SettingsLine): LineControl | undefined {
  if (line.key.startsWith('uiFonts.')) return { component: UiFontFields, isWide: true };
  if (line.key.startsWith('open_with.')) return { component: OpenWithFields };
  return LINE_CONTROLS[line.key];
}

export const isWideLine = (line: SettingsLine): boolean => controlOf(line)?.isWide === true;

/** Whether the name of a line is the label of one field. The others name their own. */
export const hasOneField = (line: SettingsLine): boolean =>
  !controlOf(line) || line.key === 'terminal.perf.enabled';

/** What changes the value of a line. */
export function SettingControl(props: {
  line: SettingsLine;
  id: string;
  isDisabled: boolean;
}): JSX.Element {
  const control = controlOf(props.line);
  if (control) return <Dynamic component={control.component} line={props.line} id={props.id} />;
  const [setting] = props.line.settings;
  return (
    <Dynamic
      component={FIELDS[setting.type]}
      setting={setting}
      id={props.id}
      isDisabled={props.isDisabled}
    />
  );
}
