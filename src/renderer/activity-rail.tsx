import { createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { WorkingSurface } from '@shared/types';
import {
  AutomationsIcon,
  CodeIcon,
  DiagnosticsIcon,
  KnowledgeIcon,
  LogsIcon,
  ResourcesIcon,
  SettingsIcon,
  SkillsIcon,
} from './icons';

export type UtilityWindow = 'automations' | 'logs' | 'diagnostics' | 'settings';

interface RailItemDef<Key> {
  key: Key;
  label: string;
  icon: () => JSX.Element;
}

/** Toggles: each shows or hides its pane in the working slot. */
const PANE_ITEMS: RailItemDef<WorkingSurface>[] = [
  { key: 'code', label: 'Code (Ctrl+Shift+C)', icon: CodeIcon },
  { key: 'knowledge', label: 'Knowledge', icon: KnowledgeIcon },
  { key: 'resources', label: 'Resources', icon: ResourcesIcon },
  { key: 'skills', label: 'Skills', icon: SkillsIcon },
];

/** Launchers: each opens a full window, so none carries a pressed state. */
const WINDOW_ITEMS: RailItemDef<UtilityWindow>[] = [
  { key: 'automations', label: 'Automations', icon: AutomationsIcon },
  { key: 'logs', label: 'Logs', icon: LogsIcon },
  { key: 'diagnostics', label: 'Diagnostics', icon: DiagnosticsIcon },
  { key: 'settings', label: 'Settings', icon: SettingsIcon },
];

/** Pixels between a button and its tooltip. */
const TOOLTIP_GAP = 8;

interface RailTooltip {
  label: string;
  top: number;
  right: number;
}

export interface ActivityRailProps {
  /** The surface currently filling the working pane. */
  workingSurface: WorkingSurface | 'none';
  disabled: boolean;
  windowsDisabled: boolean;
  onToggleWorking: (next: WorkingSurface) => void;
  /** `opener` is the clicked button, where focus returns on close. */
  onOpenWindow: (next: UtilityWindow, opener: HTMLElement) => void;
  registerWindowButton: (key: UtilityWindow, button: HTMLElement) => void;
}

/** The bar on the right edge: working-pane toggles, then window launchers. */
export function ActivityRail(props: ActivityRailProps) {
  let rail!: HTMLElement;
  let tooltipOwner: HTMLElement | null = null;
  const [tooltip, setTooltip] = createSignal<RailTooltip | null>(null);

  // The bar scrolls, which would clip a tooltip inside it: the one tooltip is
  // portalled and follows its button instead.
  const showTooltip = (button: HTMLElement | null): void => {
    tooltipOwner = button;
    if (!button) {
      setTooltip(null);
      return;
    }
    const rect = button.getBoundingClientRect();
    setTooltip({
      label: button.title,
      top: rect.top + rect.height / 2,
      right: window.innerWidth - rect.left + TOOLTIP_GAP,
    });
  };
  const followOwner = (): void => showTooltip(tooltipOwner);
  const itemOf = (event: Event): HTMLElement | null =>
    (event.target as Element).closest<HTMLElement>('.rail-item');

  onMount(() => {
    const resizeObserver = new ResizeObserver(followOwner);
    resizeObserver.observe(rail);
    window.addEventListener('resize', followOwner);
    onCleanup(() => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', followOwner);
    });
  });

  return (
    <aside
      ref={rail}
      class="rail"
      aria-label="Activity rail"
      onMouseOver={(event) => showTooltip(itemOf(event))}
      onMouseLeave={() => showTooltip(null)}
      onFocusIn={(event) => {
        const item = itemOf(event);
        if (item?.matches(':focus-visible')) showTooltip(item);
      }}
      onFocusOut={() => showTooltip(null)}
      onScroll={followOwner}
    >
      <For each={PANE_ITEMS}>
        {(item) => (
          <button
            type="button"
            class="rail-item"
            classList={{ active: props.workingSurface === item.key }}
            aria-pressed={props.workingSurface === item.key}
            aria-label={item.label}
            title={item.label}
            disabled={props.disabled}
            onClick={() => props.onToggleWorking(item.key)}
          >
            <item.icon />
          </button>
        )}
      </For>
      <div class="rail-divider" />
      <For each={WINDOW_ITEMS}>
        {(item) => (
          <button
            ref={(button) => props.registerWindowButton(item.key, button)}
            type="button"
            class="rail-item"
            aria-label={item.label}
            title={item.label}
            disabled={props.windowsDisabled}
            onClick={(event) => props.onOpenWindow(item.key, event.currentTarget)}
          >
            <item.icon />
          </button>
        )}
      </For>
      <Show when={tooltip()}>
        {(current) => (
          <Portal>
            <div
              class="rail-tooltip"
              aria-hidden="true"
              style={{ top: `${current().top}px`, right: `${current().right}px` }}
            >
              {current().label}
            </div>
          </Portal>
        )}
      </Show>
    </aside>
  );
}
