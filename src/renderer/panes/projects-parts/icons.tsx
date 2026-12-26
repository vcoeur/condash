import { Match, Show, Switch } from 'solid-js';
import type { JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { ItemKind, StepCounts, StepMarker } from '@shared/types';
import type { NextState } from './data';

/* StepIcon — single shape vocabulary for the five step states. Drawn as a
 * 16×16 SVG so the same component renders the card's next-step marker, the
 * expanded step list in the card, and the popup's step list. Colour comes
 * from `currentColor` so the per-state color tokens cascade through.
 *
 *   ' ' (todo)    → outlined rounded square
 *   '~' (doing)   → outlined square + concentric inner filled square
 *   'x' (done)    → filled square with negative-space check mark
 *   '!' (blocked) → outlined square + bold exclamation glyph
 *   '-' (dropped) → outlined square crossed out
 *
 * Each branch is wrapped in <Match> so the rendered SVG swaps reactively
 * when `props.marker` changes — a plain `if/return` body is evaluated once
 * at mount, leaving the shape frozen on the marker value the component
 * was first created with.
 */
export function StepIcon(props: { marker: StepMarker }) {
  return (
    <Switch
      fallback={
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="2.5" y="2.5" width="11" height="11" rx="2.25" />
        </svg>
      }
    >
      <Match when={props.marker === '~'}>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="2.5" y="2.5" width="11" height="11" rx="2.25" />
          <rect
            x="5.75"
            y="5.75"
            width="4.5"
            height="4.5"
            rx="0.75"
            fill="currentColor"
            stroke="none"
          />
        </svg>
      </Match>
      <Match when={props.marker === 'x'}>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect
            x="2.5"
            y="2.5"
            width="11"
            height="11"
            rx="2.25"
            fill="currentColor"
            stroke="currentColor"
          />
          <path d="M5.25 8.25l2 2L10.75 6.5" stroke="var(--bg-elevated)" stroke-width="1.8" />
        </svg>
      </Match>
      <Match when={props.marker === '!'}>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="2.5" y="2.5" width="11" height="11" rx="2.25" />
          <path d="M8 5v4" stroke-width="1.8" />
          <circle cx="8" cy="11.25" r="0.85" fill="currentColor" stroke="none" />
        </svg>
      </Match>
      <Match when={props.marker === '-'}>
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="2.5" y="2.5" width="11" height="11" rx="2.25" />
          <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" />
        </svg>
      </Match>
    </Switch>
  );
}

/* Step progress — done and dropped count as "resolved" so the bar fills when
 * every step has been decided one way or the other. Blocked steps count
 * toward the total (they're real milestones still in play) but not toward
 * resolved — a blocked step is unfinished business demanding attention.
 * Reaches 100% when no todo, doing, or blocked steps remain, even if some
 * were dropped along the way. */
export function StepProgress(props: { counts: StepCounts }) {
  const total = (): number =>
    props.counts.todo +
    props.counts.doing +
    props.counts.done +
    props.counts.blocked +
    props.counts.dropped;
  const resolved = (): number => props.counts.done + props.counts.dropped;
  const ratio = (): number => {
    const t = total();
    return t === 0 ? 0 : Math.min(1, resolved() / t);
  };
  const title = (): string =>
    `${props.counts.todo} todo, ${props.counts.doing} doing, ${props.counts.done} done, ${props.counts.blocked} blocked, ${props.counts.dropped} dropped`;
  const isComplete = (): boolean =>
    total() > 0 &&
    props.counts.todo === 0 &&
    props.counts.doing === 0 &&
    props.counts.blocked === 0;

  return (
    <span
      class="step-progress-inner"
      data-complete={isComplete() ? 'true' : undefined}
      title={title()}
    >
      <span class="progress-track">
        <span class="progress-fill" style={{ width: `${ratio() * 100}%` }} />
      </span>
      <span class="progress-text">
        {resolved()}/{total()}
      </span>
    </span>
  );
}

/* Icon system — Projects pane.
 *
 * All icons share a 16×16 viewBox, currentColor stroke, round caps and joins.
 * Stroke weights come from CSS (.kind-glyph svg vs .meta vs .row-action) so
 * the icons read consistently in every container.
 *
 * Kind glyphs are deliberately quiet: outline only, no duotone washes, no
 * filled cores — with standalone cards now neutral, a saturated or two-tone
 * icon would be the loudest thing on the card. Shape alone carries
 * the meaning (diamond / triangle / page), and the ink is the muted text
 * token (see .kind-glyph in styles.css). Each icon is hand-tuned rather than
 * a stock library glyph — see the comments above each definition. */

type KindEntry = { label: string; icon: () => JSX.Element };

/* One entry per item kind: the word that names it and its hand-tuned outline
 * icon. A single record on purpose. These were two parallel maps keyed by the
 * same strings, which let a kind exist in one and not the other — harmless
 * while the glyph was an unlabelled span, but `role="img"` turns a missing
 * label into an unnamed image (a WCAG 1.1.1 failure). One record makes that
 * state unrepresentable instead of guarded against, and keying on `ItemKind`
 * makes tsc flag a kind added to the union with no icon. The accessor below
 * still returns `undefined` — for `'unknown'`, which is where an off-union
 * `kind:` lands: `parseHeader` passes the raw string through with a warning,
 * but `normaliseKind` (main/parse.ts) collapses anything unrecognised before a
 * `Project` reaches the renderer. */
const KIND: Record<Exclude<ItemKind, 'unknown'>, KindEntry> = {
  // Project — gem-cut diamond outline with a single soft horizontal facet
  // line. Reads as "waypoint with depth" rather than a flat rhombus.
  // Leftmost path point at viewBox x=2.5 to align with the step icon's rect
  // (also x=2.5) and the other kind icons.
  project: {
    label: 'Project',
    icon: () => (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M8 2.5L13.5 8 8 13.5 2.5 8z" />
        <path d="M5 8h6" stroke-opacity="0.45" />
      </svg>
    ),
  },
  // Incident — alert triangle outline with a clean exclamation glyph (line +
  // dot). Leftmost path point at x=2.5 (base's bottom-left) to match the rest
  // of the icon set.
  incident: {
    label: 'Incident',
    icon: () => (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M8 3L13.5 13.5h-11z" />
        <path d="M8 6.75v3" />
        <circle cx="8" cy="11.5" r="0.7" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  // Document — page outline with a corner fold and two text lines, the
  // second shorter for natural text rhythm. Leftmost path point at x=2.5,
  // matching the rest of the icon set.
  document: {
    label: 'Document',
    icon: () => (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M2.5 2h6L12 5.5v9H2.5z" />
        <path d="M8.5 2L12 5.5h-3.5z" />
        <path d="M4.75 9h4.5M4.75 11.5h2.75" />
      </svg>
    ),
  },
};

/* Kind glyph — small monochrome outline icon that marks a card or an
 * open project with its kind (project / incident / document). No text label: the icon
 * carries the meaning, named by `aria-label` for a screen reader and `title`
 * for a tooltip. `role="img"` is what makes that `aria-label` count: a bare
 * span computes as `role=generic`, where ARIA prohibits the attribute and
 * assistive tech may drop it — leaving a card whose own label (`<title>,
 * <status>`) never says whether it is a project or an incident. Sits at the
 * start of the title on every card whose kind is known, and of the line under an
 * open project's title. A kind the record doesn't know renders
 * nothing — never an unnamed image.
 *
 * Read through an accessor + `Show`, never `const entry = KIND[props.kind]` in
 * the body. An open project stays mounted while its README is edited, so a body
 * read freezes the label at the first kind and a project then announces itself
 * as "Document". Solid puts `data-kind`/`title`/`aria-label` in one effect that
 * re-runs on `props.kind` either way — it is the *value* that has to be re-read
 * inside it. `Dynamic` gives the icon the same treatment; it was frozen the
 * same way, silently, well before this component was touched. */
export function KindGlyph(props: { kind: ItemKind }) {
  const entry = (): KindEntry | undefined =>
    props.kind === 'unknown' ? undefined : KIND[props.kind];
  return (
    <Show when={entry()}>
      {(kind) => (
        <span
          class="kind-glyph"
          data-kind={props.kind}
          role="img"
          title={kind().label}
          aria-label={kind().label}
        >
          <Dynamic component={kind().icon} />
        </span>
      )}
    </Show>
  );
}

/* Who or what moves the project next. Each state has its own shape, so colour is
 * never the only sign; only `user` has a filled badge (in the CSS), because it is
 * the one to notice. */
const NEXT_SHAPES: Record<NextState, () => JSX.Element> = {
  // A person.
  user: () => (
    <>
      <circle cx="8" cy="5" r="2.6" />
      <path d="M3 14c.4-3 2.4-4.6 5-4.6s4.6 1.6 5 4.6" />
    </>
  ),
  // A play sign in a circle.
  agent: () => (
    <>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M6.6 5.4L10.6 8l-4 2.6z" fill="currentColor" />
    </>
  ),
  // A dot in an open ring.
  working: () => (
    <>
      <path d="M14.2 8A6.2 6.2 0 1 1 8 1.8" />
      <circle cx="8" cy="8" r="1.7" fill="currentColor" stroke="none" />
    </>
  ),
  // A stop sign with a bar.
  blocked: () => (
    <>
      <path d="M5.4 1.8h5.2l3.6 3.6v5.2l-3.6 3.6H5.4l-3.6-3.6V5.4z" />
      <path d="M5 8h6" stroke-width="2" />
    </>
  ),
  // An open padlock.
  lifted: () => (
    <>
      <rect x="3" y="7.25" width="10" height="6.75" rx="1.25" />
      <path d="M5.25 7.25V4.75a2.75 2.75 0 0 1 5.3-1" />
    </>
  ),
  // A question mark.
  unknown: () => (
    <>
      <path d="M5.25 5.5a2.75 2.75 0 1 1 4.1 2.4C8.4 8.45 8 9 8 10" />
      <path d="M8 13h.01" stroke-width="1.8" />
    </>
  ),
};

export function NextIcon(props: { state: NextState; label: string; tooltip: string }) {
  return (
    <span
      class="next-icon"
      data-next={props.state}
      role="img"
      title={props.tooltip}
      aria-label={props.label}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width={props.state === 'user' ? 2 : 1.5}
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <Dynamic component={NEXT_SHAPES[props.state]} />
      </svg>
    </span>
  );
}

/* Magnifier for the filter bar's search field — same stroked, rounded
 * vocabulary as the rest of the set. */
export function SearchIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.25 10.25L13.5 13.5" />
    </svg>
  );
}

/* Grid of four tiles for the filter bar's Apps trigger, shown in place of its
 * label on a narrow pane. */
export function AppsIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </svg>
  );
}

// Unknown-status warning — circle with a duotone wash, a bold short
// vertical bar, and a slightly larger dot below. Reads cleanly at 12 px.
export function WarnIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.5" fill="currentColor" fill-opacity="0.14" />
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 4.75v3.75" />
      <circle cx="8" cy="11.25" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

/* StarIcon — the card's star flag. One 16×16 path in both states; `filled`
 * swaps the fill between `currentColor` and none so the CSS colour token
 * decides the hue and the outline state stays visible on an unstarred card.
 * Rendered from a reactive prop (not a branch evaluated at mount) so a toggle
 * repaints in place. */
export function StarIcon(props: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill={props.filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.9l1.85 3.9 4.15.56-3.05 2.86.77 4.18L8 11.4l-3.72 2l.77-4.18L2 6.36l4.15-.56z" />
    </svg>
  );
}
