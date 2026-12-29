import type { JSX } from 'solid-js';
import type { SettingsLine } from '@shared/settings-catalog';
import { useSettings } from '../settings-context';
import { SettingInput } from './bound';

/** The command of a program, and its name in the menu, which means nothing without it. */
export function OpenWithFields(props: { line: SettingsLine }): JSX.Element {
  const { drafts, valueOf } = useSettings();
  const [command, name] = props.line.settings;
  return (
    <div class="settings-open-with">
      <SettingInput
        setting={command}
        parse={(text) => {
          if (!text.trim()) drafts.changeValue(name, undefined);
          return text.trim();
        }}
      />
      <SettingInput
        setting={name}
        attributes={{
          placeholder: 'Name in the menu',
          // Not disabled: Tab goes there from the command, before that one is staged.
          readOnly: valueOf(command) === undefined,
          title: valueOf(command) === undefined ? 'Type the command first' : undefined,
        }}
      />
    </div>
  );
}
