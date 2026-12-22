import {
  For,
  Show,
  createEffect,
  createResource,
  createSignal,
  on,
  onCleanup,
  onMount,
} from 'solid-js';
import type { JSX } from 'solid-js';
import type { ActionTemplate, Deliverable, Project, Step, StepMarker } from '@shared/types';
import { KNOWN_STATUSES } from '@shared/types';
import { compareByStatusThenSlug, shortSlug } from '@shared/projects';
import { appColorClass, appPillText } from '@shared/app-color';
import { KindGlyph, StepIcon } from './panes/projects';
import { ChevronDownIcon, IconClose } from './icons';
import { ActionDropdownButton } from './action-dropdown-button';
import { Button } from './actions';
import { FilesWidget } from './project-preview-parts/file-tree';

const MARKER_LABEL: Record<StepMarker, string> = {
  ' ': 'todo',
  '~': 'doing',
  x: 'done',
  '!': 'blocked',
  '-': 'dropped',
};

const STATUS_OPTIONS: readonly string[] = ['now', 'review', 'later', 'backlog', 'done'];

/* Modal-head terminal icon. Stroke-width 1.8 across the set; viewBox content
 * fills the box generously so the icon content reads at proper size
 * inside the 32 px button. */
function IconTerminal() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="1.25" y="2.25" width="13.5" height="11.5" rx="1.75" />
      <path d="M3.75 6L6.5 8 3.75 10" />
      <rect x="8" y="9.25" width="4" height="1.75" rx="0.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Project.path is the README path; the directory is its parent. */
function projectDir(readmePath: string): string {
  return readmePath.replace(/\/README\.md$/i, '');
}

function markerClass(m: StepMarker): string {
  if (m === ' ') return 'todo';
  if (m === '~') return 'doing';
  if (m === 'x') return 'done';
  if (m === '!') return 'blocked';
  return 'dropped';
}

interface ReadmeSection {
  heading: string;
  blocks: Block[];
}

type Block =
  | { kind: 'h3'; text: string }
  | { kind: 'p'; text: string }
  | { kind: 'ul'; items: string[] };

const SKIP_SECTIONS = new Set(['goal', 'steps', 'timeline', 'notes']);

/** Split README markdown into `## ` sections, skipping sections whose
 * headings already appear as dedicated widgets in the modal (`Goal`,
 * `Steps`, `Timeline`, `Notes`). Returns the remaining sections with their
 * content broken into paragraphs, `### ` subheadings, and list blocks. */
function parseReadmeSections(content: string): ReadmeSection[] {
  const sections: ReadmeSection[] = [];
  let current: ReadmeSection | null = null;
  let paragraphLines: string[] = [];

  function flushParagraph() {
    if (paragraphLines.length === 0 || !current) return;
    current.blocks.push({ kind: 'p', text: paragraphLines.join(' ') });
    paragraphLines = [];
  }

  function flushBlock() {
    flushParagraph();
  }

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trimEnd();
    if (line.startsWith('## ')) {
      if (current) {
        flushBlock();
        sections.push(current);
      }
      current = { heading: line.slice(3).trim(), blocks: [] };
      paragraphLines = [];
      continue;
    }
    if (!current) continue;

    const trimmed = line.trim();
    if (trimmed === '') {
      flushBlock();
      continue;
    }
    if (trimmed.startsWith('### ')) {
      flushBlock();
      current.blocks.push({ kind: 'h3', text: trimmed.slice(4) });
      continue;
    }
    if (trimmed.startsWith('- ')) {
      flushParagraph();
      const last = current.blocks[current.blocks.length - 1];
      const item = trimmed.slice(2).trim();
      if (last?.kind === 'ul') {
        last.items.push(item);
      } else {
        current.blocks.push({ kind: 'ul', items: [item] });
      }
      continue;
    }
    paragraphLines.push(trimmed);
  }
  if (current) {
    flushBlock();
    sections.push(current);
  }

  return sections.filter((s) => !SKIP_SECTIONS.has(s.heading.toLowerCase()));
}

type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: InlineNode[] };

/** Parse a single line of inline markdown into rich-text nodes. Supports
 * bold (`**`), italic (`*`), inline code (`` ` ``), and links (`[label](url)`).
 * Nested emphasis is allowed; unmatched markers are treated as plain text. */
function parseInline(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;
  while (i < input.length) {
    const rest = input.slice(i);
    const linkMatch = rest.match(/^\[([^\]]+)\]\(([^)]+)\)/);
    if (linkMatch) {
      const [full, label, href] = linkMatch;
      nodes.push({ type: 'link', href, children: parseInline(label) });
      i += full.length;
      continue;
    }
    if (rest.startsWith('`')) {
      const end = input.indexOf('`', i + 1);
      if (end !== -1) {
        nodes.push({ type: 'code', text: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (rest.startsWith('**')) {
      const end = input.indexOf('**', i + 2);
      if (end !== -1) {
        nodes.push({ type: 'strong', children: parseInline(input.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (rest.startsWith('*')) {
      const end = input.indexOf('*', i + 1);
      if (end !== -1) {
        nodes.push({ type: 'em', children: parseInline(input.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    const nextIndex = input.slice(i + 1).search(/[\[*`]/);
    if (nextIndex === -1) {
      nodes.push({ type: 'text', text: input.slice(i) });
      break;
    }
    const stop = i + 1 + nextIndex;
    nodes.push({ type: 'text', text: input.slice(i, stop) });
    i = stop;
  }
  return nodes;
}

function renderInlineNode(node: InlineNode, _index: number): JSX.Element {
  switch (node.type) {
    case 'text':
      return node.text;
    case 'strong':
      return <strong>{node.children.map((c, idx) => renderInlineNode(c, idx))}</strong>;
    case 'em':
      return <em>{node.children.map((c, idx) => renderInlineNode(c, idx))}</em>;
    case 'code':
      return <code>{node.text}</code>;
    case 'link':
      return (
        <a href={node.href} target="_blank" rel="noopener noreferrer">
          {node.children.map((c, idx) => renderInlineNode(c, idx))}
        </a>
      );
  }
}

/** Render inline markdown inside a paragraph, list item, or heading. */
function InlineMarkup(props: { text: string }): JSX.Element {
  return <>{parseInline(props.text).map((n, idx) => renderInlineNode(n, idx))}</>;
}

export function ProjectPreview(props: {
  conceptionPath: string | null;
  flashToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
  project: Project | null;
  onClose: () => void;
  onToggleStep: (project: Project, step: Step) => void;
  onEditStepText: (project: Project, step: Step, newText: string) => Promise<void> | void;
  onAddStep: (project: Project, text: string) => Promise<void> | void;
  onChangeStatus: (project: Project, status: string) => void;
  onOpenReadme: (project: Project) => void;
  onOpenFile: (path: string) => void;
  onOpenInEditor: (path: string) => void;
  onOpenDeliverable: (deliverable: Deliverable) => void;
  onWorkOn: (project: Project) => void;
  projectActions?: ActionTemplate[];
  onProjectAction?: (project: Project, action: ActionTemplate) => void;
  onCreateNote?: (project: Project) => void;
  /** Full project list — used to resolve this item's parent (for the "Part
   * of" banner) and its spin-off children (for the Subprojects widget). */
  allProjects?: () => readonly Project[];
  /** Open another project's preview — the banner (→ parent) and each
   * Subprojects row (→ child) call this. */
  onOpenProject?: (project: Project) => void;
}) {
  const [statusMenu, setStatusMenu] = createSignal(false);
  const [activityExpanded, setActivityExpanded] = createSignal(false);
  const [deliverablesExpanded, setDeliverablesExpanded] = createSignal(false);
  const [editingLineIndex, setEditingLineIndex] = createSignal<number | null>(null);
  const [editingText, setEditingText] = createSignal('');
  const [adding, setAdding] = createSignal(false);
  const [addText, setAddText] = createSignal('');
  const [busy, setBusy] = createSignal(false);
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

  // When a project has no steps yet, expose the new-step input row directly
  // instead of hiding it behind a "+ Add step" button — the empty section
  // is a strong signal the user wants to add one (#88).
  const showAddForm = () => adding() || (props.project?.steps.length ?? 0) === 0;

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

  const handleKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      // Let the local edit/add inputs swallow Escape themselves.
      const target = event.target as HTMLElement | null;
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') return;
      event.preventDefault();
      props.onClose();
    }
  };

  onMount(() => {
    document.addEventListener('keydown', handleKey, true);
  });
  onCleanup(() => {
    document.removeEventListener('keydown', handleKey, true);
  });

  const apps = (): string[] => props.project?.apps ?? [];

  const statusKnown = (s: string): boolean => (KNOWN_STATUSES as readonly string[]).includes(s);

  /* Left rail (note 06 Direction 2, amended): a section inventory with live
   * counts acting as anchor navigation over the still-scrolling content —
   * one button per section that exists, click scrolls the content pane to
   * it. Steps carry the resolved/total fraction; every counted section
   * carries its item count; a section with nothing to show takes no rail
   * row. Rebuilt whenever the underlying data changes. */
  interface RailItem {
    id: string;
    label: string;
    count?: string;
  }
  const railSections = (): RailItem[] => {
    const current = props.project;
    if (!current) return [];
    const items: RailItem[] = [];
    const counts = current.stepCounts;
    const total = counts.todo + counts.doing + counts.done + counts.blocked + counts.dropped;
    if (total > 0)
      items.push({
        id: 'steps',
        label: 'Steps',
        count: `${counts.done + counts.dropped}/${total}`,
      });
    if (current.summary) items.push({ id: 'goal', label: 'Goal' });
    const fileCount = files()?.length;
    items.push({
      id: 'files',
      label: 'Files',
      count: fileCount !== undefined ? String(fileCount) : undefined,
    });
    const children = subprojects();
    if (children.length > 0)
      items.push({ id: 'subprojects', label: 'Subprojects', count: String(children.length) });
    const timeline = (fullProject() ?? current).timeline;
    items.push({ id: 'activity', label: 'Activity', count: String(timeline.length) });
    if (current.deliverables.length > 0)
      items.push({
        id: 'deliverables',
        label: 'Deliverables',
        count: String(current.deliverables.length),
      });
    const extraSections = parseReadmeSections(readmeContent() ?? '');
    if (extraSections.length > 0)
      items.push({ id: 'readme', label: 'README', count: String(extraSections.length) });
    return items;
  };

  let contentEl: HTMLDivElement | undefined;
  const scrollToSection = (id: string): void => {
    contentEl?.querySelector(`[data-section='${id}']`)?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  };

  // Parent slug this item spins off from, and the resolved parent project (null
  // when unset or dangling). The banner still renders on a dangling reference,
  // showing the raw slug rather than a title.
  const parentSlug = (): string | null => props.project?.parent ?? null;
  const parentProject = (): Project | null => {
    const slug = parentSlug();
    const all = props.allProjects?.();
    if (!slug || !all) return null;
    return all.find((p) => p.slug === slug) ?? null;
  };
  // Spin-off children of this item, status-ordered — derived, never stored.
  const subprojects = (): Project[] => {
    const current = props.project;
    const all = props.allProjects?.();
    if (!current || !all) return [];
    return all
      .filter((p) => p.parent === current.slug)
      .slice()
      .sort(compareByStatusThenSlug);
  };

  const beginEdit = (step: Step) => {
    setEditingLineIndex(step.lineIndex);
    setEditingText(step.text);
  };

  const cancelEdit = () => {
    setEditingLineIndex(null);
    setEditingText('');
  };

  const commitEdit = async (project: Project, step: Step) => {
    const next = editingText().trim();
    if (!next || next === step.text.trim()) {
      cancelEdit();
      return;
    }
    setBusy(true);
    try {
      await props.onEditStepText(project, step, next);
    } finally {
      setBusy(false);
      cancelEdit();
    }
  };

  const beginAdd = () => {
    setAdding(true);
    setAddText('');
  };

  const cancelAdd = () => {
    setAdding(false);
    setAddText('');
  };

  const commitAdd = async (project: Project) => {
    const text = addText().trim();
    if (!text) {
      cancelAdd();
      return;
    }
    setBusy(true);
    try {
      await props.onAddStep(project, text);
    } finally {
      setBusy(false);
      cancelAdd();
    }
  };

  // The modal stays mounted across projects (parent banner / Subprojects
  // swap `props.project` in place), so drop any in-flight step draft or edit
  // when the previewed project changes — `editingLineIndex` indexes the OLD
  // project's README and must never leak into the next one.
  createEffect(
    on(
      () => props.project?.path ?? null,
      () => {
        cancelAdd();
        cancelEdit();
      },
      { defer: true },
    ),
  );

  return (
    <Show when={props.project}>
      {(project) => (
        <div class="modal-backdrop" onClick={props.onClose}>
          <div
            class="modal project-preview"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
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
                      onClick={() => props.onOpenProject?.(parent())}
                      title={`Open ${parent().title}`}
                    >
                      {parent().title}
                    </button>
                  )}
                </Show>
              </div>
            </Show>
            <header class="modal-head">
              {/* Lead group: kind glyph + status select. Status is the
                  most-changed property for active projects, so it earns
                  a prominent spot at the very start of the head. */}
              <Show when={project().kind !== 'unknown'}>
                <KindGlyph kind={project().kind} />
              </Show>
              <button
                type="button"
                class="status-select"
                classList={{
                  warn: !statusKnown(project().status),
                  [`status-${project().status}`]: statusKnown(project().status),
                  open: statusMenu(),
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setStatusMenu((v) => !v);
                }}
                title="Click to change status"
                aria-haspopup="listbox"
                aria-expanded={statusMenu()}
              >
                <Show
                  when={statusKnown(project().status)}
                  fallback={<span>!? {project().status}</span>}
                >
                  <span class="status-select-dot" aria-hidden="true" />
                  <span class="status-select-label">{project().status}</span>
                </Show>
                <span class="status-select-chevron" aria-hidden="true">
                  <ChevronDownIcon />
                </span>
                <Show when={statusMenu()}>
                  <div class="status-menu" role="listbox" onClick={(e) => e.stopPropagation()}>
                    <For each={STATUS_OPTIONS}>
                      {(opt) => (
                        <button
                          class="status-menu-item"
                          classList={{
                            active: project().status === opt,
                            [`status-${opt}`]: true,
                          }}
                          onClick={() => {
                            setStatusMenu(false);
                            if (project().status !== opt) props.onChangeStatus(project(), opt);
                          }}
                        >
                          <span class="status-menu-dot" aria-hidden="true" />
                          <span class="status-menu-label">{opt}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </button>

              <span class="modal-title">{project().title}</span>
              <span class="modal-head-spacer" />

              {/* App identity + branch ride the head's right cluster, in the
                  card's hash-dot mark language — the meta strip the old layout
                  carried below the head is gone. */}
              <Show when={apps().length > 0}>
                <span class="head-apps" title={apps().join(', ')}>
                  <For each={apps()}>
                    {(app) => (
                      <span class={`app-mark ${appColorClass(app)}`}>
                        <span class="app-mark-dot" aria-hidden="true" />
                        {appPillText(app)}
                      </span>
                    )}
                  </For>
                </span>
              </Show>
              <Show when={project().branch}>
                <code class="head-branch" title={`branch: ${project().branch}`}>
                  {project().branch}
                </code>
              </Show>

              <span class="head-date" title="Project date">
                {project().slug.slice(0, 10)}
              </span>

              {/* The one action cluster. "Open directory" renders exactly once
                  (the audit's duplicated pattern is dead); Copy link rides the
                  same cluster when a forge link resolves. */}
              <Show when={forgeLink()}>
                {(link) => (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    title="Copy item directory link. Unpushed items may return 404 until pushed."
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(link())
                        .then(() => props.flashToast('Link copied', 'success'))
                        .catch((err) =>
                          props.flashToast(`Copy failed: ${(err as Error).message}`, 'error'),
                        );
                    }}
                  >
                    Copy link
                  </Button>
                )}
              </Show>
              <ActionDropdownButton
                trigger={<IconTerminal />}
                triggerTitle={`Paste 'work on ${project().slug}' into the terminal — opening a shell if none is live — and link that tab`}
                defaultLabel={`Work on ${shortSlug(project().slug)}`}
                items={props.projectActions ?? []}
                onItem={(idx) => {
                  if (idx === -1) {
                    props.onWorkOn(project());
                  } else {
                    const action = props.projectActions?.[idx];
                    if (action) props.onProjectAction?.(project(), action);
                  }
                }}
                class="work-on-button"
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                tone="open"
                onClick={() => props.onOpenInEditor(projectDir(project().path))}
                title="Open project folder in OS"
              >
                Open directory
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                tone="open"
                onClick={() => props.onOpenReadme(project())}
                title="Open README"
              >
                README.md
              </Button>
              <Button
                variant="default"
                tone="stop"
                class="btn--modal-head"
                onClick={props.onClose}
                title="Close (Esc)"
                aria-label="Close"
              >
                <IconClose />
              </Button>
            </header>

            <div class="preview-body">
              {/* Left rail — the two-pane workspace's section inventory with
                  live counts (note 06 Direction 2, amended: the rail
                  complements the scroll as anchor navigation rather than
                  replacing it). */}
              <aside class="preview-rail" aria-label="Project sections">
                <div class="preview-rail-title" aria-hidden="true">
                  Sections
                </div>
                <For each={railSections()}>
                  {(item) => (
                    <button
                      type="button"
                      class="preview-rail-item"
                      title={`Jump to ${item.label}`}
                      onClick={() => scrollToSection(item.id)}
                    >
                      <span class="preview-rail-label">{item.label}</span>
                      <Show when={item.count !== undefined}>
                        <span class="preview-rail-count">{item.count}</span>
                      </Show>
                    </button>
                  )}
                </For>
              </aside>

              {/* Scrolling content: one flat column of typographic sections —
                  small-caps heading + hairline divider on a single surface
                  (Direction 1's flat-section treatment adopted inside D2). No
                  boxes-in-boxes anywhere. */}
              <main class="preview-content" ref={contentEl}>
                <section class="preview-section" data-section="steps">
                  <div class="preview-section-head">
                    <h3 class="preview-section-title">Steps</h3>
                    {(() => {
                      const c = project().stepCounts;
                      const total = c.todo + c.doing + c.done + c.blocked + c.dropped;
                      const resolved = c.done + c.dropped;
                      return (
                        <Show when={total > 0}>
                          <span class="preview-section-count">
                            {resolved}/{total}
                          </span>
                        </Show>
                      );
                    })()}
                  </div>
                  <Show
                    when={project().steps.length > 0}
                    fallback={<p class="preview-empty">No steps yet.</p>}
                  >
                    <ul class="steps-list preview-steps">
                      <For each={project().steps}>
                        {(step) => (
                          <li class={`step step-marker-${markerClass(step.marker)}`}>
                            <button
                              class="step-toggle"
                              onClick={(e) => {
                                e.stopPropagation();
                                props.onToggleStep(project(), step);
                              }}
                              title={MARKER_LABEL[step.marker]}
                            >
                              <StepIcon marker={step.marker} />
                            </button>
                            <Show
                              when={editingLineIndex() === step.lineIndex}
                              fallback={
                                <span
                                  class="step-text step-text-editable"
                                  title="Click to edit step text"
                                  onClick={() => beginEdit(step)}
                                >
                                  {step.text}
                                </span>
                              }
                            >
                              <input
                                class="step-edit-input"
                                type="text"
                                value={editingText()}
                                ref={(el) => queueMicrotask(() => el?.focus())}
                                onInput={(e) => setEditingText(e.currentTarget.value)}
                                onBlur={() => void commitEdit(project(), step)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void commitEdit(project(), step);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    cancelEdit();
                                  }
                                }}
                                disabled={busy()}
                              />
                            </Show>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                  <Show
                    when={showAddForm()}
                    fallback={
                      <Button
                        variant="ghost"
                        size="sm"
                        tone="add"
                        class="add-step-button"
                        onClick={beginAdd}
                        disabled={busy()}
                        title="Append a new step to ## Steps"
                      >
                        + Add step
                      </Button>
                    }
                  >
                    <div class="add-step-form">
                      <span class="step-toggle-placeholder" aria-hidden="true">
                        <StepIcon marker={' '} />
                      </span>
                      <input
                        class="step-edit-input"
                        type="text"
                        placeholder="New step…"
                        value={addText()}
                        ref={(el) => queueMicrotask(() => el?.focus())}
                        onInput={(e) => setAddText(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void commitAdd(project());
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelAdd();
                          }
                        }}
                        disabled={busy()}
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => void commitAdd(project())}
                        disabled={busy() || addText().trim().length === 0}
                      >
                        Add
                      </Button>
                      <Show when={project().steps.length > 0}>
                        <Button variant="default" size="sm" onClick={cancelAdd} disabled={busy()}>
                          Cancel
                        </Button>
                      </Show>
                    </div>
                  </Show>
                  {(() => {
                    const c = project().stepCounts;
                    const total = c.todo + c.doing + c.done + c.blocked + c.dropped;
                    const resolved = c.done + c.dropped;
                    const ratio = total === 0 ? 0 : resolved / total;
                    return (
                      <Show when={total > 0}>
                        <div class="steps-progress">
                          <div style={{ width: `${ratio * 100}%` }} />
                        </div>
                      </Show>
                    );
                  })()}
                </section>

                <Show when={project().summary}>
                  <section class="preview-section" data-section="goal">
                    <div class="preview-section-head">
                      <h3 class="preview-section-title">Goal</h3>
                    </div>
                    <p>{project().summary}</p>
                  </section>
                </Show>

                <section class="preview-section" data-section="files">
                  <div class="preview-section-head">
                    <h3 class="preview-section-title">Files</h3>
                    <Show when={files()?.length !== undefined}>
                      <span class="preview-section-count">{files()?.length}</span>
                    </Show>
                  </div>
                  <FilesWidget
                    projectPath={project().path}
                    files={() => files()}
                    onOpenFile={props.onOpenFile}
                    onRefresh={() => void refetchFiles()}
                    onCreateNote={
                      props.onCreateNote ? () => props.onCreateNote?.(project()) : undefined
                    }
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
                                warn: !statusKnown(child.status),
                                [`status-${child.status}`]: statusKnown(child.status),
                              }}
                              onClick={() => props.onOpenProject?.(child)}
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
                    <span class="preview-section-count">
                      {(fullProject() ?? project()).timeline.length}
                    </span>
                  </div>
                  <div class="widget-activity">
                    {(() => {
                      const entries = () => (fullProject() ?? project()).timeline;
                      const visible = () =>
                        activityExpanded() || entries().length <= 3
                          ? entries()
                          : entries().slice(0, 3);
                      return (
                        <Show
                          when={entries().length > 0}
                          fallback={
                            <div class="widget-activity-entry">No timeline entries yet.</div>
                          }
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

                {(() => {
                  const sections = () => parseReadmeSections(readmeContent() ?? '');
                  return (
                    <Show when={sections().length > 0}>
                      <section class="preview-section" data-section="readme">
                        <div class="preview-section-head">
                          <h3 class="preview-section-title">README</h3>
                          <span class="preview-section-count">{sections().length}</span>
                        </div>
                        <div class="readme-body">
                          <For each={sections()}>
                            {(section) => (
                              <div class="readme-section">
                                <h4 class="readme-heading">{section.heading}</h4>
                                <div class="readme-content">
                                  <For each={section.blocks}>
                                    {(block) => {
                                      if (block.kind === 'ul') {
                                        return (
                                          <ul>
                                            <For each={block.items}>
                                              {(item) => (
                                                <li>
                                                  <InlineMarkup text={item} />
                                                </li>
                                              )}
                                            </For>
                                          </ul>
                                        );
                                      }
                                      if (block.kind === 'h3') {
                                        return (
                                          <h3 class="readme-subheading">
                                            <InlineMarkup text={block.text} />
                                          </h3>
                                        );
                                      }
                                      return (
                                        <p>
                                          <InlineMarkup text={block.text} />
                                        </p>
                                      );
                                    }}
                                  </For>
                                </div>
                              </div>
                            )}
                          </For>
                        </div>
                      </section>
                    </Show>
                  );
                })()}
              </main>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
