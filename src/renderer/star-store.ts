import { createSignal } from 'solid-js';
import type { Project } from '@shared/types';

// Shared starred-project set behind the Projects-pane card stars.
//
// Storage is the conception-scoped `starredProjects` key in
// `<conception>/.condash/settings.json` — deliberately not the item README,
// because the sweeper commits every settled README change and starring is
// transient attention rather than project history. Module scope mirrors
// `pr-index-store.ts` (and the `overStatus` drag signal in
// projects-parts/card-drag.ts): the *read* is a cross-cutting card concern taken
// directly by the leaf rather than threaded through GroupBlock / SubGroup /
// Card. The *write* stays a threaded `onToggleStar` prop like every other card
// action, so its failure toast lives beside the sibling optimistic mutations in
// `hooks/use-project-actions.ts`.

/** Starred project slugs. Empty until the first load resolves. */
const [starred, setStarred] = createSignal<ReadonlySet<string>>(new Set());

// Monotonic generation guard: a slow load must not overwrite a newer one (a
// conception switch mid-fetch, or a toggle that lands while a load is in
// flight).
let generation = 0;

/** Reactive read of the whole set — pass to the pane's sorts so a toggle
 *  re-orders the affected section. */
export function starredSlugs(): ReadonlySet<string> {
  return starred();
}

/** Reactive membership test — a card's star re-renders when its slug's state
 *  changes. */
export function isStarred(slug: string): boolean {
  return starred().has(slug);
}

/**
 * Load the starred set for the active conception, replacing whatever is held.
 * Never throws — a failed read leaves the set empty, which degrades to "no
 * card is starred" rather than breaking the pane.
 */
export async function reloadStarred(): Promise<void> {
  const mine = ++generation;
  try {
    const slugs = await window.condash.getStarredProjects();
    if (mine !== generation) return;
    setStarred(new Set(slugs));
  } catch {
    if (mine !== generation) return;
    setStarred(new Set<string>());
  }
}

/**
 * Flip one project's star and persist it. Optimistic: the set updates before
 * the IPC resolves so the card and its section re-order immediately, and the
 * previous set is restored if the write fails.
 *
 * @param slug the project slug to toggle
 * @param onError called with a human-readable message when the write failed
 * @returns the resulting starred state, or the unchanged one on failure
 */
export async function toggleStar(
  slug: string,
  onError?: (message: string) => void,
): Promise<boolean> {
  const previous = starred();
  const next = !previous.has(slug);
  const optimistic = new Set(previous);
  if (next) optimistic.add(slug);
  else optimistic.delete(slug);
  const mine = ++generation;
  setStarred(optimistic);
  try {
    const slugs = await window.condash.setProjectStar(slug, next);
    // A newer toggle or conception switch started while this write was in
    // flight — its result is the current truth, so drop ours.
    if (mine !== generation) return next;
    setStarred(new Set(slugs));
    return next;
  } catch (err) {
    if (mine === generation) setStarred(previous);
    onError?.(`Could not ${next ? 'star' : 'unstar'} project: ${(err as Error).message}`);
    return !next;
  }
}

/**
 * Drop the star of every done project in `projects`, persisting the removal.
 *
 * A star pins a live item to the top of its section, so `done` and *starred*
 * are mutually exclusive. The rule is enforced here — against the list the
 * pane already holds — rather than inside the starred read, so it costs no
 * extra tree walk and covers every route to `done` alike: the pane's own
 * status change, a `condash projects close` that reaches us as a watcher
 * patch, and a star stranded on an item closed before this rule existed.
 *
 * A no-op unless something is actually starred *and* done, so it is safe to
 * call on every list change. Never throws — a failed write leaves the star in
 * place, and the next list change tries again.
 *
 * @param projects the current project list, in whatever state the store holds
 */
export async function reconcileStarred(projects: readonly Project[]): Promise<void> {
  const current = starred();
  if (current.size === 0) return;
  const stale = projects
    .filter((project) => project.status === 'done' && current.has(project.slug))
    .map((project) => project.slug);
  if (stale.length === 0) return;
  const mine = ++generation;
  try {
    const slugs = await window.condash.pruneStarredProjects(stale);
    // A toggle or conception switch started while the write was in flight —
    // its result is the current truth, so drop ours.
    if (mine !== generation) return;
    setStarred(new Set(slugs));
  } catch (err) {
    // Leave the set as it is: showing a stale star is a smaller lie than
    // blanking every star because one write failed. Logged rather than
    // toasted — nothing the user did caused this — but not swallowed: the
    // retry only comes with the next list change, so a repeated failure has
    // to be visible somewhere.
    console.error('[star-store] could not prune done projects', err);
  }
}

/**
 * Star `slug` again after an optimistic status change was rolled back.
 *
 * The reconcile effect watches the project list, so an optimistic patch to
 * `done` drops the star before the status write is confirmed. When that write
 * then fails, the card goes back to its old status and the star has to follow
 * it — the user was told nothing changed, and a reopen deliberately never
 * restores a star, so leaving it dropped loses it for good.
 *
 * @param slug the project slug to star again
 * @param onError called with a human-readable message when the write failed
 */
export async function restoreStar(
  slug: string,
  onError?: (message: string) => void,
): Promise<void> {
  const optimistic = new Set(starred());
  optimistic.add(slug);
  const previous = starred();
  // Bumps the generation like `toggleStar`, so an in-flight prune that already
  // decided this slug was done cannot land its result on top of this one.
  const mine = ++generation;
  setStarred(optimistic);
  try {
    const slugs = await window.condash.setProjectStar(slug, true);
    if (mine !== generation) return;
    setStarred(new Set(slugs));
  } catch (err) {
    // Both writes failed — the status change and now its undo. Put the set
    // back rather than showing a star the config does not have, which the
    // next reload would drop without a word.
    if (mine === generation) setStarred(previous);
    onError?.(`Could not restore the star: ${(err as Error).message}`);
  }
}
