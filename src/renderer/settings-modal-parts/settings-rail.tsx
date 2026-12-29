import { createResource, For, type JSX, Show } from 'solid-js';
import { Button } from '../actions';
import { SCOPE_FILE, SCOPE_LABEL, SCOPE_MARK, SCOPE_ORDER, type Section, SECTIONS } from './data';
import type { SettingsScope } from './data';
import { useSettings } from './settings-context';

/** The folder of a file, with the home folder written as `~`. */
const shortFolderOf = (path: string): string =>
  path.replace(/[^/\\]+$/, '').replace(/^(\/home|\/Users)\/[^/]+/, '~');

/** The sections, by file, and the two files themselves. */
export function SettingsRail(props: {
  current: Section;
  /** How many lines are found in each section. */
  counts: Partial<Record<Section, number>>;
  onSelect: (section: Section) => void;
  openFile: (scope: SettingsScope) => void;
}): JSX.Element {
  const { drafts, isFiltering } = useSettings();
  const [machineFile] = createResource(() => window.condash.getSettingsPath());
  const placeOf = (scope: SettingsScope): string =>
    scope === 'global' ? shortFolderOf(machineFile() ?? '') : SCOPE_FILE.conception;
  const isUnsaved = (section: Section): boolean =>
    drafts.unsavedChanges().some(({ line }) => line.section === section);
  return (
    <nav class="settings-rail" aria-label="Settings sections">
      <For each={SCOPE_ORDER}>
        {(scope) => (
          <div class="settings-rail-group" data-scope={scope}>
            <p class="settings-rail-group-head">
              {SCOPE_MARK[scope]} {SCOPE_LABEL[scope]}
              <small title={scope === 'global' ? machineFile() : undefined}>{placeOf(scope)}</small>
            </p>
            <ul class="settings-rail-list">
              <For each={SECTIONS.filter((section) => section.scope === scope)}>
                {({ id, label }) => (
                  <li>
                    <button
                      type="button"
                      class="settings-rail-item"
                      classList={{ active: props.current === id }}
                      aria-current={props.current === id ? 'true' : undefined}
                      disabled={!props.counts[id]}
                      onClick={() => props.onSelect(id)}
                    >
                      <span class="settings-rail-item-label">{label}</span>
                      <Show when={isUnsaved(id)}>
                        <span
                          class="settings-rail-item-pip"
                          title="Unsaved changes"
                          role="img"
                          aria-label="Unsaved changes"
                        >
                          ●
                        </span>
                      </Show>
                      <Show when={isFiltering()}>
                        <span class="settings-rail-item-count">{props.counts[id]}</span>
                      </Show>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </div>
        )}
      </For>
      <div class="settings-rail-actions">
        <For each={SCOPE_ORDER}>
          {(scope) => (
            <Button
              type="button"
              size="sm"
              onClick={() => props.openFile(scope)}
              title={`Open ${SCOPE_FILE[scope]} with the program of the system`}
            >
              Open {scope === 'global' ? 'machine' : 'conception'} file
            </Button>
          )}
        </For>
      </div>
    </nav>
  );
}
