import { createResource, For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { OpenWithSlotKey, OpenWithSlots, RepoEntry, Worktree } from '@shared/types';
import { createTooltipAge } from '../../age';
import { createDropdownMenu } from '../../dropdown-menu';
import {
  ChevronDownIcon,
  FolderIcon,
  IconExternal,
  RunIcon,
  StopIcon,
  TerminalIcon,
} from '../../icons';
import { LAUNCHER_GLYPH, LAUNCHER_SLOTS } from './data';

/**
 * Per-branch action group. Two direct buttons — Run and Open shell in the
 * condash terminal tab — plus a chevron that toggles the open_with menu.
 * The menu carries every configured launcher (main IDE, secondary IDE,
 * external terminal) plus the OS file manager entry. The dropdown is
 * rendered as a `position: fixed` overlay anchored to the trigger to
 * escape the parent's stacking context, fixing the long-standing "menu
 * hides under neighbouring cards" bug.
 */
export function BranchActions(props: {
  repo: RepoEntry;
  worktree: Worktree;
  slots: OpenWithSlots;
  hasRun: boolean;
  /** True when this branch row owns the currently live session — drives
   * the run-vs-stop swap so the user controls the running process from
   * the row that actually represents it. */
  running: boolean;
  onOpen: (path: string) => void;
  onPull: (path: string) => void;
  onLaunch: (slot: OpenWithSlotKey, path: string) => void;
  onRun: (repo: RepoEntry, worktree?: Worktree) => void;
  onStop: (repo: RepoEntry) => void;
  onOpenInTerm: (repo: RepoEntry, worktree: Worktree) => void;
}) {
  const menu = createDropdownMenu();

  const launcherEntries = (): OpenWithSlotKey[] =>
    LAUNCHER_SLOTS.filter((slot) => !!props.slots[slot]);

  // "Pull branch" only makes sense for a real git checkout sitting on a
  // branch — hidden for a missing path, a plain (non-git) directory, or a
  // detached HEAD (no branch to fast-forward).
  const canPull = (): boolean =>
    !props.repo.missing && props.repo.isGit !== false && props.worktree.branch != null;

  // Fire the open-PR lookup only while the menu is open, and only for a real
  // git branch (same eligibility as canPull). The source returns null
  // otherwise, so createResource skips the `gh` call. The main process TTL-
  // caches by (path, branch), so reopening the same card's menu is instant.
  const prLookupSource = (): { path: string; branch: string } | null => {
    if (!menu.isOpen()) return null;
    const branch = props.worktree.branch;
    if (props.repo.missing || props.repo.isGit === false || branch == null) return null;
    return { path: props.worktree.path, branch };
  };
  const [pullRequest] = createResource(prLookupSource, (src) =>
    window.condash.lookupPullRequest(src.path, src.branch),
  );

  const pullRequestAge = createTooltipAge();

  const runName = (): string => {
    const branch = props.worktree.branch;
    return branch ? `${props.repo.name} on ${branch}` : props.repo.name;
  };
  const runTitle = (): string => {
    if (props.running) return `Stop the running session for ${props.repo.name}`;
    if (props.worktree.primary) return 'Run configured run: command';
    return `Run configured run: command in ${props.worktree.branch ?? '(no branch)'}`;
  };

  return (
    <div class="branch-actions">
      <Show when={props.hasRun}>
        {/* One button for both, so that it keeps the focus as the run starts or stops. */}
        <button
          class="repo-action"
          classList={{ run: !props.running, stop: props.running }}
          onClick={() =>
            props.running ? props.onStop(props.repo) : props.onRun(props.repo, props.worktree)
          }
          disabled={!props.running && props.repo.missing}
          title={runTitle()}
          aria-label={`${props.running ? 'Stop' : 'Run'} ${runName()}`}
        >
          <Show when={props.running} fallback={<RunIcon />}>
            <StopIcon />
          </Show>
        </button>
      </Show>
      <button
        class="repo-action icon"
        onClick={() => props.onOpenInTerm(props.repo, props.worktree)}
        disabled={props.repo.missing}
        title="Open shell in condash terminal tab"
        aria-label="Open in terminal tab"
      >
        <TerminalIcon />
      </button>
      <button
        ref={menu.setTrigger}
        class="repo-action icon"
        onClick={menu.toggle}
        aria-haspopup="menu"
        aria-expanded={menu.isOpen()}
        title="Open with…"
        aria-label="Open with…"
      >
        <ChevronDownIcon />
      </button>
      <Show when={menu.isOpen() && menu.anchor()}>
        {/* Portal to document.body so the menu escapes `.repo-row.card`'s
         *  `contain: layout paint` — that containment makes the card a
         *  containing block for `position: fixed` and clips descendants to
         *  its padding box, so the menu was mispositioned and unpaintable. */}
        <Portal>
          <div
            ref={menu.setMenu}
            class="branch-action-menu portal"
            role="menu"
            style={{
              top: `${menu.anchor()!.top}px`,
              left: `${menu.anchor()!.left}px`,
            }}
          >
            <For each={launcherEntries()}>
              {(slot) => (
                <button
                  class="branch-action-menu-item"
                  role="menuitem"
                  onClick={() => {
                    menu.close();
                    props.onLaunch(slot, props.worktree.path);
                  }}
                >
                  <span class="glyph">{LAUNCHER_GLYPH[slot]}</span>
                  <span>{props.slots[slot]!.label}</span>
                </button>
              )}
            </For>
            <button
              class="branch-action-menu-item"
              role="menuitem"
              disabled={props.repo.missing}
              onClick={() => {
                menu.close();
                props.onOpen(props.worktree.path);
              }}
            >
              <span class="glyph">
                <FolderIcon />
              </span>
              <span>Open in file manager</span>
            </button>
            <Show when={canPull()}>
              <button
                class="branch-action-menu-item"
                role="menuitem"
                title="Fast-forward this branch to its upstream (git pull --ff-only)"
                onClick={() => {
                  menu.close();
                  props.onPull(props.worktree.path);
                }}
              >
                <span class="glyph">↓</span>
                <span>Pull branch</span>
              </button>
            </Show>
            <Show when={pullRequest()}>
              {(pr) => (
                <button
                  class="branch-action-menu-item"
                  role="menuitem"
                  title={`${pr().isDraft ? 'Draft PR' : 'Open PR'} #${pr().number}: ${pr().title} — ${pullRequestAge.checked(pr().checkedAt)}`}
                  {...pullRequestAge.events}
                  onClick={() => {
                    menu.close();
                    void window.condash.openExternal(pr().url);
                  }}
                >
                  <span class="glyph">
                    <IconExternal />
                  </span>
                  <span>
                    Open PR #{pr().number}
                    {pr().isDraft ? ' (draft)' : ''}
                  </span>
                </button>
              )}
            </Show>
          </div>
        </Portal>
      </Show>
    </div>
  );
}
