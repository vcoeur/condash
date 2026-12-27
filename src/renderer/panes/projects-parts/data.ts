import type { KnownNextActor, NextFields, Project, Step, StepMarker } from '@shared/types';
import { KNOWN_NEXT_ACTORS, KNOWN_STATUSES } from '@shared/types';
import { countSteps, isBlockLifted } from '@shared/projects';
import { appHandle } from '@shared/app-color';

/** Click-toggle cycle for the in-card step button. Skips `!` (blocked) on
 * purpose — that state is set deliberately when the work is stuck, not
 * cycled through on every click. Keeps the toggle aligned with the
 * pre-`!` user habit: todo → doing → done → dropped → back to todo. */
const CLICK_CYCLE: readonly StepMarker[] = [' ', '~', 'x', '-'];

export const UNKNOWN = '?';

/** Default for `groupByStatus`'s `starred` parameter, so a caller that doesn't
 *  care (and every test that predates the star flag) needn't allocate an empty
 *  set per call. */
const EMPTY_STARRED: ReadonlySet<string> = new Set<string>();

/** Star-first comparator fragment: -1 / 1 when exactly one of the two is
 *  starred, 0 when they tie so the caller's own ordering decides. A fragment
 *  rather than a full comparator because the star is only the *first* key of
 *  the section sort — slug-descending decides the rest. The Done band has no
 *  star key at all: a done item can't be starred. */
function starFirst(a: Project, b: Project, starred: ReadonlySet<string>): number {
  const aStarred = starred.has(a.slug);
  const bStarred = starred.has(b.slug);
  if (aStarred === bStarred) return 0;
  return aStarred ? -1 : 1;
}

/** Order of stacked sections on the Projects pane. `backlog` and `done`
 * render collapsed-by-default — heavy buckets the user usually skips past. */
export const PROJECT_SECTION_ORDER = ['now', 'review', 'later', 'backlog', 'done'] as const;
export const COLLAPSED_BY_DEFAULT = new Set<string>(['backlog', 'done']);

/** localStorage key for the per-status collapse map. Stores a sparse object
 * `{ status: boolean }` — true means user-expanded, false means user-collapsed.
 * Statuses missing from the map fall back to `COLLAPSED_BY_DEFAULT`. */
const COLLAPSE_STORAGE_KEY = 'condash:projects:section-collapse';

export function readCollapseMap(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(COLLAPSE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'boolean') out[k] = v;
      }
      return out;
    }
    return {};
  } catch {
    return {};
  }
}

export function writeCollapseEntry(status: string, expanded: boolean): void {
  try {
    const current = readCollapseMap();
    current[status] = expanded;
    window.localStorage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // localStorage unavailable / quota — best-effort, drop silently.
  }
}

export type NextState = KnownNextActor | 'lifted' | 'unknown';

const NEXT_LABELS: Record<Exclude<NextState, 'unknown'>, string> = {
  user: 'Waiting for you',
  agent: 'Ready for an agent',
  working: 'Agent working',
  blocked: 'Blocked',
  lifted: 'No longer blocked',
};

/**
 * What a card shows about who or what moves the project next, or null when the
 * project does not say or is done.
 *
 * @param project the card's project
 * @param bySlug every project, to name those that block this one
 * @returns the state, its name, and a tooltip with the name, the reason and the
 *   blocking projects
 */
export function nextIndicator(
  project: Project,
  bySlug: ReadonlyMap<string, Project>,
): { state: NextState; label: string; tooltip: string } | null {
  // A card just moved to done keeps its `next` until its README is read again.
  if (!project.next || project.status === 'done') return null;
  let state: NextState = KNOWN_NEXT_ACTORS.find((actor) => actor === project.next) ?? 'unknown';
  if (isBlockLifted(project, (slug) => bySlug.get(slug)?.status)) state = 'lifted';
  const label = state === 'unknown' ? `Unknown state: ${project.next}` : NEXT_LABELS[state];

  // "Blocked by:" alone already names the state.
  const isNamedByList =
    state === 'blocked' && !project.nextReason && project.nextBlockedBy.length > 0;
  const lines = isNamedByList ? [] : [label];
  if (project.nextReason) lines.push(project.nextReason);
  if (project.nextBlockedBy.length > 0) {
    lines.push(state === 'lifted' ? 'Was blocked by:' : 'Blocked by:');
  }
  for (const slug of project.nextBlockedBy) {
    const blocker = bySlug.get(slug);
    const done = blocker?.status === 'done' ? ' (done)' : '';
    lines.push(blocker ? `• ${blocker.title}${done}` : `• ${slug} (not found)`);
  }
  return { state, label, tooltip: lines.join('\n') };
}

/** What the user can choose from, in the order of the menu and of the window. */
export const NEXT_CHOICES: readonly { value: KnownNextActor | null; label: string }[] = [
  { value: 'user', label: 'You' },
  { value: 'agent', label: 'An agent' },
  { value: 'working', label: 'Agent working' },
  { value: 'blocked', label: 'Blocked' },
  { value: null, label: 'Nothing' },
];

/** A copy that a later update of the project list cannot change. */
export function nextFieldsOf(project: NextFields): NextFields {
  const { next, nextReason, nextBlockedBy } = project;
  return { next, nextReason, nextBlockedBy: [...nextBlockedBy] };
}

/** Whether replacing these fields would lose a reason or blocking projects. */
export function hasNextDetails(fields: NextFields): boolean {
  return fields.nextReason !== null || fields.nextBlockedBy.length > 0;
}

export function applyNext(items: Project[], path: string, fields: NextFields): Project[] {
  return items.map((item) => (item.path === path ? { ...item, ...fields } : item));
}

const MAX_CANDIDATES = 6;

/**
 * The first projects to offer as blocking another one: not done, with the query
 * in their title or their slug.
 *
 * @param projects every project, in the order to offer them
 * @param query what the user typed
 * @param excluded slugs never offered: the project itself, and those already chosen
 */
export function blockingCandidates(
  projects: readonly Project[],
  query: string,
  excluded: readonly string[],
): Project[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  return projects
    .filter(
      (project) =>
        project.status !== 'done' &&
        !excluded.includes(project.slug) &&
        (project.title.toLowerCase().includes(wanted) || project.slug.includes(wanted)),
    )
    .slice(0, MAX_CANDIDATES);
}

/** Whether the project's card shows that it waits for the user. */
export function waitsForUser(project: Project): boolean {
  return project.next === 'user' && project.status !== 'done';
}

/** First 10 chars of a project slug = its creation date in ISO. The CLI's
 * regex (`^\d{4}-\d{2}-\d{2}-…`) makes this slice safe for every persisted
 * project, so callers never need to validate. */
function slugDate(slug: string): string {
  return slug.slice(0, 10);
}

/** The project's own date: when it closed once done, else when it was created.
 * Also the latter for a done item closed before the `## Timeline` convention. */
function cardDate(p: Project): string {
  if (p.status === 'done' && p.closedAt) return p.closedAt;
  return slugDate(p.slug);
}

/** Close month of a done project, as an ISO `YYYY-MM`. */
export function doneMonth(p: Project): string {
  return cardDate(p).slice(0, 7);
}

/** Last date for the card / popup timeline header. Prefers the precomputed
 * `lastActivity` scalar — the resident list carries it but not the full
 * `timeline[]` (G1 projection). Falls back to scanning `timeline` for a full
 * project that predates the scalar (e.g. a hand-built object), then to the slug
 * date when there's no timeline at all (legacy items pre-template). */
export function lastDate(p: Project): string {
  if (p.lastActivity) return p.lastActivity;
  if (p.timeline && p.timeline.length > 0) {
    let max = p.timeline[0].date;
    for (const e of p.timeline) {
      if (e.date > max) max = e.date;
    }
    return max;
  }
  return slugDate(p.slug);
}

/** What a card says only under the pointer. */
export function cardTooltip(project: Project): string {
  const lines = [`Slug: ${project.slug}`, `Last activity: ${lastDate(project)}`];
  if (project.apps.length > 0) lines.push(`Apps: ${project.apps.map(appHandle).join(', ')}`);
  if (project.branch) lines.push(`Branch: ${project.branch}`);
  if (project.status === 'done') lines.push(`Closed: ${doneMonth(project)}`);
  return lines.join('\n');
}

export type Group = { status: string; items: Project[] };

export function nextMarker(current: StepMarker): StepMarker {
  const idx = CLICK_CYCLE.indexOf(current);
  // `!` is not in the cycle; clicking on a blocked step advances it back to
  // todo so the user can re-take ownership of the workflow.
  if (idx === -1) return CLICK_CYCLE[0];
  return CLICK_CYCLE[(idx + 1) % CLICK_CYCLE.length];
}

export function applyStepMarker(
  items: Project[],
  path: string,
  lineIndex: number,
  marker: StepMarker,
): Project[] {
  return items.map((p) => {
    if (p.path !== path) return p;
    const steps = p.steps.map((s) => (s.lineIndex === lineIndex ? { ...s, marker } : s));
    return { ...p, steps, stepCounts: countSteps(steps) };
  });
}

export function applyStatus(items: Project[], path: string, status: string): Project[] {
  return items.map((p) => (p.path === path ? { ...p, status } : p));
}

/** First *actionable* step — skips both `x` (done) and `-` (dropped/abandoned),
 * matching how `countSteps` treats `-` as settled. Returns undefined if every
 * step has been decided one way or the other. */
export function nextOpenStep(item: Project): Step | undefined {
  return item.steps.find((s) => s.marker !== 'x' && s.marker !== '-');
}

/** The section a status belongs to: `?` holds every unrecognised one. */
export function sectionOf(status: string): string {
  return (KNOWN_STATUSES as readonly string[]).includes(status) ? status : UNKNOWN;
}

export function groupByStatus(
  items: Project[],
  starred: ReadonlySet<string> = EMPTY_STARRED,
): Map<string, Project[]> {
  const buckets = new Map<string, Project[]>();
  for (const status of KNOWN_STATUSES) buckets.set(status, []);
  buckets.set(UNKNOWN, []);

  for (const item of items) {
    buckets.get(sectionOf(item.status))!.push(item);
  }
  // Starred first, then most-recent-first. Slugs are `YYYY-MM-DD-…` so
  // descending alpha sort is equivalent to descending date.
  for (const list of buckets.values()) {
    list.sort(
      (a, b) => starFirst(a, b, starred) || (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0),
    );
  }
  return buckets;
}

/** Shallow reference-equality on two project lists — same length, same objects
 * in the same order. `groupByStatus` rebuilds each bucket array on every
 * projects() change but reuses the unchanged Project objects, so this is enough
 * to tell a genuinely-changed bucket from a merely-rebuilt one. */
function sameProjectList(a: readonly Project[], b: readonly Project[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Materialise the ordered `Group[]` the Projects pane renders, iterating the
 * stable `PROJECT_SECTION_ORDER`. Pass the previous result as `prev` to keep
 * object identity for any status whose item list is unchanged (R2), so an
 * untouched section does no work when an unrelated status changes. Called with
 * no `prev` it allocates fresh groups.
 */
export function projectsTabGroups(
  buckets: Map<string, Project[]>,
  prev?: readonly Group[],
): Group[] {
  const prevByStatus = prev ? new Map(prev.map((g) => [g.status, g])) : undefined;
  const reuseOrBuild = (status: string, items: Project[]): Group => {
    const previous = prevByStatus?.get(status);
    return previous && sameProjectList(previous.items, items) ? previous : { status, items };
  };
  const out: Group[] = [];
  for (const status of PROJECT_SECTION_ORDER) {
    out.push(reuseOrBuild(status, buckets.get(status) ?? []));
  }
  const unknown = buckets.get(UNKNOWN) ?? [];
  if (unknown.length > 0) out.push(reuseOrBuild(UNKNOWN, unknown));
  return out;
}

/** The Projects-pane filter bar's value. `apps` holds canonical handles
 * (`appHandle`); `query` is the raw README-search text — the matching itself
 * is done in the main process, the renderer only receives the matched paths.
 * `status` is the segmented switcher's pick: `null` shows every section, a
 * status name narrows the single list to that one section. */
export interface ProjectFilter {
  status: string | null;
  starredOnly: boolean;
  /** Only projects linked to the currently focused terminal tab. */
  linkedOnly: boolean;
  apps: string[];
  query: string;
}

export const EMPTY_PROJECT_FILTER: ProjectFilter = {
  status: null,
  starredOnly: false,
  linkedOnly: false,
  apps: [],
  query: '',
};

/** Whether any of the filters is set — drives the force-open of collapsed
 * sections and the "N of M · Clear filters" affordance. */
export function projectFilterActive(filter: ProjectFilter): boolean {
  return (
    filter.status !== null ||
    filter.starredOnly ||
    filter.linkedOnly ||
    filter.apps.length > 0 ||
    filter.query.trim() !== ''
  );
}

/** Every distinct app handle the project list mentions, sorted — the apps
 * multiselect's option list. References go through `appHandle` (sigil stripped,
 * lower-cased, a path reduced to its basename) so `#condash` and `Condash`
 * collapse into one option — the same handle the card pills render. Registry
 * aliases are not resolved here, exactly as on the pills. */
export function collectAppHandles(buckets: Map<string, Project[]>): string[] {
  const handles = new Set<string>();
  for (const items of buckets.values()) {
    for (const item of items) {
      for (const app of item.apps) {
        const handle = appHandle(app);
        if (handle) handles.add(handle);
      }
    }
  }
  return [...handles].sort();
}

/**
 * Apply the filter bar's predicates to every bucket, keeping the bucket
 * shape so `projectsTabGroups` runs unchanged on the result. Predicates AND
 * together; the apps predicate is any-of (an item tagged with any selected app
 * passes). `matchedPaths` is the README-search result — `null` while no query
 * is active (nothing filtered on it), otherwise the set of `Project.path`
 * values the main process matched, so an in-flight search that has not
 * answered yet leaves the previous answer in force rather than blanking the
 * pane. `linkedToActive` is the set of slugs linked to the focused terminal
 * tab, derived from the link store by the pane — null/empty while nothing is
 * focused or the flag is off. Every bucket survives (possibly empty) — hiding
 * a section that filtered down to nothing is the view's call, not this
 * function's.
 */
export function applyProjectFilter(
  buckets: Map<string, Project[]>,
  filter: ProjectFilter,
  starred: ReadonlySet<string>,
  matchedPaths: ReadonlySet<string> | null,
  linkedToActive: ReadonlySet<string>,
): Map<string, Project[]> {
  if (!projectFilterActive(filter)) return buckets;
  const wantedApps = new Set(filter.apps);
  const passes = (item: Project): boolean => {
    if (filter.starredOnly && !starred.has(item.slug)) return false;
    if (filter.linkedOnly && !linkedToActive.has(item.slug)) return false;
    if (wantedApps.size > 0 && !item.apps.some((app) => wantedApps.has(appHandle(app)))) {
      return false;
    }
    if (matchedPaths !== null && !matchedPaths.has(item.path)) return false;
    return true;
  };
  const out = new Map<string, Project[]>();
  // The pick names a bucket, not a raw status: `?` holds every unrecognised one.
  for (const [status, items] of buckets) {
    const picked = filter.status === null || filter.status === status;
    out.set(status, picked ? items.filter(passes) : []);
  }
  return out;
}
