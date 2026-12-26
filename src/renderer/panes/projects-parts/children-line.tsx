import { createSignal, For, Show } from 'solid-js';
import type { Project } from '@shared/types';
import { Caret } from '../../icons';
import { readCollapseMap, writeCollapseEntry } from './data';
import { otherChildrenLabel } from './tree';

/** The fold that ends a family: its direct children absent from the section.
 *  Closed at first; its state is stored per section, like the sections' own. */
export function OtherChildren(props: {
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

export function LineStatus(props: { status: string }) {
  return (
    <span class="project-line-status" data-status={props.status}>
      {props.status}
    </span>
  );
}
