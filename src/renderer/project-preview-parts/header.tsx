import { createMemo, createSignal, For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { ActionTemplate, Project } from '@shared/types';
import { KNOWN_STATUSES } from '@shared/types';
import { shortSlug } from '@shared/projects';
import { appPillText } from '@shared/app-color';
import { KindGlyph } from '../panes/projects';
import { nextIndicator } from '../panes/projects-parts/data';
import { NextIcon } from '../panes/projects-parts/icons';
import { ChevronDownIcon, MoreIcon, TerminalIcon } from '../icons';
import { ActionDropdownButton } from '../action-dropdown-button';
import { Button, IconButton } from '../actions';
import { createDropdownMenu } from '../dropdown-menu';
import { latestLinkedTab } from '../link-store';
import { ProjectExportDialog } from '../project-export/dialog';
import { projectDay, stepProgress } from './data';

const STATUS_OPTIONS: readonly string[] = ['now', 'review', 'later', 'backlog', 'done'];

/** Project.path is the README path; the directory is its parent. */
function projectDir(readmePath: string): string {
  return readmePath.replace(/\/README\.md$/i, '');
}

export function isKnownStatus(status: string): boolean {
  return (KNOWN_STATUSES as readonly string[]).includes(status);
}

function StatusMenu(props: {
  project: Project;
  onScreen: boolean;
  onChange: (status: string) => void;
}) {
  const menu = createDropdownMenu({ onScreen: () => props.onScreen });
  const known = (): boolean => isKnownStatus(props.project.status);
  return (
    <>
      <button
        type="button"
        ref={menu.setTrigger}
        class="status-select"
        classList={{
          warn: !known(),
          [`status-${props.project.status}`]: known(),
          open: menu.isOpen(),
        }}
        onClick={menu.toggle}
        title="Click to change status"
        aria-label={`Status of ${props.project.title}: ${props.project.status}`}
        aria-haspopup="listbox"
        aria-expanded={menu.isOpen()}
      >
        <Show when={known()} fallback={<span>!? {props.project.status}</span>}>
          <span class="status-select-dot" aria-hidden="true" />
          <span class="status-select-label">{props.project.status}</span>
        </Show>
        <span class="status-select-chevron" aria-hidden="true">
          <ChevronDownIcon />
        </span>
      </button>
      <Show when={menu.isOpen() && menu.anchor()}>
        <Portal>
          <div
            ref={menu.setMenu}
            class="status-menu"
            role="listbox"
            style={{ top: `${menu.anchor()!.top}px`, left: `${menu.anchor()!.left}px` }}
          >
            <For each={STATUS_OPTIONS}>
              {(option) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={props.project.status === option}
                  class="status-menu-item"
                  classList={{
                    active: props.project.status === option,
                    [`status-${option}`]: true,
                  }}
                  onClick={() => {
                    menu.close();
                    if (props.project.status !== option) props.onChange(option);
                  }}
                >
                  <span class="status-menu-dot" aria-hidden="true" />
                  <span class="status-menu-label">{option}</span>
                </button>
              )}
            </For>
          </div>
        </Portal>
      </Show>
    </>
  );
}

interface MoreAction {
  label: string;
  title: string;
  run: () => void;
}

function MoreMenu(props: { actions: MoreAction[]; onScreen: boolean }) {
  const menu = createDropdownMenu({ onScreen: () => props.onScreen });
  return (
    <>
      <IconButton
        type="button"
        ref={menu.setTrigger}
        title="More"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={menu.isOpen()}
        onClick={menu.toggle}
      >
        <MoreIcon />
      </IconButton>
      <Show when={menu.isOpen() && menu.anchor()}>
        <Portal>
          <div
            ref={menu.setMenu}
            class="action-dropdown-menu project-more-menu"
            role="menu"
            style={{ top: `${menu.anchor()!.top}px`, left: `${menu.anchor()!.left}px` }}
          >
            <For each={props.actions}>
              {(action) => (
                <button
                  type="button"
                  role="menuitem"
                  class="action-dropdown-menu-item"
                  title={action.title}
                  onClick={() => {
                    menu.close();
                    action.run();
                  }}
                >
                  {action.label}
                </button>
              )}
            </For>
          </div>
        </Portal>
      </Show>
    </>
  );
}

/** One segment per step, or one plain bar when there are too many to tell apart. */
function StepBeam(props: { project: Project }) {
  const progress = () => stepProgress(props.project.stepCounts);
  return (
    <Show when={progress().total > 0}>
      <div
        class="project-beam"
        role="img"
        aria-label={`${progress().resolved} of ${progress().total} steps done`}
      >
        <Show
          when={progress().segmented}
          fallback={
            <span class="project-beam-plain">
              <span
                class="filled"
                style={{ width: `${(progress().resolved / progress().total) * 100}%` }}
              />
            </span>
          }
        >
          <For each={Array.from({ length: progress().total }, (_, index) => index)}>
            {(index) => <span classList={{ filled: index < progress().resolved }} />}
          </For>
        </Show>
      </div>
    </Show>
  );
}

/** Who or what moves the project next. One button in both cases, so that the
 *  focus stays on it when the state comes or goes. */
function NextLine(props: {
  project: Project;
  allProjects: () => readonly Project[];
  onEdit: () => void;
  onOpenProject: (project: Project) => void;
}) {
  const bySlug = createMemo(() => new Map(props.allProjects().map((other) => [other.slug, other])));
  const indicator = createMemo(() => nextIndicator(props.project, bySlug()));
  return (
    <div class="project-next">
      <button
        type="button"
        class="project-next-button"
        title="Change what this project waits for"
        onClick={() => props.onEdit()}
      >
        <Show when={indicator()} fallback="Waits for…">
          {(shown) => (
            <>
              <span aria-hidden="true">
                <NextIcon {...shown()} />
              </span>
              <span class="project-next-text">
                <span class="project-next-state">{shown().label}</span>
                <Show when={props.project.nextReason}> — {props.project.nextReason}</Show>
              </span>
            </>
          )}
        </Show>
      </button>
      <Show when={indicator() && props.project.nextBlockedBy.length > 0}>
        <div class="project-blockers">
          {indicator()?.state === 'lifted' ? 'Was blocked by:' : 'Blocked by:'}
          <ul>
            <For each={props.project.nextBlockedBy}>
              {(slug) => (
                <li>
                  <Show when={bySlug().get(slug)} fallback={`${slug} (not found)`}>
                    {(blocker) => (
                      <>
                        <button
                          type="button"
                          class="project-blocker"
                          title={`Open ${blocker().title}`}
                          onClick={() => props.onOpenProject(blocker())}
                        >
                          {blocker().title}
                        </button>
                        <Show when={blocker().status === 'done'}>
                          <span class="project-blocker-done"> (done)</span>
                        </Show>
                      </>
                    )}
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </div>
  );
}

export interface ProjectHeaderProps {
  project: Project;
  /** Every project, to name those that block this one. */
  allProjects: () => readonly Project[];
  onOpenProject: (project: Project) => void;
  /** Change who or what moves the project next. */
  onEditNext: (project: Project) => void;
  /** False while another project, a pane or a window hides this one. */
  onScreen: boolean;
  /** Web address of the project's folder, when its host is known. */
  forgeLink: string | null;
  projectActions: ActionTemplate[];
  onChangeStatus: (project: Project, status: string) => void;
  onWorkOn: (project: Project) => void;
  /** Bring a terminal tab to the front. */
  onFocusTab: (sid: string) => void;
  onProjectAction: (project: Project, action: ActionTemplate) => void;
  onOpenInEditor: (path: string) => void;
  onOpenReadme: (project: Project) => void;
  flashToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

/** Title, status and buttons, then one line of facts and the progress bar. */
export function ProjectHeader(props: ProjectHeaderProps) {
  // Still needed once this header is gone.
  const { flashToast } = props;
  /** README of the project being exported. */
  const [exportedReadme, setExportedReadme] = createSignal<string | null>(null);
  const linkedTab = (): string | null => latestLinkedTab(props.project.slug);
  const workOnTitle = (): string =>
    `Paste 'work on ${props.project.slug}' into the terminal — opening a shell if none is live — and link that tab`;

  const copyLink = (link: string): void => {
    void navigator.clipboard
      .writeText(link)
      .then(() => props.flashToast('Link copied', 'success'))
      .catch((err) => props.flashToast(`Copy failed: ${(err as Error).message}`, 'error'));
  };
  const moreActions = (): MoreAction[] => {
    const actions = [
      {
        label: 'Open directory',
        title: 'Open project folder in OS',
        run: () => props.onOpenInEditor(projectDir(props.project.path)),
      },
      {
        label: 'README.md',
        title: 'Open README',
        run: () => props.onOpenReadme(props.project),
      },
      {
        label: 'Export as HTML',
        title: 'Save the README and the notes as one HTML file',
        run: () => setExportedReadme(props.project.path),
      },
    ];
    const link = props.forgeLink;
    if (link) {
      actions.push({
        label: 'Copy link',
        title: 'Copy item directory link. Unpushed items may return 404 until pushed.',
        run: () => copyLink(link),
      });
    }
    return actions;
  };

  return (
    <header class="project-header">
      <div class="project-title-row">
        <h2 class="project-title">{props.project.title}</h2>
        <div class="project-header-actions">
          <StatusMenu
            project={props.project}
            onScreen={props.onScreen}
            onChange={(status) => props.onChangeStatus(props.project, status)}
          />
          <div class="project-terminal">
            <Button
              type="button"
              variant="primary"
              size="sm"
              title={linkedTab() ? 'Show the terminal tab linked to this project' : workOnTitle()}
              onClick={() => {
                const tab = linkedTab();
                if (tab) props.onFocusTab(tab);
                else props.onWorkOn(props.project);
              }}
            >
              <TerminalIcon />
              {linkedTab() ? 'Terminal' : 'Work on'}
            </Button>
            <ActionDropdownButton
              trigger={null}
              triggerTitle="Project actions"
              defaultLabel={`Work on ${shortSlug(props.project.slug)}`}
              items={props.projectActions}
              onItem={(index) => {
                if (index === -1) props.onWorkOn(props.project);
                else props.onProjectAction(props.project, props.projectActions[index]);
              }}
              class="project-terminal-actions"
              onScreen={props.onScreen}
            />
          </div>
          <MoreMenu actions={moreActions()} onScreen={props.onScreen} />
        </div>
      </div>
      <p class="project-facts">
        <KindGlyph kind={props.project.kind} />
        <For each={props.project.apps ?? []}>
          {(app) => <span class="project-fact">{appPillText(app)}</span>}
        </For>
        <Show when={props.project.branch}>
          {(branch) => (
            <span class="project-fact" title={`branch: ${branch()}`}>
              {branch()}
            </span>
          )}
        </Show>
        <span class="project-fact" title={props.project.slug.slice(0, 10)}>
          {projectDay(props.project.slug)}
        </span>
      </p>
      <Show when={props.project.status !== 'done'}>
        <NextLine
          project={props.project}
          allProjects={props.allProjects}
          onEdit={() => props.onEditNext(props.project)}
          onOpenProject={props.onOpenProject}
        />
      </Show>
      <StepBeam project={props.project} />
      <Show when={exportedReadme()} keyed>
        {(readmePath) => (
          <ProjectExportDialog
            readmePath={readmePath}
            onClose={() => setExportedReadme(null)}
            onLost={() =>
              flashToast('Nothing was saved: this project or its README is gone', 'error')
            }
            onSaved={(path) => {
              setExportedReadme(null);
              props.flashToast(`Exported to ${path}`, 'success');
            }}
          />
        )}
      </Show>
    </header>
  );
}
