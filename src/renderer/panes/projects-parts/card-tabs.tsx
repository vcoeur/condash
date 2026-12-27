import { createSignal, For, Show } from 'solid-js';
import { TerminalIcon } from '../../icons';
import { activeSession } from '../../link-store';

/** More than three labels cannot be read on the narrowest pane. */
const TABS_ON_ONE_LINE = 3;

/** The terminal tabs a card is linked to: each one brings its tab to the front. */
export function CardTabs(props: {
  tabs: { sid: string; label: string }[];
  onFocusTab: (sid: string) => void;
}) {
  const [allShown, setAllShown] = createSignal(false);
  const isFocused = (sid: string): boolean => activeSession()?.sid === sid;
  // By sid, so that a renamed tab keeps its button, and the focus on it.
  const shownSids = (): string[] =>
    (allShown() ? props.tabs : props.tabs.slice(0, TABS_ON_ONE_LINE)).map((tab) => tab.sid);
  const labelOf = (sid: string): string => props.tabs.find((tab) => tab.sid === sid)?.label ?? '';
  const rest = () => props.tabs.slice(TABS_ON_ONE_LINE);
  const hidesFocused = (): boolean => !allShown() && rest().some((tab) => isFocused(tab.sid));
  const moreLabel = (): string =>
    allShown()
      ? 'Show fewer linked tabs'
      : `Show ${rest().length} more linked tab${rest().length === 1 ? '' : 's'}${hidesFocused() ? ', the focused one among them' : ''}`;
  return (
    <div class="card-tabs" classList={{ open: allShown() }}>
      <For each={shownSids()}>
        {(sid) => (
          <button
            type="button"
            class="card-tab"
            classList={{ focused: isFocused(sid) }}
            aria-current={isFocused(sid) ? 'true' : undefined}
            title={`Focus ${labelOf(sid)}`}
            onClick={() => props.onFocusTab(sid)}
          >
            <TerminalIcon />
            <span class="card-tab-label">{labelOf(sid)}</span>
          </button>
        )}
      </For>
      <Show when={rest().length > 0}>
        <button
          type="button"
          class="card-tab card-tabs-more"
          classList={{ focused: hidesFocused() }}
          aria-expanded={allShown()}
          title={moreLabel()}
          aria-label={moreLabel()}
          onClick={() => setAllShown(!allShown())}
        >
          {allShown() ? 'less' : `+${rest().length}`}
        </button>
      </Show>
    </div>
  );
}
