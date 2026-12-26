import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import type { ActionTemplate, Project } from '@shared/types';
import { Caret } from '../../icons';
import { Card, type OpenProject } from './card';
import { overStatus } from './card-drag';
import { LineStatus, OtherChildren } from './children-line';
import { type Group, readCollapseMap, writeCollapseEntry } from './data';
import { buildSectionTree, type FamilyIndex, type SectionTree, type TreeNode } from './tree';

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
