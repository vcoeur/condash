import { For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { Theme } from '@shared/types';
import { SYSTEM_PAIR, THEME_PRESETS, themeLabel, themePreset } from '@shared/themes';
import { createDropdownMenu } from './dropdown-menu';
import './theme-menu.css';

const GROUPS = [
  { label: 'Light', presets: THEME_PRESETS.filter((preset) => preset.kind === 'light') },
  { label: 'Dark', presets: THEME_PRESETS.filter((preset) => preset.kind === 'dark') },
];

/** A theme's colours as equal stripes. System shows the grounds of its two themes. */
function sampleOf(theme: Theme): string {
  const colours = themePreset(theme)?.swatch ?? [
    themePreset(SYSTEM_PAIR.light)!.swatch[0],
    themePreset(SYSTEM_PAIR.dark)!.swatch[0],
  ];
  const width = 100 / colours.length;
  const stripes = colours.map(
    (colour, index) => `${colour} ${index * width}% ${(index + 1) * width}%`,
  );
  return `linear-gradient(90deg, ${stripes.join(', ')})`;
}

/** The theme button of the top bar and its menu. A choice applies and is saved at once. */
export function ThemeMenu(props: {
  theme: Theme;
  isDark: boolean;
  onChoose: (theme: Theme) => void;
}) {
  const menu = createDropdownMenu();

  const Entry = (entry: { theme: Theme }) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={props.theme === entry.theme}
      class="action-dropdown-menu-item"
      onClick={() => {
        menu.close();
        props.onChoose(entry.theme);
      }}
    >
      <span
        class="theme-menu-sample"
        aria-hidden="true"
        style={{ background: sampleOf(entry.theme) }}
      />
      <span class="action-dropdown-menu-label">{themeLabel(entry.theme)}</span>
      <Show when={props.theme === entry.theme}>
        <span class="theme-menu-check" aria-hidden="true">
          ✓
        </span>
      </Show>
    </button>
  );

  return (
    <>
      <button
        type="button"
        ref={menu.setTrigger}
        class="status-bar-action icon-only"
        title={`Theme: ${themeLabel(props.theme)}`}
        aria-label="Theme"
        aria-haspopup="menu"
        aria-expanded={menu.isOpen()}
        onClick={menu.toggle}
      >
        {props.isDark ? '☀' : '☾'}
      </button>
      <Show when={menu.isOpen() && menu.anchor()}>
        <Portal>
          <div
            ref={menu.setMenu}
            class="action-dropdown-menu theme-menu"
            role="menu"
            aria-label="Theme"
            style={{ top: `${menu.anchor()!.top}px`, left: `${menu.anchor()!.left}px` }}
          >
            <Entry theme="system" />
            <For each={GROUPS}>
              {(group) => (
                <div class="theme-menu-group" role="group" aria-label={group.label}>
                  <div class="action-dropdown-menu-divider" />
                  <span class="theme-menu-heading" aria-hidden="true">
                    {group.label}
                  </span>
                  <For each={group.presets}>{(preset) => <Entry theme={preset.id} />}</For>
                </div>
              )}
            </For>
          </div>
        </Portal>
      </Show>
    </>
  );
}
