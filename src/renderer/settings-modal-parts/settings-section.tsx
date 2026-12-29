import { type Component, createMemo, For, type JSX, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { SettingsLine } from '@shared/settings-catalog';
import { Caret } from '../icons';
import { CommitNow } from './commit-now';
import { type Section, SECTIONS } from './data';
import { CardDensityPreview } from './fields/card-density';
import { UiFontsPreview } from './fields/ui-fonts';
import { SettingLine } from './setting-line';
import { isChangedFromDefault, scopeOf } from './setting-values';
import { Marked, useSettings } from './settings-context';

/** What shows the settings of a group together, above them. */
const PREVIEWS: Record<string, Component> = {
  'Interface fonts': UiFontsPreview,
  'Card sizes': CardDensityPreview,
};

interface FoundLines {
  /** Every line, in the order to show them. */
  lines: () => readonly SettingsLine[];
  isFound: (line: SettingsLine) => boolean;
}

/** The groups of a section by name; those of no group come first, under an empty name. */
export const groupIdOf = ({ section, group }: SettingsLine): string => `${section}.${group ?? ''}`;

function SettingsGroup(props: FoundLines & { id: string; name: string }): JSX.Element {
  const { configOf, isFiltering, isGroupOpen, toggleGroup } = useSettings();
  const lines = createMemo(() => props.lines().filter((line) => groupIdOf(line) === props.id));
  const isOpen = (): boolean => !props.name || isFiltering() || isGroupOpen(props.id);
  const count = (): string => {
    const total = lines().length;
    const changed = lines().filter((line) =>
      isChangedFromDefault(line, configOf(scopeOf(line))),
    ).length;
    return `${total} setting${total === 1 ? '' : 's'}${changed ? `, ${changed} changed` : ''}`;
  };
  return (
    <div
      class="settings-group"
      classList={{ 'settings-group--named': props.name !== '' && !isFiltering() }}
      hidden={!lines().some(props.isFound)}
      data-group={props.id}
    >
      <Show when={props.name && !isFiltering()}>
        <h3>
          <button
            type="button"
            class="settings-group-head"
            aria-expanded={isOpen()}
            onClick={() => toggleGroup(props.id)}
          >
            <Caret expanded={isOpen()} />
            {props.name}
            <small>{count()}</small>
          </button>
        </h3>
      </Show>
      {/* Hidden, never unmounted: a text being typed stays in its field. */}
      <div class="settings-group-lines" hidden={!isOpen()}>
        <Show when={PREVIEWS[props.name] && !isFiltering()}>
          <Dynamic component={PREVIEWS[props.name]} />
        </Show>
        <For each={lines()}>
          {(line) => <SettingLine line={line} isFound={props.isFound(line)} />}
        </For>
      </div>
    </div>
  );
}

/** A section, out of reach until its file is read. */
export function SettingsSection(props: FoundLines & { id: Section }): JSX.Element {
  const { drafts } = useSettings();
  const meta = SECTIONS.find(({ id }) => id === props.id)!;
  const lines = createMemo(() => props.lines().filter(({ section }) => section === props.id));
  const groupIds = createMemo(() => [...new Set(lines().map(groupIdOf))]);
  // The recent conceptions have a store of their own.
  const isReady = (): boolean =>
    props.id === 'recents' || drafts.fileOf(meta.scope).status === 'ready';
  return (
    <section
      id={`settings-section-${props.id}`}
      class="settings-section"
      aria-labelledby={`settings-title-${props.id}`}
      data-scope={meta.scope}
      inert={!isReady()}
      hidden={!lines().some(props.isFound)}
    >
      <header class="settings-section-head">
        <h2 id={`settings-title-${props.id}`}>
          <Marked text={meta.label} />
        </h2>
        <p>{meta.description}</p>
      </header>
      <For each={groupIds()}>
        {(id) => (
          <SettingsGroup
            id={id}
            name={id.slice(props.id.length + 1)}
            lines={lines}
            isFound={props.isFound}
          />
        )}
      </For>
      <Show when={props.id === 'auto-sync'}>
        <CommitNow />
      </Show>
    </section>
  );
}
