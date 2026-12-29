import { For } from 'solid-js';
import type { JSX } from 'solid-js';
import { type CardMinWidthPrefs, DEFAULT_CARD_MIN_WIDTH } from '@shared/types';
import { useSettings } from '../settings-context';

const PANES: Record<keyof CardMinWidthPrefs, string> = {
  code: 'Code',
  knowledge: 'Knowledge',
  resources: 'Resource',
  skills: 'Skill',
  deliverables: 'Deliverable',
};

/** Renders five fake cards, one per pane, sized to the current
 *  min-width values so the user sees the relative scale before saving. */
export function CardDensityPreview(): JSX.Element {
  const { configOf } = useSettings();
  return (
    <div class="settings-density-preview" aria-hidden="true">
      <For each={Object.entries(PANES) as [keyof CardMinWidthPrefs, string][]}>
        {([pane, name]) => {
          const px = (): number =>
            configOf('global').cardMinWidth?.[pane] ?? DEFAULT_CARD_MIN_WIDTH[pane];
          // Visual is half-scale so 5 cards at default 300 px all fit
          // inside the modal viewport; the on-card label still shows the
          // real px value so the relative-size intent is unambiguous.
          return (
            <div
              class="settings-density-preview-card"
              style={{ width: `${Math.round(px() / 2)}px` }}
            >
              <span class="settings-density-preview-label">{name}</span>
              <span class="settings-density-preview-width">{px()}px</span>
            </div>
          );
        }}
      </For>
    </div>
  );
}
