import { For, Show } from 'solid-js';
import type { Project } from '@shared/types';
import { Caret } from '../../icons';
import { nextIndicator } from './data';
import { NextIcon } from './icons';
import {
  type ChildGroup,
  type FamilyIndex,
  groupLabel,
  groupWaitsForUser,
  type SectionTree,
} from './tree';

/** Counts the children of a project by status. Each count opens and closes its own. */
export function ChildrenLine(props: {
  groups: readonly ChildGroup[];
  nodes: SectionTree['nodes'];
  isOpen: (group: ChildGroup) => boolean;
  isHeldOpen: (group: ChildGroup) => boolean;
  onToggle: (group: ChildGroup) => void;
}) {
  return (
    <div class="children-line">
      <For each={props.groups.map((group) => group.key)}>
        {(key) => {
          const group = (): ChildGroup => props.groups.find((other) => other.key === key)!;
          return (
            <button
              type="button"
              class="child-count"
              classList={{ 'held-open': props.isHeldOpen(group()) }}
              data-status={key}
              aria-expanded={props.isOpen(group())}
              aria-disabled={props.isHeldOpen(group()) ? 'true' : undefined}
              title={props.isHeldOpen(group()) ? 'Held open by the filter' : undefined}
              onClick={() => props.onToggle(group())}
            >
              <Caret expanded={props.isOpen(group())} />
              <span class="child-count-dot" aria-hidden="true" />
              {groupLabel(group())}
              <Show when={!props.isOpen(group()) && groupWaitsForUser(group(), props.nodes)}>
                <NextIcon
                  state="user"
                  label="One of them waits for you"
                  tooltip="One of them waits for you"
                />
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}

/** Children that are no cards of this section, one short line each. */
export function ChildLines(props: {
  projects: readonly Project[];
  bySlug: FamilyIndex['bySlug'];
  onOpen: (project: Project) => void;
}) {
  return (
    <div class="other-children">
      <For each={props.projects}>
        {(child) => (
          <button
            type="button"
            class="project-line other-child"
            title={`Open ${child.title}`}
            onClick={() => props.onOpen(child)}
          >
            <span class="project-line-label">{child.title}</span>
            <Show when={nextIndicator(child, props.bySlug)}>
              {(indicator) => (
                <NextIcon
                  state={indicator().state}
                  label={indicator().label}
                  tooltip={indicator().tooltip}
                />
              )}
            </Show>
            <LineStatus status={child.status} />
          </button>
        )}
      </For>
    </div>
  );
}

export function LineStatus(props: { status: string }) {
  return (
    <span class="project-line-status" data-status={props.status}>
      {props.status}
    </span>
  );
}
