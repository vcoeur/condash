import { For, type JSX, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { TabMove } from '../tab-strip';
import type { Column } from '../types';

export interface TabMenuProps {
  position: { top: number; left: number };
  ref: (element: HTMLDivElement) => void;
  sid: string;
  /** The column of the tab. */
  column: Column;
  /** Whether the session ended on its own and can be started again. */
  canRestart: boolean;
  canMove: (move: TabMove) => boolean;
  linkedProjects: { slug: string }[];
  onRename: () => void;
  onRefresh: () => void;
  onRestart: () => void;
  onMove: (move: TabMove) => void;
  onUnlink: (slug: string) => void;
  onUnlinkAll: () => void;
  onClose: () => void;
}

/** The menu of a terminal tab. In a portal, or the strip would clip it. */
export function TabMenu(props: TabMenuProps) {
  const moves: { move: TabMove; label: () => string }[] = [
    { move: 'left', label: () => 'Move left' },
    { move: 'right', label: () => 'Move right' },
    {
      move: 'column',
      label: () => `Move to the ${props.column === 'left' ? 'right' : 'left'} column`,
    },
  ];
  return (
    <Portal>
      <div
        ref={props.ref}
        class="terminal-tab-context-menu portal"
        role="menu"
        data-sid={props.sid}
        style={{ top: `${props.position.top}px`, left: `${props.position.left}px` }}
      >
        <Entry onChoose={props.onRename}>Rename</Entry>
        <Entry onChoose={props.onRefresh}>Refresh</Entry>
        <Show when={props.canRestart}>
          <Entry onChoose={props.onRestart}>Restart</Entry>
        </Show>
        <For each={moves}>
          {({ move, label }) => (
            <Show when={props.canMove(move)}>
              <Entry onChoose={() => props.onMove(move)}>{label()}</Entry>
            </Show>
          )}
        </For>
        {/* One entry per linked project, and one for all when there are several. */}
        <Show when={props.linkedProjects.length > 0}>
          <div class="terminal-tab-context-menu-separator" role="separator" />
          <div class="terminal-tab-context-menu-label">Linked projects</div>
          <For each={props.linkedProjects}>
            {(project) => (
              <Entry danger onChoose={() => props.onUnlink(project.slug)}>
                Unlink from {project.slug}
              </Entry>
            )}
          </For>
          <Show when={props.linkedProjects.length > 1}>
            <Entry danger onChoose={props.onUnlinkAll}>
              Unlink all projects ({props.linkedProjects.length})
            </Entry>
          </Show>
          <div class="terminal-tab-context-menu-separator" role="separator" />
        </Show>
        <Entry danger onChoose={props.onClose}>
          Close
        </Entry>
      </div>
    </Portal>
  );
}

function Entry(props: { danger?: boolean; onChoose: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      class="terminal-tab-context-menu-item"
      classList={{ danger: props.danger }}
      role="menuitem"
      onClick={() => props.onChoose()}
    >
      {props.children}
    </button>
  );
}
