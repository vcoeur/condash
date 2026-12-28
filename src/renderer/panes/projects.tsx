import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import type { ActionTemplate, KnownNextActor, Project, Step } from '@shared/types';
import './projects-pane.css';
import './app-pill.css';
import {
  COLLAPSED_BY_DEFAULT,
  EMPTY_PROJECT_FILTER,
  type Group,
  type ProjectFilter,
  PROJECT_SECTION_ORDER,
  applyProjectFilter,
  collectAppHandles,
  projectsTabGroups,
} from './projects-parts/data';
import { ProjectsFilterBar } from './projects-parts/filter-bar';
import type { ChangeStatus, OpenProject } from './projects-parts/card';
import { CardMenu, type CardMenuRequest } from './projects-parts/card-menu';
import { GroupBlock } from './projects-parts/cards';
import { buildFamilyIndex } from './projects-parts/tree';
import { starredSlugs } from '../star-store';
import { activeSession, linkedProjectsOf } from '../link-store';
import { usePaneScrollMemory } from './pane-scroll-memory';
import { ActionDropdownButton } from '../action-dropdown-button';
import { IconButton } from '../actions';
import { RefreshIcon } from '../icons';

/** Minimum trimmed query length before the README search runs — mirrors the
 * search modal's floor. */
const MIN_SEARCH_QUERY_LENGTH = 2;
/** Debounce between the last keystroke and the README-search IPC. */
const SEARCH_DEBOUNCE_MS = 150;

// Public API re-exports — kept here so existing consumers
// (`./panes/projects`) keep importing from the same module path.
export {
  applyStatus,
  applyStepMarker,
  groupByStatus,
  lastDate,
  nextMarker,
} from './projects-parts/data';
export type { Group } from './projects-parts/data';
export { KindGlyph, StepIcon } from './projects-parts/icons';

export function ProjectsView(props: {
  buckets: Map<string, Project[]>;
  openProject: OpenProject | null;
  onOpen: (project: Project) => void;
  onToggleStep: (project: Project, step: Step) => void;
  onChangeStatus: (path: string, newStatus: string) => void;
  onChooseNext: (project: Project, choice: KnownNextActor | null) => void;
  /** False while the pane is hidden; it stays mounted then. */
  onScreen: boolean;
  onWorkOn: (project: Project) => void;
  /** Flip the card's star. The starred state itself is read straight from the
   * star store by each Card; only the write is threaded, like every other card
   * action. */
  onToggleStar: (project: Project) => void;
  /** Bring a linked terminal tab to the front, in its pane. */
  onFocusTab: (sid: string) => void;
  projectActions: ActionTemplate[];
  onProjectAction: (project: Project, action: ActionTemplate) => void;
  flashToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
  /** Open the "New project" modal — the default row of the toolbar's `+ New`
   * dropdown. The dropdown is absent when this is not provided. */
  onNewProject?: () => void;
  newProjectActions?: ActionTemplate[];
  onNewProjectAction?: (action: ActionTemplate) => void;
  /** Refresh the project list. Rendered as a toolbar icon button. */
  onRefresh?: () => void;
}) {
  const scrollRef = usePaneScrollMemory('projects');

  // Filter bar state. Session-local on purpose: a filter is a lens on the
  // current session's attention, not tree state, and it must not survive a
  // restart the way the star set does. The README search runs in the main
  // process (`searchProjectReadmes`, over the in-memory search index) and
  // answers with the matched `Project.path`s; `matchedPaths` is null while no
  // query is in force so the other two predicates work without a round-trip.
  const [filter, setFilter] = createSignal<ProjectFilter>(EMPTY_PROJECT_FILTER);
  const [matchedPaths, setMatchedPaths] = createSignal<ReadonlySet<string> | null>(null);
  // Same floor as the search modal: one character matches too much of any
  // README to be a filter, and it would fire an IPC per keystroke.
  const searchQuery = createMemo(() => {
    const trimmed = filter().query.trim();
    return trimmed.length >= MIN_SEARCH_QUERY_LENGTH ? trimmed : '';
  });
  // Bumped on every project tree event so an active query is re-matched after
  // an item changes — the main process updates the search index before it
  // pushes the batched tree events, and the debounce below adds more slack.
  // Every `project` event counts (the watcher already folds an item's note and
  // local-file changes onto its README path, and the path's separator is
  // native, so no suffix test): a re-query is one in-memory pass. Deliberately
  // not `props.buckets`: those change on a star toggle and on unrelated tree
  // events too.
  const [readmeVersion, setReadmeVersion] = createSignal(0);
  onCleanup(
    window.condash.onTreeEvents((events) => {
      const projectTouched = events.some(
        (event) =>
          event.kind === 'project' || event.kind === 'projects-reload' || event.kind === 'unknown',
      );
      if (projectTouched) setReadmeVersion((n) => n + 1);
    }),
  );
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchSeq = 0;
  createEffect(() => {
    const query = searchQuery();
    void readmeVersion();
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    if (query === '') {
      searchSeq++;
      setMatchedPaths(null);
      return;
    }
    const seq = ++searchSeq;
    // Short debounce: typing must not fire an IPC per keystroke, but the pane
    // should still feel live — the search itself is an in-memory scan.
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      window.condash
        .searchProjectReadmes(query)
        .then((paths) => {
          // A stale answer (the query moved on, or was cleared) must not
          // overwrite the current one.
          if (seq === searchSeq) setMatchedPaths(new Set(paths));
        })
        .catch((error: unknown) => {
          // A failed search must not masquerade as "nothing matches": leave
          // the query un-applied (every card stays) and say why in the log.
          console.error('[projects] README search failed', error);
          if (seq === searchSeq) setMatchedPaths(null);
        });
    }, SEARCH_DEBOUNCE_MS);
  });
  onCleanup(() => {
    if (searchTimer !== undefined) clearTimeout(searchTimer);
  });
  // The query counts as an active filter only once it has an answer: between
  // the first keystroke and the debounced reply nothing is filtered yet, and
  // forcing every collapsed section open for that window would flash the whole
  // tree before snapping to the matches.
  const searchPending = createMemo(() => searchQuery() !== '' && matchedPaths() === null);
  const filterActive = createMemo(() => {
    const current = filter();
    return (
      current.status !== null ||
      current.starredOnly ||
      current.linkedOnly ||
      current.apps.length > 0 ||
      (searchQuery() !== '' && !searchPending())
    );
  });
  const appOptions = createMemo(() => collectAppHandles(props.buckets));
  // Slugs linked to the focused terminal tab — the Active-tab filter's input.
  // The mirror in the controller keeps `activeSession` current; with nothing
  // focused the set is empty, which the toggle's disabled state mirrors.
  const linkedToActive = createMemo<ReadonlySet<string>>(
    () =>
      new Set((activeSession() ? linkedProjectsOf(activeSession()!.sid) : []).map((p) => p.slug)),
  );
  const filteredBuckets = createMemo(() =>
    applyProjectFilter(props.buckets, filter(), starredSlugs(), matchedPaths(), linkedToActive()),
  );
  // Live counts for the segmented status switcher: how many items each
  // section holds once every OTHER predicate has been applied (star, apps,
  // linked-tab, README search) but the status pick itself is ignored — the
  // count answers "what would I see if I switched here", so it must not
  // collapse to 1 the moment a status is selected.
  const statusCounts = createMemo<Record<string, number>>(() => {
    const withoutStatus = applyProjectFilter(
      props.buckets,
      { ...filter(), status: null },
      starredSlugs(),
      matchedPaths(),
      linkedToActive(),
    );
    const counts: Record<string, number> = {};
    for (const status of PROJECT_SECTION_ORDER) {
      counts[status] = withoutStatus.get(status)?.length ?? 0;
    }
    const unknown = withoutStatus.get('?');
    if (unknown && unknown.length > 0) counts['?'] = unknown.length;
    return counts;
  });
  const statusTotals = createMemo<Record<string, number>>(() =>
    Object.fromEntries(Array.from(props.buckets, ([status, items]) => [status, items.length])),
  );
  const countItems = (buckets: Map<string, Project[]>): number => {
    let n = 0;
    for (const items of buckets.values()) n += items.length;
    return n;
  };
  const totalCount = createMemo(() => countItems(props.buckets));
  const matchCount = createMemo(() => countItems(filteredBuckets()));

  // Materialise the section groups once per bucket change, reusing the prior
  // Group object for any status whose membership is unchanged (R2). Runs on the
  // *filtered* buckets: with no filter active that is `props.buckets` itself,
  // identity included.
  const groups = createMemo<Group[]>((prev) => projectsTabGroups(filteredBuckets(), prev));
  // Families span sections and ignore the filter, so this reads every bucket.
  const family = createMemo(() => buildFamilyIndex(props.buckets));
  const matches = createMemo<ReadonlySet<Project> | null>(() =>
    filterActive() ? new Set([...filteredBuckets().values()].flat()) : null,
  );

  const [menuRequest, setMenuRequest] = createSignal<CardMenuRequest | null>(null);
  const projectAt = (path: string): Project | undefined => {
    for (const items of props.buckets.values()) {
      const found = items.find((project) => project.path === path);
      if (found) return found;
    }
    return undefined;
  };

  let stack: HTMLElement | undefined;
  const cardsIn = (container: HTMLElement | undefined): HTMLElement[] => [
    ...(container?.querySelectorAll<HTMLElement>('.row') ?? []),
  ];
  const cardOf = (path: string): HTMLElement | undefined =>
    cardsIn(stack).find((card) => card.dataset.path === path);
  /** Remembers where a card is. Asked later, gives that card, wherever it is drawn,
   *  else what took its place: the next card, the previous one, or the section. */
  const placeOf = (path: string): (() => HTMLElement | undefined) => {
    const section = cardOf(path)?.closest<HTMLElement>('.group-block');
    const paths = cardsIn(section ?? undefined).map((card) => card.dataset.path);
    const index = paths.indexOf(path);
    const nearest = [...paths.slice(index + 1), ...paths.slice(0, index).reverse()];
    return () => {
      const card = cardOf(path);
      if (card) return card;
      // The section of unknown statuses goes away with its last card.
      const left = section?.isConnected ? section : stack;
      const drawn = new Map(cardsIn(left).map((other) => [other.dataset.path, other]));
      const neighbour = nearest.find((other) => drawn.has(other));
      return drawn.get(neighbour) ?? left?.querySelector<HTMLElement>('.group-toggle') ?? undefined;
    };
  };
  // A card that changes place is moved or mounted again, and loses the focus. The
  // list gives it back whatever the cause, and never scrolls for it.
  let placeOfFocus: (() => HTMLElement | undefined) | undefined;
  createComputed(() => {
    groups();
    family();
    const focused = document.activeElement as HTMLElement;
    const card = cardsIn(stack).find((other) => other.contains(focused));
    const place = card && placeOf(card.dataset.path!);
    placeOfFocus = place && (() => (focused.isConnected ? focused : place()));
  });
  createEffect(() => {
    groups();
    family();
    if (document.activeElement === document.body) placeOfFocus?.()?.focus({ preventScroll: true });
  });
  const changeStatus: ChangeStatus = (path, status, { reveal }) => {
    const hadFocus = cardOf(path)?.contains(document.activeElement);
    const place = placeOf(path);
    props.onChangeStatus(path, status);
    const target = place();
    // `focus()` does not scroll to what already has the focus.
    if (reveal && hadFocus && target?.contains(document.activeElement)) {
      target.scrollIntoView({ block: 'nearest' });
    }
  };
  return (
    <div class="projects-pane" role="region" aria-label="Projects">
      <div class="projects-toolbar">
        <ProjectsFilterBar
          filter={filter()}
          active={filterActive()}
          appOptions={appOptions()}
          statusCounts={statusCounts()}
          statusTotals={statusTotals()}
          matchCount={matchCount()}
          totalCount={totalCount()}
          activeTabAvailable={activeSession() !== null}
          onChange={setFilter}
        />
        <Show when={props.onNewProject}>
          <ActionDropdownButton
            trigger={
              <>
                <span class="new-project-button-plus" aria-hidden="true">
                  +
                </span>
                <span class="new-project-button-label">New</span>
              </>
            }
            triggerTitle="New project / incident / document"
            defaultLabel="New project (modal)"
            items={props.newProjectActions ?? []}
            onItem={(idx) => {
              if (idx === -1) {
                props.onNewProject?.();
              } else {
                const action = props.newProjectActions?.[idx];
                if (action) props.onNewProjectAction?.(action);
              }
            }}
            class="new-project-button"
          />
        </Show>
        <Show when={props.onRefresh}>
          <IconButton
            variant="ghost"
            class="projects-toolbar-refresh"
            onClick={() => props.onRefresh?.()}
            title="Refresh projects"
            aria-label="Refresh projects"
          >
            <RefreshIcon />
          </IconButton>
        </Show>
      </div>
      <div class="projects-list">
        <div class="open-card-join" aria-hidden="true" />
        <div
          class="projects-stack"
          ref={(element) => {
            stack = element;
            scrollRef(element);
          }}
        >
          <Show when={filterActive() && matchCount() === 0}>
            <div class="projects-empty projects-filter-empty">
              No item matches the current filters.
            </div>
          </Show>
          {/* Keyed by status, not by Group: a change in a section updates it in
              place, and its other cards stay mounted. */}
          <For each={groups().map((group) => group.status)}>
            {(status, index) => (
              // Under an active filter every section stays in the DOM — an
              // empty one as its usual empty header, which is also the drop
              // lane a card drag needs to move a match to that status — and a
              // section with matches is forced open so they are visible even
              // in the collapsed-by-default `backlog` / `done`.
              <GroupBlock
                group={groups()[index()]}
                family={family()}
                collapsedByDefault={COLLAPSED_BY_DEFAULT.has(status)}
                forceOpen={filterActive()}
                openProject={props.openProject}
                onOpen={props.onOpen}
                onChangeStatus={changeStatus}
                onToggleStar={props.onToggleStar}
                onFocusTab={props.onFocusTab}
                onMenu={setMenuRequest}
                matches={matches()}
              />
            )}
          </For>
        </div>
      </div>
      <CardMenu
        request={menuRequest()}
        projectAt={projectAt}
        placeOf={placeOf}
        onScreen={props.onScreen}
        projectActions={props.projectActions}
        onWorkOn={props.onWorkOn}
        onProjectAction={props.onProjectAction}
        onChangeStatus={(path, status) => changeStatus(path, status, { reveal: true })}
        onChooseNext={props.onChooseNext}
        flashToast={props.flashToast}
      />
    </div>
  );
}
