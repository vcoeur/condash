import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { Portal } from 'solid-js/web';
import type { Agent, TermDeath } from '@shared/types';
import { isAbnormalDeath } from '@shared/term-death-shape';
import { RefreshIcon, TerminalIcon } from '../icons';
import { closeMenus, createDropdownMenu } from '../dropdown-menu';
import { focusedField, rememberFocus } from '../modal-helpers';
import { SpawnDropdown } from './column-parts/spawn-dropdown';
import { TabMenu } from './column-parts/tab-menu';
import type { DragDropController } from './drag-drop';
import { linkedProjectsOf, unlinkAllForTab, unlinkProjectFromTab } from '../link-store';
import { isTabMenuOpen, placeAfterMove, tabElement, tabForKey, type TabMove } from './tab-strip';
import { type Column, displayName, type Tab, type TabPress } from './types';

/** Compact memory label for the per-tab meter. Tab scopes are GB-scale, so this
 *  stays short ("6.2G"), dropping to MB only below ~100 MB. */
function formatMem(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 0.1) return `${gb.toFixed(1)}G`;
  return `${Math.round(bytes / 1024 ** 2)}M`;
}

/** True once a scoped tab is within 80% of its hard cap — the early-warning
 *  band before the cgroup OOM kills it. */
function memWarn(tab: Tab): boolean {
  return (
    tab.memBytes !== undefined &&
    tab.memMaxBytes !== undefined &&
    tab.memBytes / tab.memMaxBytes >= 0.8
  );
}

/** Native-tooltip text for the tab meter. */
function memTitle(tab: Tab): string {
  if (tab.memBytes === undefined) return '';
  const used = formatMem(tab.memBytes);
  if (tab.memMaxBytes === undefined) return `Memory: ${used}`;
  return (
    `Memory: ${used} of ${formatMem(tab.memMaxBytes)} cap` +
    (memWarn(tab) ? ' — approaching cap; this tab will be killed at the cap' : '')
  );
}

/** The verdict of a tab whose row is kept on screen after its end. */
function abnormalDeath(tab: Tab): TermDeath | undefined {
  return tab.death && isAbnormalDeath(tab.death) ? tab.death : undefined;
}

/** Very short verdict text for the tab strip, where horizontal room is scarce.
 *  The full sentence lives in the tooltip. */
function shortDeathLabel(death: TermDeath): string {
  switch (death.kind) {
    case 'oom-cap':
    case 'oom-pressure':
      return 'OOM';
    case 'killed':
      return 'killed';
    case 'signal':
      return death.signal !== undefined ? `sig ${death.signal}` : 'signal';
    case 'failed':
      return `exit ${death.exitCode ?? '?'}`;
    // A `stopped` row only survives long enough to render when the OOM killer
    // fired during the stop — an ordinary stop auto-closes. That is the one
    // thing worth showing about it.
    case 'stopped':
      return 'OOM';
    default:
      return '';
  }
}

/** Native-tooltip text spelling out the verdict and the evidence behind it —
 *  the difference between "hit its own cap" and "killed by the system under
 *  pressure" is the distinction the whole feature exists to draw, so it is
 *  stated in words rather than left to the reader. */
function deathTitle(death: TermDeath): string {
  const parts = [death.label];
  if (death.kind === 'oom-cap') {
    parts.push('This tab exceeded its own memory cap and its cgroup OOM killer stopped it.');
  } else if (death.kind === 'oom-pressure') {
    parts.push(
      'The system killed this tab under memory pressure while it was being throttled — ' +
        'it did not reach its own cap.',
    );
  }
  if (death.exitCode !== undefined) parts.push(`Exit code ${death.exitCode}.`);
  return parts.join(' ');
}

export interface TerminalColumnProps {
  col: Column;
  tabs: Tab[];
  activeId: string | null;
  isActiveColumn: boolean;
  renamingId: string | null;
  /** Configured agents (the `agents` settings list). One menu item each, in
   *  config order, alongside the "New shell" option. */
  agents: readonly Agent[];
  /** True when the surrounding pane is currently visible. Drives the Terminal
   *  button. */
  paneOpen: boolean;
  onTogglePane: () => void;
  toggleDisabled: boolean;
  dnd: DragDropController;
  /** Shared by the columns, which write it. */
  press: TabPress;
  /** Refs for the xterm host (one per column; the parent stashes them so
   *  it can re-parent xterm elements on column moves). */
  registerHost: (col: Column, el: HTMLDivElement) => void;
  onActivateColumn: (col: Column) => void;
  onActivateTab: (col: Column, id: string) => void;
  onRequestRename: (id: string) => void;
  onCommitRename: (id: string, value: string) => void;
  onCancelRename: () => void;
  /** The name field closed and left the focus on nothing. */
  onRenameEnd: () => void;
  /** An action of the menu of a tab is done, and a terminal, or nothing, had the focus before. */
  onReturnToTerminal: () => void;
  /** With `keepFocus`, the focus was on the tab and stays in the strip. */
  onCloseTab: (id: string, keepFocus: boolean) => void;
  /** Move a tab from its menu. With `keepFocus`, the focus stays on the tab. */
  onMoveTab: (id: string, move: TabMove, keepFocus: boolean) => void;
  onSpawnShell: (col: Column, agentId: string | null) => void;
  onSaveBuffer: (col: Column) => void;
  onOpenSearch: (col: Column) => void;
  /** Repaint a specific tab (active-tab in-title button + Refresh context-menu
   *  item); promotes it to active first so there is a live terminal to redraw.
   *  Nudges the pty size so the program redraws — clears a half-frame left by
   *  the hidden-tab serialize/hydrate round-trip. */
  onRefreshTab: (id: string) => void;
  /** Relaunch an abnormally-exited tab in place — same cwd, command, and column.
   *  Only reachable from a dead tab's row, which is kept on screen precisely so
   *  this is possible. */
  onRestartTab: (id: string) => void;
}

/** One column of the bottom terminal pane: tab strip on top + xterm host
 *  underneath. The xterm canvases themselves are appended to the host
 *  imperatively by the parent (so they can be re-parented across columns
 *  on drag-drop without losing their buffer). */
export function TerminalColumn(props: TerminalColumnProps) {
  // Each change of a tab makes a new object: the rows are keyed by id, so that a row,
  // with its name field, its drag and its hover, stays in place.
  const tabIds = createMemo(() => props.tabs.map((tab) => tab.id));
  /** The tab of a row; the last one known while a closed tab loses its row. */
  const tabOf = (id: string): (() => Tab) =>
    createMemo<Tab>((last) => props.tabs.find((tab) => tab.id === id) ?? last!);

  // The strip is one Tab stop: the tab that has the focus, else the selected one.
  const [focusedId, setFocusedId] = createSignal<string | null>(null);
  const tabStop = (): string | undefined =>
    [focusedId(), props.activeId].find((id) => id && tabIds().includes(id)) ?? tabIds()[0];
  // The mouse selects a tab and never focuses it, or its terminal would lose the keys.
  const [isPressed, setIsPressed] = createSignal(false);
  const refuseMouseFocus = (event: MouseEvent): void => {
    // A middle click does nothing on a tab, so it takes the focus from nothing either. In
    // the name field, it pastes.
    if (event.button === 1 && event.target !== focusedField()) event.preventDefault();
    setIsPressed(true);
    setTimeout(() => setIsPressed(false));
  };

  const ctxMenu = createDropdownMenu({ align: 'left' });
  const [ctxTabId, setCtxTabId] = createSignal<string | null>(null);
  const ctxTab = (): Tab | undefined => props.tabs.find((tab) => tab.id === ctxTabId());
  // A window that opens hides the terminal without `hideTerminal`. A closed menu has no
  // focus left to give back.
  createEffect(
    on(
      () => props.paneOpen,
      (isOpen) => !isOpen && ctxMenu.isOpen() && ctxMenu.close(),
      { defer: true },
    ),
  );
  /** Whether the menu was opened with the keyboard, from its tab, which keeps the focus. */
  let openedFromTab = false;
  const openMenuFromTab = (id: string): void => {
    const { left, bottom } = tabElement(id)!.getBoundingClientRect();
    openedFromTab = true;
    props.press.focusBefore = { wasInTerminal: false, element: () => tabElement(id) };
    setCtxTabId(id);
    ctxMenu.openAt(left, bottom, () => tabElement(id), true);
  };
  // A press on a tab takes the focus off what had it. While the menu of a tab is open, an
  // earlier press has done so.
  const startPress = (): void => {
    if (!isTabMenuOpen()) props.press.focusBefore = rememberFocus();
  };
  const runOnTab = (action: (id: string) => void): void => {
    const id = ctxTabId();
    ctxMenu.close();
    if (id) action(id);
  };
  /** Run an action that asks for nothing new: the focus goes back to what had it. */
  const runInPlace = (action: (id: string) => void): void =>
    runOnTab((id) => {
      if (props.press.focusBefore?.wasInTerminal) props.onReturnToTerminal();
      action(id);
    });
  /** Run an action that places the focus itself, but not in a hidden terminal: what had it
   *  then gets it back. */
  const runElsewhere = (action: (id: string) => void): void => {
    if (props.paneOpen) props.press.focusBefore = undefined;
    runOnTab(action);
  };

  // The end of a rename changes the width of its tab: a press that ends it must first reach
  // what is under the pointer.
  let isPointerDown = false;
  let afterPress: (() => void) | undefined;
  const trackPointer = (event: PointerEvent): void => {
    isPointerDown = event.type === 'pointerdown';
    if (isPointerDown || !afterPress) return;
    setTimeout(afterPress);
    afterPress = undefined;
  };
  for (const type of ['pointerdown', 'pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, trackPointer, true);
    onCleanup(() => window.removeEventListener(type, trackPointer, true));
  }

  let renamedFromTab = false;
  const startRename = (id: string, fromTab: boolean): void => {
    renamedFromTab = fromTab;
    props.onRequestRename(id);
  };
  const leaveRename = (id: string): void => {
    if (renamedFromTab) tabElement(id)?.focus();
    else props.onRenameEnd();
  };

  const handleTabKey = (event: KeyboardEvent, id: string): void => {
    // The buttons and the name field of the tab keep their keys.
    if (event.target !== event.currentTarget) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const isMenuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    if (event.shiftKey && !isMenuKey) return;
    const next = tabForKey(tabIds(), id, event.key);
    if (isMenuKey) openMenuFromTab(id);
    else if (event.key === 'F2') startRename(id, true);
    else if (event.key === 'Enter' || event.key === ' ') props.onActivateTab(props.col, id);
    else if (next) tabElement(next)?.focus();
    else return;
    event.preventDefault();
  };

  // Hover popover listing the projects the tab under the cursor is linked to.
  // Unlinked tabs keep the plain native title tooltip.
  const [hoveredId, setHoveredId] = createSignal<string | null>(null);
  const hovered = (): Tab | undefined => props.tabs.find((tab) => tab.id === hoveredId());
  const [hoverAt, setHoverAt] = createSignal<{ top: number; left: number } | null>(null);
  const popoverRelevant = (id: string): boolean => linkedProjectsOf(id).length > 0;
  const openTabPopover = (id: string, el: HTMLElement): void => {
    if (!popoverRelevant(id)) return;
    const rect = el.getBoundingClientRect();
    setHoveredId(id);
    setHoverAt({ top: rect.bottom + 4, left: rect.left });
  };

  return (
    <div class="terminal-column" classList={{ active: props.isActiveColumn }}>
      <div class="terminal-header">
        {/* Outside `.terminal-tabs`, so no number of tabs can push it away. */}
        <Show when={props.col === 'left'}>
          <button
            type="button"
            class="nav-toggle"
            classList={{ active: props.paneOpen }}
            aria-pressed={props.paneOpen}
            aria-label="Terminal"
            title="Terminal"
            disabled={props.toggleDisabled}
            onClick={() => props.onTogglePane()}
          >
            <TerminalIcon />
          </button>
        </Show>
        <div
          class="terminal-tabs"
          classList={{
            'drop-strip-target':
              props.dnd.draggingId() !== null &&
              props.dnd.dropTarget().column === props.col &&
              props.dnd.dropTarget().id === null,
          }}
          onDragOver={(e) => props.dnd.onDragOverStrip(e, props.col)}
          onDragLeave={(e) => props.dnd.onDragLeaveStrip(e, props.col)}
          onDrop={(e) => props.dnd.onDropOnStrip(e, props.col)}
          onClick={() => props.onActivateColumn(props.col)}
        >
          <div class="terminal-tab-list" role="tablist" aria-label="Terminal tabs">
            <For each={tabIds()}>
              {(id) => {
                const tab = tabOf(id);
                // The first click of a double-click selects the tab, and Refresh then
                // appears under the pointer: the second click is not for it.
                let isLastClickOnTab = false;
                return (
                  <div
                    class={`terminal-tab app-pill-${tab().colorSlot ?? 0}`}
                    data-sid={id}
                    role="tab"
                    aria-selected={id === props.activeId}
                    aria-label={[displayName(tab()), abnormalDeath(tab())?.label]
                      .filter(Boolean)
                      .join(', ')}
                    tabindex={isPressed() ? undefined : id === tabStop() ? 0 : -1}
                    classList={{
                      active: id === props.activeId,
                      exited: tab().exited !== undefined,
                      renaming: id === props.renamingId,
                      dragging: props.dnd.draggingId() === id,
                      'drop-before':
                        props.dnd.dropTarget().id === id &&
                        props.dnd.draggingId() !== null &&
                        props.dnd.draggingId() !== id,
                    }}
                    draggable={id !== props.renamingId}
                    onDragStart={(e) => {
                      // A menu closes on a click, and a drag makes none.
                      closeMenus();
                      props.dnd.onDragStart(e, id);
                    }}
                    onDragEnd={() => {
                      const isDropped = props.dnd.draggingId() === null;
                      props.dnd.onDragEndTab();
                      if (!isDropped) props.press.focusBefore?.element()?.focus();
                    }}
                    onDragOver={(e) => props.dnd.onDragOverTab(e, id, props.col)}
                    onDrop={(e) => props.dnd.onDropOnTab(e, id, props.col)}
                    onClick={(e) => {
                      e.stopPropagation();
                      isLastClickOnTab = true;
                      props.onActivateTab(props.col, id);
                    }}
                    onKeyDown={(e) => handleTabKey(e, id)}
                    onFocusIn={(e) => setFocusedId(e.target === e.currentTarget ? id : null)}
                    onFocusOut={() => setFocusedId(null)}
                    onPointerDown={startPress}
                    onMouseDown={refuseMouseFocus}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      // The menu key comes here too, with no mouse button.
                      if (e.button === -1) return openMenuFromTab(id);
                      openedFromTab = false;
                      setCtxTabId(id);
                      // Only while it is open: later, a key held there is no longer its own.
                      ctxMenu.openAt(e.clientX, e.clientY, () =>
                        ctxMenu.isOpen() ? props.press.focusBefore?.element() : undefined,
                      );
                    }}
                    onDblClick={() => startRename(id, false)}
                    onMouseEnter={(e) => openTabPopover(id, e.currentTarget)}
                    onMouseLeave={() => setHoveredId(null)}
                    // When the tab has linked projects, the hover popover replaces
                    // the native tooltip (showing both would stack two). Otherwise lead with the full
                    // title so a hover reveals truncated text, and append the cwd
                    // when the shell reported one.
                    title={
                      popoverRelevant(id)
                        ? undefined
                        : tab().cwd
                          ? `${displayName(tab())} — ${tab().cwd}`
                          : displayName(tab())
                    }
                  >
                    <Show
                      when={tab().busy && tab().exited === undefined && id !== props.renamingId}
                    >
                      <span class="terminal-tab-busy" aria-hidden="true" />
                    </Show>
                    <Show
                      when={id === props.renamingId}
                      fallback={
                        <span class="terminal-tab-label" data-name={displayName(tab())}>
                          {displayName(tab())}
                        </span>
                      }
                    >
                      <input
                        class="terminal-tab-rename"
                        type="text"
                        // Read once: a new title must not replace what is typed.
                        value={untrack(() => displayName(tab()))}
                        ref={(el) => queueMicrotask(() => el && (el.focus(), el.select()))}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={(e) => {
                          const { value } = e.currentTarget;
                          const commit = (): void => {
                            // Escape removes the field, which blurs it too.
                            if (id !== props.renamingId) return;
                            props.onCommitRename(id, value);
                            if (!e.relatedTarget) props.onRenameEnd();
                          };
                          if (isPointerDown) afterPress = commit;
                          else commit();
                        }}
                        onKeyDown={(e) => {
                          // Enter and Escape answer the input method while it composes.
                          if (e.isComposing) {
                            e.stopPropagation();
                            return;
                          }
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.currentTarget.blur();
                            if (renamedFromTab) leaveRename(id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            props.onCancelRename();
                            leaveRename(id);
                          }
                          e.stopPropagation();
                        }}
                      />
                    </Show>
                    <Show
                      when={
                        tab().exited === undefined &&
                        tab().memBytes !== undefined &&
                        id !== props.renamingId
                      }
                    >
                      <span
                        class="terminal-tab-mem"
                        classList={{ warn: memWarn(tab()) }}
                        title={memTitle(tab())}
                      >
                        {formatMem(tab().memBytes!)}
                      </span>
                    </Show>
                    {/* Death verdict — the whole reason an abnormally-exited row is
                     *  kept on screen. Without it a killed tab was indistinguishable
                     *  from one the user closed. */}
                    <Show when={abnormalDeath(tab())}>
                      {(death) => (
                        <span
                          class="terminal-tab-death"
                          classList={{ oom: death().kind.startsWith('oom-') }}
                          title={deathTitle(death())}
                        >
                          {shortDeathLabel(death())}
                        </span>
                      )}
                    </Show>
                    <Show when={abnormalDeath(tab())}>
                      <button
                        type="button"
                        class="terminal-tab-restart"
                        tabindex={-1}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onRestartTab(id);
                        }}
                        onDblClick={(e) => e.stopPropagation()}
                        title="Relaunch this session (same command and directory)"
                        aria-label="Restart terminal"
                      >
                        Restart
                      </button>
                    </Show>
                    {/* In every live tab but shown on the selected one only: the tabs
                     *  wrap, so a tab that grew when selected could change the height
                     *  of the terminal. Out of the Tab order: the menu has it too. */}
                    <Show when={tab().exited === undefined && id !== props.renamingId}>
                      <button
                        type="button"
                        class="terminal-tab-refresh"
                        tabindex={-1}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (e.detail > 1 && isLastClickOnTab) return;
                          isLastClickOnTab = false;
                          props.onRefreshTab(id);
                        }}
                        onDblClick={(e) => {
                          if (!isLastClickOnTab) e.stopPropagation();
                        }}
                        title="Repaint this terminal (fixes a stale buffer after tab-switch)"
                        aria-label="Refresh terminal"
                      >
                        <RefreshIcon />
                      </button>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
          <Show when={hovered()}>
            {(tab) => (
              <Portal>
                <div
                  class="terminal-tab-popover portal"
                  style={{ top: `${hoverAt()?.top ?? 0}px`, left: `${hoverAt()?.left ?? 0}px` }}
                >
                  <div class="terminal-tab-popover-title">{displayName(tab())}</div>
                  <Show when={linkedProjectsOf(tab().id).length > 0}>
                    <div class="terminal-tab-popover-links">
                      <div class="terminal-tab-popover-links-head">Linked projects</div>
                      <ul class="terminal-tab-popover-links-list">
                        <For each={linkedProjectsOf(tab().id)}>
                          {(project) => (
                            <li>
                              <span class="terminal-tab-popover-links-slug">{project.slug}</span>
                            </li>
                          )}
                        </For>
                      </ul>
                    </div>
                  </Show>
                  <Show when={tab().cwd}>
                    <div class="terminal-tab-popover-cwd">{tab().cwd}</div>
                  </Show>
                </div>
              </Portal>
            )}
          </Show>
          <SpawnDropdown
            agents={props.agents}
            onSpawn={(id) => props.onSpawnShell(props.col, id)}
          />
        </div>
        <div class="terminal-header-actions">
          <button
            type="button"
            class="terminal-header-action"
            data-label="find"
            onClick={(e) => {
              e.stopPropagation();
              props.onOpenSearch(props.col);
            }}
            title="Find in buffer (Ctrl+F)"
            aria-label="Find"
          >
            Find
          </button>
          <button
            type="button"
            class="terminal-header-action"
            data-label="save"
            onClick={(e) => {
              e.stopPropagation();
              props.onSaveBuffer(props.col);
            }}
            title="Save the active terminal buffer to a file"
            aria-label="Save buffer"
          >
            Save
          </button>
        </div>
      </div>
      <div class="terminal-host" ref={(el) => props.registerHost(props.col, el)} />
      <Show when={ctxMenu.isOpen() && ctxTab()}>
        {(tab) => (
          <TabMenu
            position={ctxMenu.anchor()!}
            sid={tab().id}
            ref={ctxMenu.setMenu}
            column={props.col}
            canRestart={!!abnormalDeath(tab())}
            canMove={(move) => placeAfterMove(props.tabs, tab().id, move) !== null}
            linkedProjects={linkedProjectsOf(tab().id)}
            onRename={() => runElsewhere((id) => startRename(id, openedFromTab))}
            onRefresh={() => runElsewhere(props.onRefreshTab)}
            onRestart={() => runElsewhere(props.onRestartTab)}
            onMove={(move) => runElsewhere((id) => props.onMoveTab(id, move, openedFromTab))}
            onUnlink={(slug) => runInPlace((id) => unlinkProjectFromTab(slug, id))}
            onUnlinkAll={() => runInPlace(unlinkAllForTab)}
            onClose={() => runInPlace((id) => props.onCloseTab(id, openedFromTab))}
          />
        )}
      </Show>
    </div>
  );
}
