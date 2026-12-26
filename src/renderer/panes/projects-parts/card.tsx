import { createMemo, For, Show } from 'solid-js';
import type { ActionTemplate, Project } from '@shared/types';
import { KNOWN_STATUSES } from '@shared/types';
import { appColorClass, appPillText } from '@shared/app-color';
import { shortSlug } from '@shared/projects';
import { IconExternal, TerminalIcon } from '../../icons';
import { ActionDropdownButton } from '../../action-dropdown-button';
import { prsForProject } from '../../pr-index-store';
import { isStarred } from '../../star-store';
import { activeSession, isLinkedToActiveTab, linkProject, linkedTabsOf } from '../../link-store';
import { createCardDrag } from './card-drag';
import { CardTabs } from './card-tabs';
import { doneMonth, firstDate, lastDate, nextIndicator } from './data';
import { KindGlyph, NextIcon, StarIcon, StepProgress, WarnIcon } from './icons';
import type { FamilyIndex } from './tree';

/** The project of the right side: on screen there, or the last one behind a pane. */
export interface OpenProject {
  path: string;
  onScreen: boolean;
}

export function Card(props: {
  item: Project;
  /** Every project, to name those that block this one. */
  bySlug: FamilyIndex['bySlug'];
  openProject: OpenProject | null;
  onOpen: (project: Project) => void;
  onWorkOn: (project: Project) => void;
  /** Flip this card's star. The starred state is read from the star store, not
   * passed in — only the write is threaded. */
  onToggleStar: (project: Project) => void;
  /** Focus a linked terminal tab from a card row's arrow. */
  onFocusTab: (sid: string) => void;
  /** Keyboard alternative for the status drag: Cmd/Ctrl+1..N, where N is
   * KNOWN_STATUSES.length, sets the focused card's status. Wired only when
   * the parent group can also accept a drop (otherwise we'd let the user
   * move done-only subgroup cards into states the surrounding view never
   * reflects via drop). */
  onChangeStatus?: (path: string, newStatus: string) => void;
  draggable?: boolean;
  projectActions?: ActionTemplate[];
  onProjectAction?: (project: Project, action: ActionTemplate) => void;
}) {
  const isOpenProject = (): boolean => props.openProject?.path === props.item.path;
  const isOnScreen = (): boolean => isOpenProject() && props.openProject!.onScreen;

  // Interactive children keep their own click behaviour, and a press on them
  // starts no drag. `.link-row` is listed whole: its label is no way to open
  // the card either.
  const CARD_CLICK_EXCLUDE =
    '.row-action, .pr-badge, .title-actions, .star-toggle, .link-button, button.linked-tabs-toggle, .link-row';

  // Reactive read straight from the star store — the starred set is a
  // cross-cutting concern of every card, so it isn't threaded as a prop.
  const starred = (): boolean => isStarred(props.item.slug);

  // A done item carries no star — the pane reconciles the starred set against
  // the project list — so the control is hidden rather than left to undo
  // itself on the next list change.
  const starrable = (): boolean => props.item.status !== 'done';

  const handleCardClick = (event: MouseEvent) => {
    if ((event.target as HTMLElement).closest(CARD_CLICK_EXCLUDE)) return;
    props.onOpen(props.item);
  };

  // Cloned by the drag, and searched for the focus handoff: when the Link
  // button unmounts (the focused tab is now linked), keyboard focus moves to
  // the Linked-tabs fold toggle — the control that owns undoing the relation —
  // instead of dropping to <body>.
  let cardEl: HTMLElement | undefined;
  const handlePointerDown = createCardDrag({
    card: () => cardEl,
    isDraggable: () => isDraggable(),
    exclude: CARD_CLICK_EXCLUDE,
    onDrop: (status) => {
      if (status !== props.item.status) props.onChangeStatus?.(props.item.path, status);
    },
  });

  // Cmd/Ctrl+1..N maps to KNOWN_STATUSES[0..N-1]; ignore anything else so
  // typing inside any focusable child (search inputs etc.) is unaffected.
  // Also skip when an editable element is the actual event target.
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!props.onChangeStatus) return;
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.altKey || event.shiftKey) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
      return;
    }
    const digit = Number(event.key);
    if (!Number.isInteger(digit) || digit < 1 || digit > KNOWN_STATUSES.length) return;
    const next = KNOWN_STATUSES[digit - 1];
    if (props.item.status === next) return;
    event.preventDefault();
    event.stopPropagation();
    props.onChangeStatus(props.item.path, next);
  };

  const next = createMemo(() => nextIndicator(props.item, props.bySlug));

  const isDraggable = (): boolean => props.draggable !== false;
  const statusUnknown = (): boolean =>
    !(KNOWN_STATUSES as readonly string[]).includes(props.item.status);

  // Link-store reads: which tabs this card is linked to, and whether the
  // focused one is among them. Reactive at the leaf like `isStarred()` — a
  // link / unlink / focus change re-renders exactly the cards it affects.
  const linkedTabs = (): { sid: string; label: string }[] => linkedTabsOf(props.item.slug);
  const linkedToActive = (): boolean => isLinkedToActiveTab(props.item.slug);
  // The Link button binds the card to the *focused* session; without one it is
  // disabled (linking must never spawn a tab the user didn't ask for).
  const canLink = (): boolean => activeSession() !== null;
  // Main's mention scan read this project's slug (or its branch) in the focused
  // tab's recent output, so that tab is probably working on this card. The
  // button says so and stays exactly the button it was — accepting is the same
  // click writing the same ordinary manual relation. A suggestion is never a
  // link: it decorates nothing else, and it drives neither the Active-tab
  // filter nor the card's linked decoration, both of which mean a real relation.
  const isSuggested = (): boolean =>
    !linkedToActive() && activeSession()?.suggestedProject === props.item.slug;

  return (
    <article
      ref={cardEl}
      class="row"
      classList={{
        draggable: isDraggable(),
        // Link decoration: `linked-any` while any linked tab is live,
        // `linked-active` while the focused tab is among them. The two
        // strengths key the Linked-tabs fold's accent (subtle / strong) in
        // the CSS; `linked-active` additionally wears the plain accent state
        // on the whole card (a 1px accent inset ring, background neutral —
        // see .row.linked-active in the CSS).
        'linked-any': linkedTabs().length > 0,
        'linked-active': linkedToActive(),
        // On screen in the right side, the card joins it; behind a pane, it
        // keeps an outline.
        'on-screen': isOnScreen(),
        'behind-pane': isOpenProject() && !isOnScreen(),
      }}
      title={props.item.path}
      aria-current={isOnScreen() ? 'true' : undefined}
      aria-label={`${props.item.title}, ${props.item.status}`}
      data-status-card={props.item.status}
      tabIndex={0}
      onClick={handleCardClick}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
    >
      {/* Row 1 — the title line: kind glyph + title, with the card's two
          actions and the star at the right edge. The actions reveal on hover /
          keyboard focus; a starred star and a suggested Link always show. */}
      <div class="title-line">
        {/* The title is never clamped to less than one line — a long title
            ellipsises (single-hierarchy row) instead of wrapping
            into a block; the full text stays in the tooltip via the
            aria-label above. An `unknown` kind is a README the parser
            couldn't type; that gets no glyph rather than a made-up one. */}
        <h3 class="title">
          <Show when={props.item.kind !== 'unknown'}>
            <KindGlyph kind={props.item.kind} />
          </Show>
          <span class="title-text">{props.item.title}</span>
        </h3>
        <div class="title-actions">
          {/* Order matters: a starred star and a suggested Link stay visible
              at rest, so they sit last, at the card's edge, where the hidden
              actions before them leave no visible hole. */}
          <ActionDropdownButton
            trigger={<TerminalIcon />}
            triggerTitle={`Paste 'work on ${props.item.slug}' into the terminal — opening a shell if none is live — and link that tab`}
            defaultLabel={`Work on ${shortSlug(props.item.slug)}`}
            items={props.projectActions ?? []}
            onItem={(idx) => {
              if (idx === -1) {
                props.onWorkOn(props.item);
              } else {
                const action = props.projectActions?.[idx];
                if (action) props.onProjectAction?.(props.item, action);
              }
            }}
            class="row-action work-on"
          />
          {/* Link — bind this card to the currently focused terminal tab.
              Each click adds one relation (many-to-many, never a replace);
              unlink lives on the Linked-tabs fold's per-tab rows below and
              in the tab's context menu. Disabled without a focused tab:
              linking never spawns one. Hidden entirely while the focused tab
              is already among the linked ones — a second link of the same
              pair is a no-op the button has nothing to say about, and the
              fold (visible by construction in that state, the card wearing
              `linked-active`) is where undoing it lives. */}
          <Show when={!linkedToActive()}>
            <button
              type="button"
              class="link-button"
              classList={{ suggested: isSuggested() }}
              disabled={!canLink()}
              title={
                !canLink()
                  ? 'Open a terminal tab first, then link this project'
                  : isSuggested()
                    ? `The focused tab (${activeSession()!.label}) mentions ${props.item.slug} — link it to ${props.item.title}`
                    : `Link ${props.item.title} to the focused tab (${activeSession()!.label})`
              }
              aria-label={
                isSuggested()
                  ? 'Link this project to the focused terminal tab, which mentions it'
                  : 'Link this project to the focused terminal tab'
              }
              onClick={(event) => {
                event.stopPropagation();
                const active = activeSession();
                if (!active) return;
                linkProject(props.item.slug, active.sid, active.label);
                // The write unmounts this button (the pair is now linked);
                // hand focus to the fold toggle that just appeared. The
                // microtask lands after Solid commits the signal write.
                queueMicrotask(() => {
                  cardEl?.querySelector<HTMLButtonElement>('button.linked-tabs-toggle')?.focus();
                });
              }}
            >
              {isSuggested() ? 'Link (suggested)' : 'Link'}
            </button>
          </Show>
          {/* Star: the card's pin state, riding the action cluster. Filled
              when starred, dim outline when not — a starred card also sorts
              to the top of its section. Gone once the item is done, which
              nothing can be starred at. */}
          <Show when={starrable()}>
            <button
              type="button"
              class="star-toggle"
              classList={{ starred: starred() }}
              title={
                starred() ? 'Unstar — stop pinning to the top' : 'Star — pin to top of section'
              }
              aria-label={starred() ? `Unstar ${props.item.title}` : `Star ${props.item.title}`}
              aria-pressed={starred()}
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleStar(props.item);
              }}
            >
              <StarIcon filled={starred()} />
            </button>
          </Show>
        </div>
        {/* After the actions, so that they do not push it away from the pointer
            that comes to read its tooltip. */}
        <Show when={next()}>
          {(indicator) => (
            <NextIcon
              state={indicator().state}
              label={indicator().label}
              tooltip={indicator().tooltip}
            />
          )}
        </Show>
      </div>

      {/* Row 2 — the one meta line, never wrapping: hash-dot app marks, the
          dated slug, the work branch, then — right-aligned — the step bar +
          n/m and the last-activity date. Under pressure the marks, the slug
          and the branch ellipsis together, then the bar shrinks to its floor;
          nothing spills to a second line or past the card. The status is the
          section header's, so the card does not repeat it. */}
      <div class="meta">
        <Show when={props.item.apps.length > 0}>
          <span class="meta-apps" title={props.item.apps.join(', ')}>
            <For each={props.item.apps}>
              {(app) => (
                <span class={`app-mark ${appColorClass(app)}`}>
                  <span class="app-mark-dot" aria-hidden="true" />
                  {appPillText(app)}
                </span>
              )}
            </For>
          </span>
        </Show>
        {/* The item's own identifier, written exactly as its directory name
            — dated slug, `YYYY-MM-DD-` prefix included. The date is part of
            the identifier here rather than a second stamp beside it; the
            last-activity date closes the line. */}
        <span class="slug" title={`slug: ${props.item.slug}`}>
          {props.item.slug}
        </span>
        <Show when={props.item.branch}>
          <span class="meta-icon branch" title={`branch: ${props.item.branch}`}>
            {props.item.branch}
          </span>
        </Show>
        <For each={prsForProject(props.item)}>
          {(pr) => (
            <button
              class="meta-icon pr-badge"
              classList={{ draft: pr.isDraft }}
              title={`${pr.isDraft ? 'Draft PR' : 'Open PR'} #${pr.number}: ${pr.title}`}
              onClick={(event) => {
                event.stopPropagation();
                void window.condash.openExternal(pr.url);
              }}
            >
              <IconExternal />
              <span>#{pr.number}</span>
            </button>
          )}
        </For>
        <Show when={statusUnknown()}>
          <span class="meta-icon warn" title={`Unknown status: ${props.item.status}`}>
            <WarnIcon />
            {props.item.status}
          </span>
        </Show>
        <span class="meta-spacer" />
        <StepProgress counts={props.item.stepCounts} />
        <span
          class="meta-icon date"
          title={`first: ${firstDate(props.item)} · last: ${lastDate(props.item)}`}
        >
          {lastDate(props.item)}
        </span>
        {/* Done rows carry their close month as a right-aligned mono label —
            the month-subgroup chrome the pane dropped demoted to the one row
            that actually knows its month. */}
        <Show when={props.item.status === 'done'}>
          <span class="meta-icon month" title={`Closed in ${doneMonth(props.item)}`}>
            {doneMonth(props.item)}
          </span>
        </Show>
      </div>
      <CardTabs slug={props.item.slug} tabs={linkedTabs()} onFocusTab={props.onFocusTab} />
    </article>
  );
}
