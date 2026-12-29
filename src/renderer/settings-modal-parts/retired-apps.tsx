import { For, type JSX, Show } from 'solid-js';
import type { SettingsLine } from '@shared/settings-catalog';
import { Marked, useSettings } from './settings-context';

interface RetiredApp {
  handle: string;
  aliases?: string[];
}

/** The names that only a command changes. */
export function RetiredApps(props: { line: SettingsLine }): JSX.Element {
  const { valueOf } = useSettings();
  const apps = (): RetiredApp[] => valueOf(props.line.settings[0]) as RetiredApp[];
  return (
    <Show when={apps().length > 0} fallback={<p class="settings-empty">None</p>}>
      <ul class="settings-items settings-retired">
        <For each={apps()}>
          {({ handle, aliases = [] }) => (
            <li>
              <code>
                <Marked text={`#${handle}`} />
              </code>
              <Show when={aliases.length > 0}>
                <small>
                  also <Marked text={aliases.join(', ')} />
                </small>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
