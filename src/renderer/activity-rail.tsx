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
  SkillsIcon,
} from './icons';

interface RailItemDef {
  key: WorkingSurface;
  title: string;
  shortcut?: string;
  icon: () => JSX.Element;
}

/** What the conception holds, then what runs on it. */
const RAIL_ITEMS: RailItemDef[] = [
  { key: 'code', title: 'Code', shortcut: 'Ctrl+Shift+C', icon: CodeIcon },
  { key: 'knowledge', title: 'Knowledge', icon: KnowledgeIcon },
  { key: 'resources', title: 'Resources', icon: ResourcesIcon },
  { key: 'skills', title: 'Skills', icon: SkillsIcon },
  { key: 'automations', title: 'Automations', icon: AutomationsIcon },
  { key: 'logs', title: 'Logs', icon: LogsIcon },
  { key: 'diagnostics', title: 'Diagnostics', icon: DiagnosticsIcon },
];

const labelOf = (item: RailItemDef): string =>
  item.shortcut ? `${item.title} (${item.shortcut})` : item.title;

/** A pane's name, as its button in the bar gives it. */
export function paneTitle(surface: WorkingSurface): string {
  return RAIL_ITEMS.find((item) => item.key === surface)!.title;
}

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
  /** A pane or conception change is waiting: clicks do nothing until it ends. */
  busy: boolean;
  onToggleWorking: (next: WorkingSurface) => void;
}

/** The bar on the right edge: one toggle per surface of the working pane. */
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

  const renderItem = (item: RailItemDef): JSX.Element => (
    <button
      type="button"
      class="rail-item"
      classList={{ active: props.workingSurface === item.key }}
      aria-pressed={props.workingSurface === item.key}
      aria-label={labelOf(item)}
      title={labelOf(item)}
      disabled={props.disabled}
      // Not `disabled`: that would take the focus off the button just used.
      aria-disabled={props.busy}
      onClick={() => props.onToggleWorking(item.key)}
    >
      <item.icon />
    </button>
  );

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
      <For each={RAIL_ITEMS}>{renderItem}</For>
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
