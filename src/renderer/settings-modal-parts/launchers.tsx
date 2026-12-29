import { For, type JSX, Show } from 'solid-js';
import type { SettingsLine } from '@shared/settings-catalog';
import type { ActionTemplate, Agent } from '@shared/types';
import { ItemBox, ItemField, ItemList } from './item-list';
import { useSettings } from './settings-context';
import { fieldIdOf } from './unsaved-changes';

const LAUNCHER_FIELDS = [
  { name: 'label', label: 'Label', placeholder: 'My launcher' },
  { name: 'id', label: 'Id', placeholder: 'my-launcher' },
  { name: 'command', label: 'Command', placeholder: 'my-command' },
] as const;

export function Launchers(props: { line: SettingsLine }): JSX.Element {
  const { drafts, valueOf } = useSettings();
  const [setting] = props.line.settings;
  const isIdMissing = ({ id, label, command }: Agent): boolean =>
    !id.trim() && Boolean(label.trim() || command.trim());
  return (
    <ItemList
      items={() => valueOf(setting) as Agent[]}
      onChange={(agents) => drafts.changeValue(setting, agents)}
      summaryOf={(agent) => ({
        name: agent.label,
        code: agent.id,
        command: agent.command,
        mark: agent.favorite ? '★ favourite' : undefined,
        problem: isIdMissing(agent) ? 'an id is required' : undefined,
      })}
      additions={[
        { label: 'Add launcher', makeItem: (): Agent => ({ id: '', label: '', command: '' }) },
      ]}
    >
      {({ item, key, change }) => (
        <>
          <For each={LAUNCHER_FIELDS}>
            {({ name, label, placeholder }) => (
              <ItemField
                id={`${fieldIdOf(setting)}.${key}.${name}`}
                label={label}
                placeholder={placeholder}
                problem={
                  name === 'id' && isIdMissing(item()) ? 'Id — required to launch' : undefined
                }
                value={() => item()[name]}
                save={(text) => change({ ...item(), [name]: text })}
              />
            )}
          </For>
          <div class="settings-item-boxes">
            <ItemBox
              isChecked={item().favorite}
              onChange={(favorite) => void change({ ...item(), favorite })}
            >
              Favourite — shown directly in the new-tab menu
            </ItemBox>
            <ItemBox
              isChecked={item().promptFlags}
              onChange={(promptFlags) => void change({ ...item(), promptFlags })}
            >
              Seed prompt via flags — the command takes <code>--prompt</code>
            </ItemBox>
          </div>
        </>
      )}
    </ItemList>
  );
}

const ACTION_FIELDS = [
  { name: 'label', label: 'Label', placeholder: 'Review' },
  { name: 'template', label: 'Template', placeholder: 'review {slug}' },
  { name: 'agent', label: 'Agent', placeholder: 'Id of a launcher; empty for the current tab' },
] as const;

/** The actions of a menu. Those of a project can also link their tab to it; a new project
 *  does not exist yet when its action starts. */
export function MenuActions(props: { line: SettingsLine }): JSX.Element {
  const { drafts, valueOf } = useSettings();
  const [setting] = props.line.settings;
  const canLink = setting.key === 'terminal.projectActions';
  return (
    <ItemList
      items={() => valueOf(setting) as ActionTemplate[]}
      onChange={(actions) => drafts.changeValue(setting, actions)}
      summaryOf={({ label, template, agent }) => ({ name: label, code: template, command: agent })}
      additions={[
        { label: 'Add action', makeItem: (): ActionTemplate => ({ label: '', template: '' }) },
      ]}
    >
      {({ item, key, change }) => (
        <>
          <For each={ACTION_FIELDS}>
            {({ name, label, placeholder }) => (
              <ItemField
                id={`${fieldIdOf(setting)}.${key}.${name}`}
                label={label}
                placeholder={placeholder}
                value={() => item()[name]}
                save={(text) => change({ ...item(), [name]: text })}
              />
            )}
          </For>
          <div class="settings-item-boxes">
            <ItemBox
              isChecked={item().submit}
              onChange={(submit) => void change({ ...item(), submit })}
            >
              Submit — press Enter after pasting
            </ItemBox>
            <Show when={canLink}>
              <ItemBox
                isChecked={item().link}
                onChange={(link) => void change({ ...item(), link })}
              >
                Link tab — link the tab to the project
              </ItemBox>
            </Show>
          </div>
        </>
      )}
    </ItemList>
  );
}
