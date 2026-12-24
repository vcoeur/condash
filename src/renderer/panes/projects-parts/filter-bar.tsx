import { For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { appColorClass, appPillText } from '@shared/app-color';
import { Button, IconButton } from '../../actions';
import { createDropdownMenu } from '../../dropdown-menu';
import { ChevronDownIcon, IconClose, TerminalIcon } from '../../icons';
import { AppsIcon, SearchIcon, StarIcon } from './icons';
import { EMPTY_PROJECT_FILTER, PROJECT_SECTION_ORDER, UNKNOWN, type ProjectFilter } from './data';

/**
 * Filter + search bar at the top of the Projects pane: the segmented status
 * switcher (with live per-status counts), a starred-only toggle, an active-tab
 * toggle, an apps multiselect, the match count, and a README-content search
 * field that is compact until focused. Purely presentational — the
 * filter value is owned by ProjectsView, which also runs the search, decides
 * when the filter counts as active (`active`: a typed query only once its
 * answer is in), and applies the predicates (`applyProjectFilter` in
 * data.ts). Every control writes back through `onChange` with a fresh filter
 * object. Buttons are the shared action vocabulary (`actions.css`), so the
 * bar restyles with every other toolbar.
 *
 * A narrow pane hides labels and counts with `display: none`, which also drops
 * them from the accessible name — so every control that carries one names
 * itself with an `aria-label`.
 */
export function ProjectsFilterBar(props: {
  filter: ProjectFilter;
  /** Whether the pane is currently filtering on this value — drives the
   *  "N of M · Clear filters" tail, so the bar and the pane cannot disagree. */
  active: boolean;
  /** Every app handle the current project list mentions, sorted — the
   *  multiselect's option list. */
  appOptions: string[];
  /** Items per status after every other predicate — the segmented
   *  switcher's live counts. */
  statusCounts: Record<string, number>;
  /** Items per status with no filter at all: what the switcher lists, and the
   *  widest each count can get. */
  statusTotals: Record<string, number>;
  /** Cards left after filtering, shown next to the clear button while a
   *  filter is active so an empty result reads as "0 of N", not as a bug. */
  matchCount: number;
  totalCount: number;
  /** True while a terminal tab is focused — enables the Active-tab filter.
   *  Linking never spawns a tab, so without a focused one the toggle is
   *  disabled with a hint. */
  activeTabAvailable: boolean;
  onChange: (next: ProjectFilter) => void;
}) {
  let searchInput!: HTMLInputElement;
  const appsMenu = createDropdownMenu({ align: 'left' });
  const patch = (partial: Partial<ProjectFilter>): void =>
    props.onChange({ ...props.filter, ...partial });
  const toggleApp = (handle: string): void => {
    const current = props.filter.apps;
    patch({
      apps: current.includes(handle) ? current.filter((a) => a !== handle) : [...current, handle],
    });
  };
  const totalOf = (status: string): number => props.statusTotals[status] ?? 0;
  const statuses = (): string[] => {
    const known = [...PROJECT_SECTION_ORDER];
    return totalOf(UNKNOWN) > 0 ? [...known, UNKNOWN] : known;
  };
  const countOf = (status: string): number => props.statusCounts[status] ?? 0;
  const allCount = (): number => statuses().reduce((sum, status) => sum + countOf(status), 0);
  const matchText = (): string => `${props.matchCount} of ${props.totalCount}`;
  return (
    <div class="projects-filter" role="search" aria-label="Filter projects">
      {/* Segmented status switcher — All + one segment per status, each with
          its dot and live count. */}
      <div class="projects-filter-status" role="group" aria-label="Filter by status">
        <button
          type="button"
          class="projects-filter-status-option"
          classList={{ 'status-selected': props.filter.status === null }}
          aria-pressed={props.filter.status === null}
          aria-label={`All ${allCount()}`}
          title={`Show every status (${allCount()})`}
          onClick={() => patch({ status: null })}
        >
          <span>All</span>
          <span class="projects-filter-status-count" data-widest={props.totalCount}>
            {allCount()}
          </span>
        </button>
        <For each={statuses()}>
          {(status) => (
            <button
              type="button"
              class="projects-filter-status-option"
              classList={{ 'status-selected': props.filter.status === status }}
              aria-pressed={props.filter.status === status}
              aria-label={`${status} ${countOf(status)}`}
              title={`Show ${status} only (${countOf(status)})`}
              data-status={status}
              onClick={() => patch({ status })}
            >
              <span class="projects-filter-status-dot" aria-hidden="true" />
              <span classList={{ 'projects-filter-label': status !== UNKNOWN }}>{status}</span>
              <span class="projects-filter-status-count" data-widest={totalOf(status)}>
                {countOf(status)}
              </span>
            </button>
          )}
        </For>
      </div>

      <div class="projects-filter-toggles">
        <Button
          size="sm"
          class="projects-filter-starred"
          classList={{ 'btn--active': props.filter.starredOnly }}
          aria-pressed={props.filter.starredOnly}
          aria-label="Starred"
          title={
            props.filter.starredOnly ? 'Showing starred items only' : 'Show starred items only'
          }
          onClick={() => patch({ starredOnly: !props.filter.starredOnly })}
        >
          <StarIcon filled={props.filter.starredOnly} />
          <span class="projects-filter-label">Starred</span>
        </Button>

        <Button
          size="sm"
          class="projects-filter-active-tab"
          classList={{ 'btn--active': props.filter.linkedOnly }}
          aria-pressed={props.filter.linkedOnly}
          aria-label="Active tab"
          disabled={!props.activeTabAvailable}
          title={
            props.activeTabAvailable
              ? props.filter.linkedOnly
                ? 'Showing projects linked to the focused tab only'
                : 'Show projects linked to the focused tab only'
              : 'Open a terminal tab first, then filter by it'
          }
          onClick={() => patch({ linkedOnly: !props.filter.linkedOnly })}
        >
          <TerminalIcon />
          <span class="projects-filter-label">Active tab</span>
        </Button>

        <Button
          size="sm"
          class="projects-filter-apps"
          classList={{ 'btn--active': props.filter.apps.length > 0 }}
          aria-haspopup="true"
          aria-expanded={appsMenu.isOpen()}
          aria-label={props.filter.apps.length > 0 ? `Apps ${props.filter.apps.length}` : 'Apps'}
          title="Filter by app"
          ref={appsMenu.setTrigger}
          onClick={(event) => appsMenu.toggle(event)}
        >
          <span class="projects-filter-apps-icon" aria-hidden="true">
            <AppsIcon />
          </span>
          <span class="projects-filter-apps-label">Apps</span>
          <Show when={props.filter.apps.length > 0}>
            <span class="projects-filter-chip-count">{props.filter.apps.length}</span>
          </Show>
          <span class="projects-filter-chip-caret" aria-hidden="true">
            <ChevronDownIcon />
          </span>
        </Button>
      </div>
      <Show when={appsMenu.isOpen() && appsMenu.anchor()}>
        <Portal>
          <div
            ref={appsMenu.setMenu}
            class="projects-filter-apps-menu portal"
            role="group"
            aria-label="Filter by app"
            style={{
              position: 'fixed',
              top: `${appsMenu.anchor()!.top}px`,
              left: `${appsMenu.anchor()!.left}px`,
              'z-index': '1000',
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <Show
              when={props.appOptions.length > 0}
              fallback={<div class="projects-filter-apps-empty">No apps on any item</div>}
            >
              <For each={props.appOptions}>
                {(handle) => (
                  <label class="projects-filter-apps-option">
                    <input
                      type="checkbox"
                      checked={props.filter.apps.includes(handle)}
                      onChange={() => toggleApp(handle)}
                    />
                    <span class={`app-pill ${appColorClass(handle)}`}>{appPillText(handle)}</span>
                  </label>
                )}
              </For>
            </Show>
            <Show when={props.filter.apps.length > 0}>
              <Button
                variant="ghost"
                size="sm"
                class="projects-filter-apps-clear"
                onClick={() => patch({ apps: [] })}
              >
                Clear apps
              </Button>
            </Show>
          </div>
        </Portal>
      </Show>

      <span class="projects-filter-announcement" aria-live="polite">
        {props.active ? matchText() : ''}
      </span>
      {/* Always mounted, hidden while no filter is on: its room is reserved, so
          the open search field does not jump when the first match count lands. */}
      <span
        class="projects-filter-count"
        classList={{ 'projects-filter-idle': !props.active }}
        aria-hidden="true"
        data-widest={`${props.totalCount} of ${props.totalCount}`}
      >
        {matchText()}
      </span>
      <Button
        variant="ghost"
        size="sm"
        class="projects-filter-reset"
        classList={{ 'projects-filter-idle': !props.active }}
        title={`Clear filters (showing ${matchText()})`}
        aria-label="Clear filters"
        onClick={() => props.onChange(EMPTY_PROJECT_FILTER)}
      >
        <IconClose />
        <span class="projects-filter-label">Clear filters</span>
      </Button>

      {/* The slot always holds all the free space and the field grows inside it,
          so focusing the search never moves another control. */}
      <div class="projects-filter-search">
        <label class="projects-filter-search-field">
          <span class="projects-filter-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={searchInput}
            type="text"
            class="projects-filter-input"
            placeholder="Search"
            title="Search project READMEs"
            aria-label="Search project READMEs"
            value={props.filter.query}
            onInput={(event) => patch({ query: event.currentTarget.value })}
            onKeyDown={(event) => {
              // Esc clears the field (and only the field) instead of bubbling
              // to whatever modal-level Esc handler is listening.
              if (event.key === 'Escape' && props.filter.query !== '') {
                event.preventDefault();
                event.stopPropagation();
                patch({ query: '' });
              }
            }}
          />
          <Show when={props.filter.query !== ''}>
            <IconButton
              variant="ghost"
              size="sm"
              class="projects-filter-clear-query"
              title="Clear search"
              aria-label="Clear search"
              onClick={() => {
                patch({ query: '' });
                // This button is gone now; the field closes unless it has the focus.
                searchInput.focus();
              }}
            >
              <IconClose />
            </IconButton>
          </Show>
        </label>
      </div>
    </div>
  );
}
