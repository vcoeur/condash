import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { ActionTemplate, Project } from '@shared/types';
import { KNOWN_STATUSES } from '@shared/types';
import { appColorClass, appPillText } from '@shared/app-color';
import { shortSlug } from '@shared/projects';
import { Caret, IconExternal, TerminalIcon } from '../../icons';
import { ActionDropdownButton } from '../../action-dropdown-button';
import { prsForProject } from '../../pr-index-store';
import { isStarred } from '../../star-store';
import {
  activeSession,
  isLinkedToActiveTab,
  linkProject,
  linkedTabsOf,
  unlinkProjectFromTab,
} from '../../link-store';
import {
  doneMonth,
  Group,
  firstDate,
  lastDate,
  nextIndicator,
  readCollapseMap,
  writeCollapseEntry,
} from './data';
import { KindGlyph, NextIcon, StarIcon, StepProgress, WarnIcon } from './icons';
import {
  buildSectionTree,
  type FamilyIndex,
  otherChildrenLabel,
  type SectionTree,
  type TreeNode,
} from './tree';

// Status lane the pointer currently hovers during a card drag (null = none).
// Module scope so every GroupBlock highlights its lane reactively while the
// dragged Card drives the gesture, without threading a signal through props.
const [overStatus, setOverStatus] = createSignal<string | null>(null);

// Movement past this many pixels turns a press into a drag — below it the
// press stays a click so cards still open on a plain click.
const DRAG_THRESHOLD_PX = 4;

/** The project of the right side: on screen there, or the last one behind a pane. */
export interface OpenProject {
  path: string;
  onScreen: boolean;
}

/** What every card of the pane shares: the open project and the actions. */
interface CardContext {
  openProject: OpenProject | null;
  onOpen: (project: Project) => void;
  onDropProject: (path: string, newStatus: string) => void;
  onWorkOn: (project: Project) => void;
  onToggleStar: (project: Project) => void;
  /** Focus a linked terminal tab from a card row's arrow. */
  onFocusTab: (sid: string) => void;
  projectActions?: ActionTemplate[];
  onProjectAction?: (project: Project, action: ActionTemplate) => void;
}

export function GroupBlock(
  props: CardContext & {
    group: Group;
    family: FamilyIndex;
    /** When true, the section starts collapsed and shows an expand affordance. */
    collapsedByDefault?: boolean;
    /** Override collapsed state — e.g. when a search filter is active and the
     * group has matches, force it open so results aren't hidden. */
    forceOpen?: boolean;
  },
) {
  const initialStored = readCollapseMap()[props.group.status];
  const [userExpanded, setUserExpanded] = createSignal<boolean | null>(
    typeof initialStored === 'boolean' ? initialStored : null,
  );
  const isOpen = (): boolean => {
    if (props.forceOpen) return true;
    const ux = userExpanded();
    if (ux !== null) return ux;
    return !props.collapsedByDefault;
  };
  const toggle = (): void => {
    // Guards live here, not in the JSX: an event handler expression is bound
    // once at mount, so `onClick={cond ? undefined : toggle}` would freeze
    // whatever `cond` was when the block mounted. An empty section has
    // nothing to fold; a section held open by the pane's filter must not flip
    // (and persist) a collapsed state the user cannot see — the fold comes
    // back untouched when the filter clears.
    if (isEmpty() || props.forceOpen) return;
    const next = !isOpen();
    setUserExpanded(next);
    writeCollapseEntry(props.group.status, next);
  };
  const headerHint = (): string | undefined => {
    if (isEmpty()) return undefined;
    if (props.forceOpen) return 'Held open by the filter';
    return isOpen() ? 'Collapse section' : 'Expand section';
  };

  // Drop detection lives on the dragged Card (pointer hit-test on release);
  // the lane only needs to highlight when the pointer is over it. `overStatus`
  // is the shared module signal the dragging Card writes.
  const isEmpty = (): boolean => props.group.items.length === 0;
  return (
    <section
      class="group-block"
      classList={{ 'drag-over': overStatus() === props.group.status, collapsed: !isOpen() }}
      data-status={props.group.status}
      data-empty={isEmpty() ? 'true' : 'false'}
    >
      <header
        class="group-header"
        classList={{ 'held-open': !!props.forceOpen && !isEmpty() }}
        onClick={toggle}
        title={headerHint()}
      >
        <Caret expanded={isOpen()} />
        <span class="dot" aria-hidden="true" />
        <span class="name">{props.group.status}</span>
        <span class="count">{props.group.items.length}</span>
        {/* In the header so it sticks with it: the drop target stays visible in
            a section longer than the pane, and drawing it moves no card. The
            card lands where the section's sort puts it, so a line between two
            grid cells would promise a position the drop does not honour. */}
        <Show when={overStatus() === props.group.status}>
          <span class="drop-indicator" aria-hidden="true" />
        </Show>
      </header>
      <Show when={isOpen() && !isEmpty()}>
        <SectionBody group={props.group} family={props.family} cards={props} />
      </Show>
    </section>
  );
}

function SectionBody(props: { group: Group; family: FamilyIndex; cards: CardContext }) {
  let body: HTMLDivElement | undefined;
  let focused: Element | null = null;
  let focusedCard: string | undefined;
  const cards = (): HTMLElement[] => [...(body?.querySelectorAll<HTMLElement>('.row') ?? [])];
  const tree = createMemo<SectionTree | undefined>((previous) => {
    focused = document.activeElement;
    focusedCard = cards().find((card) => card.contains(focused))?.title;
    return buildSectionTree(props.group.items, props.family, previous);
  });
  // A card that changes place is moved, or mounted again under another parent:
  // the keyboard stays on what it was on, or else on the card.
  createEffect(() => {
    tree();
    if (!focusedCard || document.activeElement !== document.body) return;
    const target = focused?.isConnected
      ? (focused as HTMLElement)
      : cards().find((card) => card.title === focusedCard);
    target?.focus({ preventScroll: true });
  });
  return (
    <div class="group-body" ref={body}>
      <For each={tree()!.rootKeys}>
        {(key) => (
          <TreeEntry
            nodeKey={key}
            tree={tree()!}
            section={props.group.status}
            bySlug={props.family.bySlug}
            cards={props.cards}
          />
        )}
      </For>
    </div>
  );
}

/** A card, or the link to an absent parent, with its children under it. */
function TreeEntry(props: {
  nodeKey: string;
  tree: SectionTree;
  section: string;
  bySlug: FamilyIndex['bySlug'];
  cards: CardContext;
}) {
  // An unchanged node keeps its identity, so a change elsewhere in the section
  // stops here.
  const node = createMemo<TreeNode>(() => props.tree.nodes.get(props.nodeKey)!);
  const slug = (): string => node().project?.slug ?? node().absentParent!.slug;
  const title = (): string => (node().project ?? node().absentParent!.project)?.title ?? slug();
  return (
    <div class="project-node">
      <Show
        when={node().project}
        fallback={
          <ParentLink
            slug={slug()}
            parent={node().absentParent?.project}
            onOpen={props.cards.onOpen}
          />
        }
      >
        {(project) => (
          <Card
            item={project()}
            bySlug={props.bySlug}
            openProject={props.cards.openProject}
            onOpen={props.cards.onOpen}
            onWorkOn={props.cards.onWorkOn}
            onToggleStar={props.cards.onToggleStar}
            onFocusTab={props.cards.onFocusTab}
            onChangeStatus={props.cards.onDropProject}
            projectActions={props.cards.projectActions}
            onProjectAction={props.cards.onProjectAction}
          />
        )}
      </Show>
      <Show when={node().childKeys.length > 0 || node().otherChildren.length > 0}>
        <div class="project-children" role="group" aria-label={`Subprojects of ${title()}`}>
          <For each={node().childKeys}>
            {(key) => (
              <TreeEntry
                nodeKey={key}
                tree={props.tree}
                section={props.section}
                bySlug={props.bySlug}
                cards={props.cards}
              />
            )}
          </For>
          <Show when={node().otherChildren.length > 0}>
            <OtherChildren
              parentSlug={slug()}
              section={props.section}
              items={node().otherChildren}
              onOpen={props.cards.onOpen}
            />
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Names the parent of the entries under it. Plain text when no project has
 *  that slug. */
function ParentLink(props: {
  slug: string;
  parent: Project | undefined;
  onOpen: (project: Project) => void;
}) {
  return (
    <Show
      when={props.parent}
      fallback={
        <div class="project-line parent-link" title={`No project is named ${props.slug}`}>
          <span class="project-line-kind">Parent:</span>
          <span class="project-line-label">{props.slug}</span>
        </div>
      }
    >
      {(parent) => (
        <button
          type="button"
          class="project-line parent-link"
          title={`Open the parent project: ${parent().title}`}
          onClick={() => props.onOpen(parent())}
        >
          <span class="project-line-kind">Parent:</span>
          <span class="project-line-label">{parent().title}</span>
          <LineStatus status={parent().status} />
        </button>
      )}
    </Show>
  );
}

/** The fold that ends a family: its direct children absent from the section.
 *  Closed at first; its state is stored per section, like the sections' own. */
function OtherChildren(props: {
  parentSlug: string;
  section: string;
  items: readonly Project[];
  onOpen: (project: Project) => void;
}) {
  const storageKey = `others.${props.section}.${props.parentSlug}`;
  const [expanded, setExpanded] = createSignal(readCollapseMap()[storageKey] === true);
  const toggle = (): void => {
    setExpanded(!expanded());
    writeCollapseEntry(storageKey, expanded());
  };
  return (
    <div class="other-children">
      <button
        type="button"
        class="project-line other-children-toggle"
        aria-expanded={expanded()}
        onClick={toggle}
      >
        <Caret expanded={expanded()} />
        <span class="project-line-label">{otherChildrenLabel(props.section, props.items)}</span>
      </button>
      <Show when={expanded()}>
        <div class="other-children-rows">
          <For each={props.items}>
            {(child) => (
              <button
                type="button"
                class="project-line other-child"
                title={`Open ${child.title}`}
                onClick={() => props.onOpen(child)}
              >
                <span class="project-line-label">{child.title}</span>
                <LineStatus status={child.status} />
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

function LineStatus(props: { status: string }) {
  return (
    <span class="project-line-status" data-status={props.status}>
      {props.status}
    </span>
  );
}

function Card(props: {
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

  // Pointer-based status drag. Native HTML5 drag-and-drop is silently broken
  // under Chromium's Wayland Ozone backend (electron#49907 / #42252), which
  // condash forces on Wayland sessions for crisp fractional-scaling text — so
  // the card drag is built on pointer events instead. A change on disk can move
  // the card's node during the gesture, and a node that moves loses its pointer
  // capture: the gesture is followed on `window` and captured on `<body>`. A
  // translucent clone follows the cursor and the drop lane is hit-tested from
  // the pointer on release.
  let gesture: AbortController | null = null;
  // The clone under the cursor; it exists exactly while a drag is in progress.
  let ghost: HTMLElement | null = null;
  let ghostOffsetX = 0;
  let ghostOffsetY = 0;

  // Status lane under the pointer. The ghost is `pointer-events: none`, so
  // elementFromPoint sees the lane beneath it.
  const statusUnderPointer = (clientX: number, clientY: number): string | null => {
    const el = document.elementFromPoint(clientX, clientY);
    const block = el?.closest('.group-block[data-status]') as HTMLElement | null;
    return block?.dataset.status ?? null;
  };

  const positionGhost = (clientX: number, clientY: number) => {
    if (!ghost) return;
    ghost.style.transform = `translate(${clientX - ghostOffsetX}px, ${clientY - ghostOffsetY}px)`;
  };

  const beginDrag = (card: HTMLElement, clientX: number, clientY: number) => {
    const sourceWidth = card.offsetWidth;
    ghostOffsetX = sourceWidth / 2;
    ghostOffsetY = 24;
    // A plain fixed-position clone we own renders exactly as styled (unlike a
    // setDragImage clone, whose opacity Chromium ignores).
    ghost = card.cloneNode(true) as HTMLElement;
    ghost.querySelectorAll('.title-actions, .row-relations').forEach((el) => el.remove());
    // Pure visual feedback — keep the clone (and its cloned buttons) out of
    // the accessibility tree.
    ghost.setAttribute('aria-hidden', 'true');
    // The clone inherits `.row`'s transitions; cancel them so the ghost
    // tracks the pointer exactly instead of easing after it.
    ghost.style.animation = 'none';
    ghost.style.transition = 'none';
    ghost.style.position = 'fixed';
    ghost.style.top = '0';
    ghost.style.left = '0';
    ghost.style.margin = '0';
    ghost.style.width = `${sourceWidth}px`;
    ghost.style.opacity = '0.55';
    ghost.style.pointerEvents = 'none';
    ghost.style.zIndex = '99999';
    document.body.appendChild(ghost);
    positionGhost(clientX, clientY);
    // body flag lets every empty .group-block inflate its drop zone via CSS.
    document.body.dataset.dragging = 'project';
  };

  const endGesture = () => {
    gesture?.abort();
    gesture = null;
    // The marks on the page belong to the card being dragged: another card that
    // unmounts leaves them alone.
    if (!ghost) return;
    ghost.remove();
    ghost = null;
    delete document.body.dataset.dragging;
    setOverStatus(null);
  };

  onCleanup(endGesture);

  const handlePointerDown = (event: PointerEvent) => {
    if (!isDraggable() || event.button !== 0) return;
    // Let interactive children (work-on dropdown, PR badge)
    // keep their own click behaviour — same exclusion set as the card open.
    if ((event.target as HTMLElement).closest(CARD_CLICK_EXCLUDE)) {
      return;
    }
    endGesture();
    gesture = new AbortController();
    const { signal } = gesture;
    const { pointerId, clientX: startX, clientY: startY } = event;

    const handleMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      // The release can be lost, to a native menu for example.
      if (move.buttons === 0) return endGesture();
      if (!ghost) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < DRAG_THRESHOLD_PX) return;
        // Captured only now, so that a press under the threshold stays a plain
        // click. The click that ends a drag goes to `<body>` and opens nothing.
        document.body.setPointerCapture(pointerId);
        beginDrag(cardEl!, move.clientX, move.clientY);
      }
      positionGhost(move.clientX, move.clientY);
      setOverStatus(statusUnderPointer(move.clientX, move.clientY));
    };
    const handleUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      const targetStatus = ghost ? statusUnderPointer(up.clientX, up.clientY) : null;
      endGesture();
      if (targetStatus && targetStatus !== props.item.status) {
        props.onChangeStatus?.(props.item.path, targetStatus);
      }
    };
    const handleCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === pointerId) endGesture();
    };
    window.addEventListener('pointermove', handleMove, { signal });
    window.addEventListener('pointerup', handleUp, { signal });
    window.addEventListener('pointercancel', handleCancel, { signal });
  };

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

  // Linked-tabs fold in the relations zone — the card's link signal AND
  // control (2026-08 v2: replaces the meta-row chip + portaled popover, which
  // the user's visual review rejected; the fold also carries the accent the
  // chip used to — see .row.linked-any / .row.linked-active in the CSS).
  // Collapsed by default; the expanded state persists per card in the same
  // localStorage collapse map the sections use (key `links.<slug>`), so it
  // survives the card moving to another section or another parent.
  //
  // The stored value is a memo on
  // `linkedTabs()`, not a mount-time read — the Link button can add the first
  // link, and a prune can remove the last, without remounting this card, and
  // the fold must then pick up its persisted state rather than freeze on the
  // linkless-time answer. The `&&` keeps the localStorage read off unlinked
  // cards — the vast majority — entirely. A user toggle overrides the stored
  // value for the life of the mount and writes it back for the next one.
  const linksStorageKey = `links.${props.item.slug}`;
  // Cloned by the drag, and searched for the focus handoff: when the Link
  // button unmounts (the focused tab is now linked), keyboard focus moves to
  // the Linked-tabs fold toggle — the control that owns undoing the relation —
  // instead of dropping to <body>.
  let cardEl: HTMLElement | undefined;
  const storedLinksExpanded = createMemo(
    (): boolean => linkedTabs().length > 0 && readCollapseMap()[linksStorageKey] === true,
  );
  const [linksToggled, setLinksToggled] = createSignal<boolean | null>(null);
  const linksExpanded = (): boolean => linksToggled() ?? storedLinksExpanded();
  const toggleLinks = (): void => {
    const next = !linksExpanded();
    setLinksToggled(next);
    writeCollapseEntry(linksStorageKey, next);
  };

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
      <Show when={linkedTabs().length > 0}>
        <div class="row-relations">
          {/* Linked-tabs fold — the card's link signal AND control (2026-08
              v2: replaces the meta-row chip + portaled popover, rejected by
              the user's visual review). Collapsed by default, persisted per
              card (key `links.<slug>`). The
              header is accent-tinted with a full-width underline — subtle
              (linked-any) vs strong (linked-active) — see the CSS. The
              expanded body reuses the .link-row* vocabulary: glyph + label +
              focus → + unlink ×. When the last link goes, the fold disappears
              entirely — no popover-style close logic needed. */}
          <div class="linked-tabs-banner">
            <button
              type="button"
              class="linked-tabs-toggle"
              aria-expanded={linksExpanded()}
              title={
                linksExpanded()
                  ? 'Collapse linked tabs'
                  : `Expand ${linkedTabs().length} linked tab${linkedTabs().length === 1 ? '' : 's'}`
              }
              onClick={(event) => {
                event.stopPropagation();
                toggleLinks();
              }}
            >
              <Caret expanded={linksExpanded()} />
              <TerminalIcon />
              <span class="linked-tabs-toggle-label">Linked tabs</span>
              <span class="linked-tabs-toggle-count">{linkedTabs().length}</span>
            </button>
            <Show when={linksExpanded()}>
              <For each={linkedTabs()}>
                {(tab) => (
                  <div class="link-row">
                    <span class="link-row-glyph" aria-hidden="true">
                      <TerminalIcon />
                    </span>
                    <span class="link-row-label">{tab.label}</span>
                    <button
                      type="button"
                      class="link-row-focus"
                      title={`Focus ${tab.label}`}
                      aria-label={`Focus ${tab.label}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onFocusTab(tab.sid);
                      }}
                    >
                      →
                    </button>
                    <button
                      type="button"
                      class="link-row-unlink"
                      title={`Unlink ${tab.label}`}
                      aria-label={`Unlink ${tab.label}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        unlinkProjectFromTab(props.item.slug, tab.sid);
                      }}
                    >
                      ×
                    </button>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </div>
      </Show>
    </article>
  );
}
