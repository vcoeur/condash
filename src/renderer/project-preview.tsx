import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  Index,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import type { Deliverable, Project, Step } from '@shared/types';
import { compareByStatusThenSlug } from '@shared/projects';
import { Button } from './actions';
import { FilesWidget } from './project-preview-parts/file-tree';
import {
  isKnownStatus,
  ProjectHeader,
  type ProjectHeaderProps,
} from './project-preview-parts/header';
import { ProjectSteps } from './project-preview-parts/steps';
import type { StepEditing } from './project-preview-parts/step-editing';
import { parseReadmeSections, ReadmeSections } from './project-preview-parts/readme';
import { listedFiles, stepProgress } from './project-preview-parts/data';

/** How far a page key goes: the browser keeps the same overlap in what it scrolls. */
const PAGE_SHARE = 0.875;

interface SectionLink {
  id: string;
  label: string;
  count?: string;
}

export interface ProjectPreviewProps extends Omit<
  ProjectHeaderProps,
  'project' | 'forgeLink' | 'onScreen'
> {
  conceptionPath: string | null;
  /** Null while the list does not hold it: a project just created, for instance. */
  project: Project | null;
  /** Its tab is the one on screen. */
  shown: boolean;
  onToggleStep: (project: Project, step: Step) => void;
  onEditStepText: (project: Project, step: Step, newText: string) => Promise<boolean>;
  onAddStep: (project: Project, text: string) => Promise<boolean>;
  onOpenFile: (project: Project, path: string) => void;
  onOpenDeliverable: (deliverable: Deliverable) => void;
  onCreateNote: (project: Project) => void;
  /** Full project list — used to resolve this item's parent (for the "Part
   * of" banner) and its spin-off children (for the Subprojects section). */
  allProjects: () => readonly Project[];
  onOpenProject: (project: Project) => void;
  /** A window is open over the project. */
  covered: boolean;
  /** The step fields of every project, by README path. */
  stepEdits: Map<string, StepEditing>;
}

/**
 * One project, as a view of the right side. Each open project keeps its own,
 * hidden while another shows: several are mounted at once, so what listens on the
 * document must do nothing while its project is hidden, and nothing may take the
 * focus by itself.
 */
export function ProjectPreview(props: ProjectPreviewProps) {
  const [activityExpanded, setActivityExpanded] = createSignal(false);
  const [deliverablesExpanded, setDeliverablesExpanded] = createSignal(false);
  const [forgeLink, setForgeLink] = createSignal<string | null>(null);
  createEffect(() => {
    const path = props.project?.path;
    const root = props.conceptionPath;
    let disposed = false;
    setForgeLink(null);
    onCleanup(() => {
      disposed = true;
    });
    if (path && root) {
      void window.condash
        .getProjectForgeLink(path)
        .then((link) => {
          if (!disposed) setForgeLink(link);
        })
        .catch(() => {
          if (!disposed) setForgeLink(null);
        });
    }
  });

  const [files, { refetch: refetchFiles }] = createResource(
    () => props.project?.path ?? null,
    async (path) => (path ? await window.condash.listProjectFiles(path) : []),
  );

  // The resident list drops `timeline[]` (G1 projection), so fetch the full
  // project for the Timeline pane. Cheap — `getProject` is served from the
  // main-process parse-cache (a hit right after `listProjects` populated it).
  const [fullProject] = createResource(
    () => props.project?.path ?? null,
    async (path) => (path ? await window.condash.getProject(path) : null),
  );

  const [readmeContent] = createResource(
    () => props.project?.path ?? null,
    async (path) => (path ? await window.condash.readNote(path) : ''),
  );

  const fileCount = (): number | undefined => {
    const entries = files();
    return entries && listedFiles(entries).length;
  };

  const extraSections = createMemo(() => parseReadmeSections(readmeContent() ?? ''));
  const timeline = () => (fullProject() ?? props.project)?.timeline ?? [];

  // One link per section that has something to show, with its live count.
  const sectionLinks = (): SectionLink[] => {
    const current = props.project;
    if (!current) return [];
    const links: SectionLink[] = [];
    if (current.summary) links.push({ id: 'goal', label: 'Goal' });
    const steps = stepProgress(current.stepCounts);
    if (steps.total > 0)
      links.push({ id: 'steps', label: 'Steps', count: `${steps.resolved}/${steps.total}` });
    links.push({ id: 'files', label: 'Files', count: fileCount()?.toString() });
    if (subprojects().length > 0)
      links.push({
        id: 'subprojects',
        label: 'Subprojects',
        count: String(subprojects().length),
      });
    links.push({ id: 'activity', label: 'Activity', count: String(timeline().length) });
    if (current.deliverables.length > 0)
      links.push({
        id: 'deliverables',
        label: 'Deliverables',
        count: String(current.deliverables.length),
      });
    if (extraSections().length > 0)
      links.push({ id: 'readme', label: 'README', count: String(extraSections().length) });
    return links;
  };

  let content: HTMLDivElement | undefined;
  // A window hides the terminal, and a project near its end scrolls back to fill
  // the taller view: put it back where it was once the terminal has returned and
  // the project is on screen, which a window that opened another one delays.
  let placeBeforeWindow: number | null = null;
  const onScreen = (): boolean => props.shown && !props.covered;
  createEffect(() => {
    if (props.covered && content?.clientHeight) placeBeforeWindow ??= content.scrollTop;
    if (!onScreen()) {
      // Hiding a project stops its smooth scroll, and no `scrollend` tells.
      if (jump) jump.moving = false;
      return;
    }
    queueMicrotask(() => {
      if (!onScreen()) return;
      if (placeBeforeWindow !== null) content?.scrollTo({ top: placeBeforeWindow });
      placeBeforeWindow = null;
      markSection();
    });
  });

  const [readSection, setReadSection] = createSignal<string | null>(null);
  const currentSection = (): string | undefined =>
    (sectionLinks().find((link) => link.id === readSection()) ?? sectionLinks()[0])?.id;
  // Where the last link clicked took the page. A section near the end cannot
  // reach the top, so its link stays marked until the page leaves that place.
  let jump: { top: number; moving: boolean } | null = null;
  const topOf = (id: string): number => {
    const section = content!.querySelector(`[data-section='${id}']`);
    return section
      ? section.getBoundingClientRect().top - content!.getBoundingClientRect().top
      : Infinity;
  };
  const markSection = (): void => {
    if (!onScreen() || !content?.clientHeight) return;
    if (jump && (jump.moving || Math.abs(content.scrollTop - jump.top) <= 1)) return;
    jump = null;
    const passed = sectionLinks().filter((link) => topOf(link.id) <= 1);
    setReadSection(passed.at(-1)?.id ?? null);
  };
  const endJump = (): void => {
    if (jump) jump.moving = false;
    markSection();
  };
  const jumpTo = (id: string): void => {
    if (!content) return;
    const end = content.scrollHeight - content.clientHeight;
    const top = Math.min(content.scrollTop + topOf(id), end);
    jump = { top, moving: Math.abs(top - content.scrollTop) > 1 };
    setReadSection(id);
    content.scrollTo({ top, behavior: 'smooth' });
  };

  // Its tab and its section links stay outside of what scrolls. Space presses them.
  const scrollFromOutside = (event: KeyboardEvent): void => {
    const target = event.target as Element;
    if (!content || !onScreen() || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!target.closest('.project-tab.current, .project-sections')) return;
    // A whole number of pixels, so that a page back undoes a page forward.
    const page = Math.round(content.clientHeight * PAGE_SHARE);
    const top = {
      PageUp: content.scrollTop - page,
      PageDown: content.scrollTop + page,
      Home: 0,
      End: content.scrollHeight,
    }[event.key];
    if (top === undefined) return;
    event.preventDefault();
    content.scrollTo({ top });
  };
  onMount(() => document.addEventListener('keydown', scrollFromOutside));
  onCleanup(() => document.removeEventListener('keydown', scrollFromOutside));

  // Parent slug this item spins off from, and the resolved parent project (null
  // when unset or dangling). The banner still renders on a dangling reference,
  // showing the raw slug rather than a title.
  const parentSlug = (): string | null => props.project?.parent ?? null;
  const parentProject = (): Project | null => {
    const slug = parentSlug();
    return props.allProjects().find((p) => p.slug === slug) ?? null;
  };
  // Spin-off children of this item, status-ordered — derived, never stored.
  const subprojects = (): Project[] => {
    const current = props.project;
    if (!current) return [];
    return props
      .allProjects()
      .filter((p) => p.parent === current.slug)
      .slice()
      .sort(compareByStatusThenSlug);
  };

  return (
    <Show
      when={props.project}
      fallback={<div class="empty">This project is not in the project list.</div>}
    >
      {(project) => (
        <article class="project-preview" aria-label={project().title}>
          <div class="project-top">
            <Show when={parentSlug()}>
              <div class="parent-banner" title="This project spins off from a parent plan">
                <span class="parent-banner-icon" aria-hidden="true">
                  ↑
                </span>
                <span class="parent-banner-label">Part of</span>
                <Show
                  when={parentProject()}
                  fallback={<span class="parent-banner-name muted">{parentSlug()}</span>}
                >
                  {(parent) => (
                    <button
                      type="button"
                      class="parent-banner-name"
                      onClick={() => props.onOpenProject(parent())}
                      title={`Open ${parent().title}`}
                    >
                      {parent().title}
                    </button>
                  )}
                </Show>
              </div>
            </Show>
            <ProjectHeader
              project={project()}
              onScreen={onScreen()}
              forgeLink={forgeLink()}
              projectActions={props.projectActions}
              onChangeStatus={props.onChangeStatus}
              onWorkOn={props.onWorkOn}
              onFocusTab={props.onFocusTab}
              onProjectAction={props.onProjectAction}
              onOpenInEditor={props.onOpenInEditor}
              onOpenReadme={props.onOpenReadme}
              flashToast={props.flashToast}
            />
            <nav class="project-sections" aria-label="Project sections">
              <Index each={sectionLinks()}>
                {(link) => (
                  <button
                    type="button"
                    class="project-section-link"
                    title={`Jump to ${link().label}`}
                    aria-current={currentSection() === link().id ? 'location' : undefined}
                    onClick={() => jumpTo(link().id)}
                  >
                    <span class="project-section-label" data-label={link().label}>
                      {link().label}
                    </span>
                    <Show when={link().count !== undefined}>
                      <span class="project-section-count">{link().count}</span>
                    </Show>
                  </button>
                )}
              </Index>
            </nav>
          </div>
          <div class="preview-content" ref={content} onScroll={markSection} on:scrollend={endJump}>
            <Show when={project().summary}>
              <section class="preview-section" data-section="goal">
                <div class="preview-section-head">
                  <h3 class="preview-section-title">Goal</h3>
                </div>
                <p>{project().summary}</p>
              </section>
            </Show>

            <section class="preview-section" data-section="steps">
              <div class="preview-section-head">
                <h3 class="preview-section-title">Steps</h3>
                <Show when={stepProgress(project().stepCounts).total > 0}>
                  <span class="preview-section-count">
                    {stepProgress(project().stepCounts).resolved}/
                    {stepProgress(project().stepCounts).total}
                  </span>
                </Show>
              </div>
              <ProjectSteps
                project={project()}
                edits={props.stepEdits}
                onToggleStep={props.onToggleStep}
                onEditStepText={props.onEditStepText}
                onAddStep={props.onAddStep}
              />
            </section>

            <section class="preview-section" data-section="files">
              <div class="preview-section-head">
                <h3 class="preview-section-title">Files</h3>
                <Show when={fileCount() !== undefined}>
                  <span class="preview-section-count">{fileCount()}</span>
                </Show>
              </div>
              <FilesWidget
                projectPath={project().path}
                files={() => files()}
                onOpenFile={(path) => props.onOpenFile(project(), path)}
                onRefresh={() => void refetchFiles()}
                onCreateNote={() => props.onCreateNote(project())}
              />
            </section>

            <Show when={subprojects().length > 0}>
              <section class="preview-section" data-section="subprojects">
                <div class="preview-section-head">
                  <h3 class="preview-section-title">Subprojects</h3>
                  <span class="preview-section-count">{subprojects().length}</span>
                </div>
                <ul class="subprojects-list">
                  <For each={subprojects()}>
                    {(child) => (
                      <li>
                        <button
                          type="button"
                          class="subproject-row"
                          classList={{
                            warn: !isKnownStatus(child.status),
                            [`status-${child.status}`]: isKnownStatus(child.status),
                          }}
                          onClick={() => props.onOpenProject(child)}
                          title={`Open ${child.title}`}
                        >
                          <span class="subproject-dot" aria-hidden="true" />
                          <span class="subproject-title">{child.title}</span>
                          <span class="subproject-status-pill">{child.status}</span>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            </Show>

            <section class="preview-section" data-section="activity">
              <div class="preview-section-head">
                <h3 class="preview-section-title">Activity</h3>
                <span class="preview-section-count">{timeline().length}</span>
              </div>
              <div class="widget-activity">
                {(() => {
                  const entries = timeline;
                  const visible = () =>
                    activityExpanded() || entries().length <= 3 ? entries() : entries().slice(0, 3);
                  return (
                    <Show
                      when={entries().length > 0}
                      fallback={<div class="widget-activity-entry">No timeline entries yet.</div>}
                    >
                      <For each={visible()}>
                        {(entry) => (
                          <div class="widget-activity-entry">
                            <strong>{entry.date}</strong> — {entry.text}
                          </div>
                        )}
                      </For>
                      <Show when={entries().length > 3}>
                        <button
                          type="button"
                          class="activity-expand"
                          onClick={() => setActivityExpanded((v) => !v)}
                          aria-expanded={activityExpanded()}
                        >
                          {activityExpanded() ? 'Show less' : 'Show more'}
                        </button>
                      </Show>
                    </Show>
                  );
                })()}
              </div>
            </section>

            <Show when={project().deliverables.length > 0}>
              <section class="preview-section" data-section="deliverables">
                <div class="preview-section-head">
                  <h3 class="preview-section-title">Deliverables</h3>
                  <span class="preview-section-count">{project().deliverables.length}</span>
                </div>
                {(() => {
                  const entries = () => project().deliverables;
                  const visible = () =>
                    deliverablesExpanded() || entries().length <= 3
                      ? entries()
                      : entries().slice(0, 3);
                  return (
                    <>
                      <ul class="deliverables-list">
                        <For each={visible()}>
                          {(d) => (
                            <li class="deliverable-row">
                              <Button
                                variant="ghost"
                                class="deliverable-button"
                                onClick={() => props.onOpenDeliverable(d)}
                                title={d.path}
                              >
                                <span class="deliverable-line">
                                  <span class="deliverable-label">{d.label}</span>
                                  <Show when={d.description}>
                                    <span class="deliverable-desc">— {d.description}</span>
                                  </Show>
                                </span>
                                <span class="deliverable-path">{d.path}</span>
                              </Button>
                            </li>
                          )}
                        </For>
                      </ul>
                      <Show when={entries().length > 3}>
                        <button
                          type="button"
                          class="activity-expand"
                          onClick={() => setDeliverablesExpanded((v) => !v)}
                          aria-expanded={deliverablesExpanded()}
                        >
                          {deliverablesExpanded() ? 'Show less' : 'Show more'}
                        </button>
                      </Show>
                    </>
                  );
                })()}
              </section>
            </Show>

            <Show when={extraSections().length > 0}>
              <section class="preview-section" data-section="readme">
                <div class="preview-section-head">
                  <h3 class="preview-section-title">README</h3>
                  <span class="preview-section-count">{extraSections().length}</span>
                </div>
                <ReadmeSections sections={extraSections()} />
              </section>
            </Show>
          </div>
        </article>
      )}
    </Show>
  );
}
