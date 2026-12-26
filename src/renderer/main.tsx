import { render } from 'solid-js/web';
import { createStore, reconcile } from 'solid-js/store';
import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  Show,
  onCleanup,
  untrack,
} from 'solid-js';
import type {
  KnowledgeNode,
  ResourceNode,
  SkillNode,
  TreeEvent,
  WorkingSurface,
} from '@shared/types';
import type { TaskListItem } from '@shared/tasks';
import { isHtmlNote } from '@shared/file-category';
import { nextTheme, themeLabel } from '@shared/themes';
import { TerminalPane, type TerminalPaneHandle } from './terminal-pane';
import { ModalHost } from './modal-host';
import { WelcomeScreen } from './welcome-screen';
import { focusRightSide, placeLostFocus, returnFocus } from './modal-helpers';
import { ProjectsView } from './panes/projects';
import { KnowledgeView } from './panes/knowledge';
import { CodeView } from './panes/code';
import { ResourcesView } from './panes/resources';
import { SkillsView } from './panes/skills';
import { TasksView } from './panes/tasks';
import { LogsView } from './panes/logs';
import { PerfView } from './panes/perf-view';
import { usableActionTemplates, type Section } from './settings-modal-parts/data';
import { getBootstrap } from './bootstrap';
import { startRendererPerf } from './perf-renderer';
import { createModalRouter } from './modal-router';
import {
  findTerminalLinks,
  TERMINAL_DOCUMENT_EVENT,
  TERMINAL_LINK_EVENT,
} from './terminal-document-links';
import { createTerminalBridge } from './terminal-bridge';
import { createTreeExpansion } from './tree-expansion';
import { createBranchFilterStore } from './branch-filter-store';
import { createReposStore } from './repos-store';
import { createSessionsStore } from './sessions-store';
import { createProjectsStore } from './projects-store';
import { createPrIndexSync, PR_INDEX_DEBOUNCE_MS } from './pr-index-store';
import { reconcileStarred, reloadStarred, starredSlugs } from './star-store';
import { activeSession, latestLinkedProject } from './link-store';
import { createTreeStore } from './tree-store';
import { createGlobalKeyboard } from './global-keyboard';
import { createMenuRouter } from './menu-commands';
import { useToast } from './hooks/use-toast';
import { usePromptModal } from './hooks/use-prompt-modal';
import { useTheme } from './hooks/use-theme';
import { useCardMinWidth } from './hooks/use-card-min-width';
import { useUiFonts } from './hooks/use-ui-fonts';
import { useLayout } from './hooks/use-layout';
import { useConfigBindings } from './hooks/use-config-bindings';
import { useVoiceEnabled } from './hooks/use-voice-enabled';
import { useModals } from './hooks/use-modals';
import { useProjectActions } from './hooks/use-project-actions';
import { useTreeActions } from './hooks/use-tree-actions';
import { useRepoActions } from './hooks/use-repo-actions';
import { useConception } from './hooks/use-conception';
import { useWelcome } from './hooks/use-welcome';
import { useSkillsScope } from './hooks/use-skills-scope';
import { useTreeEvents } from './hooks/use-tree-events';
import { useProjectTabs } from './hooks/use-project-tabs';
import type { Deliverable } from '@shared/types';
import { ActivityRail } from './activity-rail';
import { RightSideLine } from './right-side-line';
import { ProjectPreview } from './project-preview';
import { ProjectsIcon, SettingsIcon } from './icons';
import { StatusBarIndicators } from './status-bar-indicators';
import './styles.css';
import './ui-fonts.css';
import './app-shell.css';
import './primitives.css';
import './actions.css';
import './modal-base.css';
import './project-preview.css';
import './action-dropdown-button.css';
import './welcome-screen.css';

function App() {
  // --- Toast first so every downstream hydration call can surface a
  //     failure to the user as soon as the IPC resolves ---
  const { toast, flashToast } = useToast();

  // --- Conception path (early so downstream stores can pick it up as a
  //     dep without circular hand-shakes) ---
  const [conceptionPath, setConceptionPath] = createSignal<string | null>(null);
  // Seed the conception path from the one-shot boot bundle rather than a
  // dedicated getConceptionPath hop — the same bundle feeds every mount-time
  // settings store below, so the whole boot costs one IPC round-trip (S6).
  void getBootstrap()
    .then((boot) => setConceptionPath(boot.conceptionPath))
    .catch((err) =>
      flashToast(`Could not load conception path: ${(err as Error).message}`, 'error'),
    );

  // --- Self-contained hooks (no cross-deps) -----------------------------
  const { promptState, setPromptState, openPrompt } = usePromptModal();
  const { theme, isDark, handleThemeChange, previewTheme, cycleTheme } = useTheme({ flashToast });
  const { cardMinWidth, handleCardMinWidthChange } = useCardMinWidth();
  const { uiFonts, handleUiFontsChange } = useUiFonts();

  const {
    activeModal,
    setActiveModal,
    focusReturnTarget,
    focusReturnPending,
    requestFocusReturn,
    clearFocusReturn,
    registerLeaveGuard,
    leaveThen,
    withConceptionChange,
    transitionPending,
    conceptionChanging,
    setPaneDialogOpen,
    modal,
    setModal,
    pdfPath,
    setPdfPath,
    htmlPath,
    setHtmlPath,
    imagePath,
    setImagePath,
    mdxPath,
    setMdxPath,
    htmlNotePath,
    setHtmlNotePath,
    setHtmlNoteGuard,
    hasUnsavedAnswers,
    heightModalOpen,
    windowModalOpen,
    helpDoc,
    setHelpDoc,
    searchModalOpen,
    setSearchModalOpen,
    settingsOpen,
    setSettingsOpen,
    settingsSection,
    setSettingsSection,
    newProjectOpen,
    setNewProjectOpen,
    aboutOpen,
    setAboutOpen,
    quitConfirmOpen,
    setQuitConfirmOpen,
    shortcutsOpen,
    setShortcutsOpen,
    noteDirty,
    setNoteDirty,
    initConfirmState,
    setInitConfirmState,
    forceStopState,
    setForceStopState,
    logsOpenRequest,
    setLogsOpenRequest,
    nextLogsOpenNonce,
  } = useModals();

  // A search-open request belongs to its original conception, not a later Logs mount.
  createEffect(
    on(
      conceptionPath,
      () => {
        setLogsOpenRequest(null);
        if (activeModal()?.kind === 'search') setActiveModal(null);
      },
      { defer: true },
    ),
  );

  let settingsButton: HTMLButtonElement | undefined;
  createEffect(() => {
    if (!focusReturnPending()) return;
    if (activeModal() !== null) {
      clearFocusReturn();
      return;
    }
    if (transitionPending()) return;
    // After this update: only then is a terminal that Settings hid focusable again.
    queueMicrotask(() => returnFocus(focusReturnTarget(), settingsButton));
    clearFocusReturn();
  });

  // A document gives the focus back to what opened it, unless it is elsewhere by
  // now. This runs before the terminal it hid returns, which would take it.
  // Each kind keeps its own opener, since one document can open another over it.
  for (const path of [modal, pdfPath, htmlPath, imagePath, mdxPath, htmlNotePath]) {
    const isOpen = createMemo(() => path() !== null);
    let opener: HTMLElement | null = null;
    createEffect(
      on(
        isOpen,
        (open) => {
          if (open) opener = document.activeElement as HTMLElement | null;
          else queueMicrotask(() => placeLostFocus(opener));
        },
        { defer: true },
      ),
    );
  }

  // --- Layout (toggle helpers + splitter drag) --------------------------
  const {
    layout,
    updateLayout,
    toggleTerminal,
    selectWorking,
    toggleWorking,
    ensureTerminalOpen,
    setTerminalAutoCollapsed,
    terminalAutoCollapsed,
    topBandStyle,
    startSplitterDrag,
  } = useLayout({ flashToast });

  // Every change of the working pane goes through its unsaved-edit guard.
  const showWorking = (next: WorkingSurface): void => {
    selectWorking(next);
    projectTabs.showPane();
    hideWelcomeForSession();
  };
  const changeWorking = (next: WorkingSurface): void => leaveThen(() => showWorking(next));
  const showSessionLog = (path: string): void =>
    leaveThen(() => {
      setLogsOpenRequest({
        path,
        conceptionPath: conceptionPath()!,
        nonce: nextLogsOpenNonce(),
      });
      showWorking('logs');
    });

  // The conception the Automations, Logs and Diagnostics panes belong to. They
  // are unmounted while it changes, so nothing of the old one stays on screen
  // and nothing can be edited against a tree the window does not name yet.
  const paneConception = (): string | null => (conceptionChanging() ? null : conceptionPath());

  // Bottom-band body selector. The strip's Dashboard tab and terminal tabs
  // switch which body shows; re-selecting the active Dashboard tab closes the
  // pane. Ephemeral per-session UI state (not persisted), so the strip's
  // Terminal button brings back whichever body was last shown.
  const [bottomView, setBottomView] = createSignal<'terminal' | 'dashboard'>('terminal');
  const [codeTab, setCodeTab] = createSignal<'code' | 'runs'>('code');
  createEffect(() => {
    conceptionPath();
    setCodeTab('code');
  });
  // By value: the layout object is replaced on every pane change, and the terminal
  // takes the focus each time this one is notified.
  const terminalOpen = createMemo(() => layout().terminal);
  const selectBottomBand = (view: 'terminal' | 'dashboard'): void => {
    if (layout().terminal && bottomView() === view) {
      toggleTerminal();
    } else {
      setBottomView(view);
      ensureTerminalOpen();
    }
  };

  // --- Auto-collapse the terminal pane while a height-taking modal is open ---
  // Opening a note/doc viewer or a full-screen overlay masks the terminal shut so
  // the modal reclaims its vertical band; closing the last one reveals it again.
  // The mask (`setTerminalAutoCollapsed`) is display-only and never persisted, so
  // a transient modal can't overwrite the saved terminal preference. A manual
  // terminal toggle clears the mask (see updateLayout in use-layout), so a user
  // who re-opens the terminal mid-modal keeps it open — until the next modal
  // opens, when a fresh edge re-collapses. The memo fires only on the actual
  // open↔closed edge, not on every doc-path swap that keeps the boolean the same.
  // While a pane still answers for its unsaved edits the mask stays as it is: the
  // terminal must not return before the project about to open can hold the focus.
  const anyHeightModalOpen = createMemo<boolean>(
    (masked) => (transitionPending() ? masked : heightModalOpen()),
    false,
  );
  createEffect(() => setTerminalAutoCollapsed(anyHeightModalOpen()));

  // --- Tree expansion + branch filter (existing stores) ------------------
  const treeExpansion = createTreeExpansion({ flashToast });
  const {
    knowledgeExpanded,
    resourcesExpanded,
    skillsExpandedForScope,
    toggleTreeExpand,
    expandTreeDir,
  } = treeExpansion;
  const branchFilter = createBranchFilterStore({ flashToast });

  // --- Sessions store (drives Code-pane live badges + Stop button) ------
  const { allSessions, liveRepos, liveSessionCwds, codeRunSessions } = createSessionsStore();

  // --- Domain stores ----------------------------------------------------
  const projectsStore = createProjectsStore({ conceptionPath });
  const { projects, loaded: projectsLoaded, mutate, reload: reloadProjects } = projectsStore;

  // --- Right side: a pane, or a project in front of it --------------------
  const projectTabs = useProjectTabs({ projects, conceptionPath });
  const paneOnScreen = (): WorkingSurface | 'none' =>
    projectTabs.shown() ? 'none' : layout().working;
  // A project or a pane can leave the screen with the focus inside it: by a menu
  // accelerator, or because the folder of the project is gone. A computed reads the
  // focus before the view changes.
  const rightSideContent = createMemo(
    () =>
      projects().find((project) => project.path === projectTabs.shown())?.path ?? paneOnScreen(),
  );
  let focusBeforeSwitch: Element | null = null;
  createComputed(
    on(rightSideContent, () => {
      focusBeforeSwitch = document.activeElement;
    }),
  );
  createEffect(
    on(
      rightSideContent,
      () => {
        // Once its menus, drawn outside it, have closed too.
        if (focusBeforeSwitch !== document.body) queueMicrotask(() => placeLostFocus(null));
      },
      { defer: true },
    ),
  );
  // `layout().working` keeps naming the pane behind a project. A hidden right
  // side comes back with the pane it last held.
  const lastPane = createMemo<WorkingSurface>((previous) => {
    const { working } = layout();
    return working === 'none' ? previous : working;
  }, 'code');
  // The last project stays marked in the list, and leads the Code pane, behind a pane.
  const lastProject = createMemo(() =>
    projects().find((project) => project.path === projectTabs.lastSeen()),
  );
  // By value: another edit of its README must not reorder the Code pane.
  const codeProject = createMemo(
    () => {
      const project = lastProject();
      return project ? { apps: [...project.apps], branch: project.branch } : null;
    },
    null,
    { equals: (left, right) => JSON.stringify(left) === JSON.stringify(right) },
  );
  const terminalProject = createMemo(() => {
    const sid = activeSession()?.sid;
    const bySlug = new Map(projects().map((project) => [project.slug, project]));
    const slug = sid ? latestLinkedProject(sid, (other) => bySlug.has(other)) : null;
    return slug ? bySlug.get(slug) : undefined;
  });
  const showProject = (path: string): void => {
    projectTabs.openTab(path);
    if (layout().working === 'none') selectWorking(lastPane());
    hideWelcomeForSession();
  };
  // A project unmounts the pane, so it goes through the pane's guard too.
  const openProject = (path: string): void => leaveThen(() => showProject(path));
  // The name in the terminal bar leaves once its project shows: the focus goes there.
  const openTerminalProject = (path: string): void =>
    leaveThen(() => {
      showProject(path);
      queueMicrotask(focusRightSide);
    });
  // Search and New project close in the same update as the project opens, so that
  // the terminal they hid finds the focus already taken when it returns.
  const openProjectFromWindow = (path: string, afterwards?: () => void): void =>
    batch(() => {
      setActiveModal(null);
      leaveThen(() => {
        showProject(path);
        queueMicrotask(focusRightSide);
        afterwards?.();
      });
    });
  const openProjectNote = (projectPath: string, notePath: string, projectTitle: string): void =>
    openProjectFromWindow(projectPath, () => {
      if (isHtmlNote(notePath)) setHtmlNotePath(notePath);
      else setModal({ path: notePath, backLabel: projectTitle });
    });

  // Load the Projects-pane starred set for the active conception. Keyed on the
  // conception path, not the project list: the set lives in that conception's
  // `.condash/settings.json`, so it changes on a conception switch and on a
  // star toggle (which the store applies itself) — never on list churn. Reading
  // with no conception set resolves to an empty set, which clears the stars.
  createEffect(() => {
    conceptionPath();
    void reloadStarred();
  });

  // Keep `done` and *starred* mutually exclusive. Reads both signals on
  // purpose: the list settles after the starred set on a cold boot, and a
  // stranded star must still clear on whichever arrives last. Converges in one
  // extra pass — the write updates the set, the re-run finds nothing stale.
  createEffect(() => {
    const list = projects();
    starredSlugs();
    void reconcileStarred(list);
  });

  const knowledgeStore = createTreeStore<KnowledgeNode>({
    conceptionPath,
    fetcher: () => window.condash.readKnowledgeTree(),
    key: 'relPath',
    active: () => paneOnScreen() === 'knowledge',
  });
  const knowledge = knowledgeStore.root;

  const resourcesStore = createTreeStore<ResourceNode>({
    conceptionPath,
    fetcher: () => window.condash.readResourcesTree(),
    key: 'relPath',
    active: () => paneOnScreen() === 'resources',
  });
  const resources = resourcesStore.root;

  // Conception/user scope toggle. Created before the skills store: the
  // store's fetcher reads `skillsActiveScope()`, and that reactive read is
  // what makes the store reload when the scope flips.
  const { skillsActiveScope, handleSkillsScopeSelect } = useSkillsScope({ flashToast });

  // Single skills tree store — the active scope (conception or user) drives
  // which on-disk root the fetcher walks. Post-reframe the pane has no tab
  // dimension; agedum sources are the only surface. `contextKey` puts the
  // effective scope into the store's request-ownership key, so a scope flip
  // invalidates the prior scope's in-flight response even though the
  // conception path is unchanged.
  const skillsStore = createTreeStore<SkillNode>({
    conceptionPath,
    fetcher: () => window.condash.readSkillsTree(skillsActiveScope()),
    key: 'relPath',
    active: () => paneOnScreen() === 'skills',
    contextKey: skillsActiveScope,
  });

  const reposStore = createReposStore({ conceptionPath, flashToast });
  const { repos, reposLoaded, reloadRepos } = reposStore;

  // --- Config bindings (Open With + terminal prefs) ---------------------
  const { openWithSlots, terminalPrefs, reloadConfig } = useConfigBindings({ conceptionPath });

  // --- Voice master switch (global; default off) ------------------------
  // Seeds from the boot bundle; the Settings modal live-fires a change once
  // its global write lands. Gates the terminal-pane Dictate/Read controls.
  const { voiceEnabled, handleVoiceEnabledChange } = useVoiceEnabled();

  // Push-to-talk chord (`voice.pptShortcut`) as a renderer signal — seeded
  // from the boot bundle and live-fired by the Settings modal alongside the
  // master switch. Verbatim: undefined → default chord, '' → disabled.
  const [voicePptShortcut, setVoicePptShortcut] = createSignal<string | undefined>(undefined);
  void getBootstrap()
    .then((boot) => setVoicePptShortcut(boot.voicePptShortcut))
    .catch(() => undefined);

  // --- Agents (tab-strip spawn dropdown + action-template bindings) -----
  // The `agents` settings list, re-fetched whenever the conception changes.
  // `reloadAgents` refreshes the dropdown after a settings edit.
  const [agentsResource, { refetch: reloadAgents }] = createResource(conceptionPath, async () => {
    try {
      return await window.condash.listAgents();
    } catch {
      return [];
    }
  });
  const agents = () => agentsResource() ?? [];

  // Reconciled by slug, so a reload keeps the row a closing editor gives focus to.
  const [taskList, setTaskList] = createStore<{ rows: TaskListItem[] }>({ rows: [] });
  const tasks = (): readonly TaskListItem[] => taskList.rows;
  const setTasks = (rows: TaskListItem[]): void =>
    setTaskList('rows', reconcile(rows, { key: 'slug' }));
  let taskOwner = 0;
  let taskRevision = 0;
  let taskInFlight = false;
  let taskDirtyAgain = false;
  let taskDisposed = false;
  const tasksShown = createMemo(() => paneOnScreen() === 'automations' && !!paneConception());
  const tasksEligible = () => !taskDisposed && tasksShown();
  const readTasks = async (): Promise<void> => {
    if (!tasksEligible() || taskInFlight || !taskDirtyAgain) return;
    taskInFlight = true;
    taskDirtyAgain = false;
    const owner = taskOwner;
    const revision = taskRevision;
    try {
      const rows = await window.condash.listTasks();
      if (tasksEligible() && owner === taskOwner && revision === taskRevision) setTasks(rows);
    } catch {
      // Keep the last good list; a later event or explicit refresh can recover.
    } finally {
      taskInFlight = false;
      if (tasksEligible() && taskDirtyAgain) void readTasks();
    }
  };
  const reloadTasks = (): void => {
    if (!tasksEligible()) return;
    taskRevision++;
    taskDirtyAgain = true;
    void readTasks();
  };
  createEffect(
    on([conceptionPath, tasksShown], () => {
      taskOwner++;
      taskRevision++;
      taskDirtyAgain = false;
      setTasks([]);
      untrack(reloadTasks);
    }),
  );
  onCleanup(() => {
    taskDisposed = true;
    taskOwner++;
    taskDirtyAgain = false;
  });
  const [liveViewEvents, setLiveViewEvents] = createSignal<TreeEvent[]>([]);

  // --- Logs refresh trigger ---------------------------------------------
  // The Logs pane owns its own createResource, so it can't expose a reload
  // function the way the stores do. View → Refresh bumps this counter and the
  // pane refetches via a deferred `on(...)` effect. See reloadLogs below.
  const [logsRefreshTick, setLogsRefreshTick] = createSignal(0);

  // App options for the Tasks fill form's `{APP}` picker — every configured
  // repo as `{ alias: '#<handle>', name, path, handle }`, using the canonical
  // `RepoEntry.handle` so an explicit `handle:` (e.g. `kasten` for
  // `notes.vcoeur.com`) wins over the directory name. Reads the repos store,
  // so it re-derives when the repo list changes.
  const appOptions = createMemo(() =>
    repos.map((r) => ({ alias: `#${r.handle}`, name: r.name, path: r.path, handle: r.handle })),
  );

  // Stable references to the filtered action-template arrays. `usableActionTemplates`
  // returns a *fresh* filtered array on every call; without memoising, any reactive
  // re-read of these props allocates a new array, which makes Solid's `<For>` inside
  // ActionDropdownButton's menu re-create every menu item on each re-render. The
  // detach-then-reattach cycle is fast enough to be invisible but races every click —
  // the menu item DOM node gets replaced *between* mousedown and mouseup, so the
  // click never fires and the dropdown looks dead. createMemo gives `<For>` a stable
  // reference whenever the underlying template list is unchanged.
  const projectActionItems = createMemo(() =>
    usableActionTemplates(terminalPrefs()?.projectActions ?? []),
  );
  const newProjectActionItems = createMemo(() =>
    usableActionTemplates(terminalPrefs()?.newProjectActions ?? []),
  );

  // --- Modal router + terminal bridge -----------------------------------
  let terminalHandle: TerminalPaneHandle | null = null;
  const router = createModalRouter({ modal, setModal, setPdfPath });
  const bridge = createTerminalBridge({
    terminalHandle: () => terminalHandle,
    ensureTerminalOpen,
    showTerminalBand: () => {
      setBottomView('terminal');
      ensureTerminalOpen();
    },
    terminalPrefs,
    agents,
    flashToast,
    conceptionPath,
  });

  // --- Repo actions (Code-pane row callbacks) ---------------------------
  const { handleLaunch, handlePull, handleForceStop, runForceStop, handleStopRepo, handleRunRepo } =
    useRepoActions({
      allSessions,
      getTerminalHandle: () => terminalHandle,
      setForceStopState,
      flashToast,
    });
  const handlePullAll = async (): Promise<void> => {
    const paths = repos.map((r) => r.path);
    for (const path of paths) {
      try {
        await handlePull(path);
      } catch {
        /* toast already surfaced by handlePull */
      }
    }
  };

  // --- Tree actions (createMd / mkdir / importFile + open handlers) -----
  const {
    treeMutations,
    skillsMutations,
    treePrompts,
    treeError,
    resourcesActions,
    handleAfterTreeMutation,
    handleOpenKnowledgeFile,
    handleOpenSkillFile,
    handleOpenInEditor,
    handleOpenDeliverable,
  } = useTreeActions({
    knowledgeStore,
    resourcesStore,
    skillsStore,
    expandTreeDir,
    openPrompt,
    setModal,
    setPdfPath,
    setHtmlPath,
    setImagePath,
    setMdxPath,
    setHtmlNotePath,
    setSettingsOpen,
    bridge,
    flashToast,
  });

  // --- Tree-events handler (wires watcher pushes to store reloads) ------
  useTreeEvents({
    invalidateViews: setLiveViewEvents,
    reloadTasks,
    projectOwnership: projectsStore.ownership,
    mutateProjects: mutate,
    reloadProjects,
    knowledgeStore,
    resourcesStore,
    skillsStore,
    reloadConfig,
    reloadRepos,
  });

  // --- Project actions (card open, drop-to-status, step edits, links) ---
  const projectActions = useProjectActions({
    router,
    projects,
    knowledge,
    loadKnowledgeForContext: knowledgeStore.loadForContext,
    beginStepIntent: projectsStore.beginStepIntent,
    settleFailedStep: projectsStore.settleFailedStep,
    mutate,
    setModal,
    setPdfPath,
    setHtmlPath,
    setImagePath,
    setMdxPath,
    setHtmlNotePath,
    openPrompt,
    flashToast,
  });
  const {
    activeProjectBranches,
    projectsTabGroups,
    handleOpenReadme,
    handleOpenProjectDeliverable,
    handleOpenProjectFile,
    handleDropOnColumn,
    handleToggleStep,
    handleEditStepText,
    handleAddStep,
    handleWikilink,
    handleCreateProjectNote,
    handleToggleStar,
  } = projectActions;

  // Open a deliverable by kind: wikilinks navigate within condash; file/URL
  // links route through the type-aware opener (PDF/HTML modal, browser, …).
  const openDeliverable = (deliverable: Deliverable): void => {
    if (deliverable.kind === 'wikilink') handleWikilink(deliverable.path);
    else handleOpenDeliverable(deliverable.path);
  };

  const openTerminalDocument = async (sessionId: string, uri: string): Promise<void> => {
    if (transitionPending() || heightModalOpen()) return;
    const root = conceptionPath();
    try {
      const path = await window.condash.termResolveDocument(sessionId, uri);
      // A pending resolution may not replace a viewer/draft or cross a root change.
      if (conceptionPath() !== root || transitionPending() || heightModalOpen()) return;
      handleOpenDeliverable(path);
    } catch (error) {
      if (conceptionPath() === root)
        flashToast(`Cannot open terminal document: ${String(error)}`, 'error');
    }
  };
  const onTerminalDocument = (event: Event): void => {
    const { sessionId, uri } = (event as CustomEvent<{ sessionId: string; uri: string }>).detail;
    void openTerminalDocument(sessionId, uri);
  };
  window.addEventListener(TERMINAL_DOCUMENT_EVENT, onTerminalDocument);
  onCleanup(() => window.removeEventListener(TERMINAL_DOCUMENT_EVENT, onTerminalDocument));

  // A link in plain text is resolved again on click: the terminal may have changed
  // folder since the hover. A refusal, as outside the workspace roots, is a toast.
  const openTerminalLink = async (event: Event): Promise<void> => {
    const root = conceptionPath();
    const { sessionId, text } = (event as CustomEvent<{ sessionId: string; text: string }>).detail;
    try {
      const [link] = await findTerminalLinks(sessionId, text, true);
      if (conceptionPath() !== root) return;
      if (link?.start !== 0 || link.end !== text.length) throw new Error(`${text} is not there`);
      if (link.kind === 'document') await openTerminalDocument(sessionId, link.target);
      else if (link.kind === 'path') await window.condash.openPath(link.target);
      else if (!transitionPending() && !windowModalOpen()) openProjectFromWindow(link.target);
    } catch (error) {
      if (conceptionPath() === root)
        flashToast(`Cannot open terminal file: ${String(error)}`, 'error');
    }
  };
  window.addEventListener(TERMINAL_LINK_EVENT, openTerminalLink);
  onCleanup(() => window.removeEventListener(TERMINAL_LINK_EVENT, openTerminalLink));

  // Open Settings and land on a specific rail section — used by the Code
  // pane's empty-state CTA ("+ Add repository" → Repositories).
  const openSettingsAt = (section: Section): void => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  // --- Welcome screen ---------------------------------------------------
  // Real knowledge content for the welcome gate. The knowledge store only
  // fetches when the Knowledge pane opens, so at boot `knowledge()` is null
  // even for a seeded tree — the welcome would treat every tree as
  // knowledge-less. Probe once via IPC when the tree has no projects; the
  // store root wins once it has loaded.
  const [knowledgeProbe, setKnowledgeProbe] = createSignal<boolean | null>(null);
  createEffect(() => {
    const path = conceptionPath();
    if (!path || !projectsLoaded() || (projects() ?? []).length > 0) {
      setKnowledgeProbe(null);
      return;
    }
    void window.condash
      .readKnowledgeTree()
      .then((root) => {
        if (conceptionPath() !== path) return;
        setKnowledgeProbe(root !== null && (root.children?.length ?? 0) > 0);
      })
      .catch(() => {
        /* Probe failed — keep null, the welcome falls back to the old
         * "unknown = empty" reading. */
      });
  });
  const knowledgeIsEmpty = (): boolean => {
    const k = knowledge();
    if (k !== null && k !== undefined) {
      if (Array.isArray((k as { children?: unknown[] }).children)) {
        return (k as { children: unknown[] }).children.length === 0;
      }
      return false;
    }
    // Store never fetched (pane not opened) — fall back to the probe; null
    // means "unknown yet", treated as empty to keep the first paint stable.
    return knowledgeProbe() !== true;
  };
  const {
    shouldShowWelcome,
    hideWelcomeForSession,
    handleWelcomeOpenTree,
    handleWelcomeTakeTour,
    handleWelcomeOpenDocs,
    handleWelcomeDismiss,
    handleTemplateInit,
  } = useWelcome({
    conceptionPath,
    projectsLoaded,
    projects,
    knowledgeIsEmpty,
    setHelpDoc,
  });

  // Keep the Projects-pane PR badges in sync with the project list — but only
  // while the pane is actually rendered (badges render nowhere else; see the
  // store for the perf rationale). Actual rendered visibility: a conception is
  // open, the Projects pane is toggled on, and the welcome screen is not
  // replacing the band. Hiding the pane stops the fan-out; showing it re-arms
  // the sync. Triggers coalesce behind a short trailing debounce so pane
  // toggling / list churn lands as one batch instead of an overlapping series.
  // Sits below `useWelcome` so the accessor's `shouldShowWelcome` term is
  // declared before use.
  createPrIndexSync(
    projects,
    () => !!conceptionPath() && layout().projects && !shouldShowWelcome(),
    PR_INDEX_DEBOUNCE_MS,
  );

  // --- Conception lifecycle (pick / refresh / init / quit) --------------
  const { handleRefresh, handlePick, openRecent, runInit, handleConfirmQuit } = useConception({
    withConceptionChange,
    departProjects: projectsStore.depart,
    conceptionPath,
    setConceptionPath,
    knowledgeStore,
    resourcesStore,
    skillsStore,
    reloadProjects,
    reloadConfig,
    reloadRepos,
    reloadAgents: () => void reloadAgents(),
    reloadTasks: () => void reloadTasks(),
    reloadLogs: () => setLogsRefreshTick((n) => n + 1),
    setInitConfirmState,
    flashToast,
    onInitSuccess: handleTemplateInit,
  });

  // --- Global wiring (keyboard shortcuts + native menu router) ----------
  createGlobalKeyboard({
    layout,
    terminalPrefs,
    getTerminalHandle: () => terminalHandle,
    toggleTerminal,
    bridge,
    setSearchModalOpen,
    setShortcutsOpen,
    voicePptShortcut,
  });
  createMenuRouter({
    openRecent,
    conceptionPath,
    layout,
    setSearchModalOpen,
    setSettingsOpen,
    setNewProjectOpen,
    setQuitConfirmOpen,
    setAboutOpen,
    setHelpDoc,
    toggleTerminal,
    selectWorking: changeWorking,
    toggleDashboardBand: () => selectBottomBand('dashboard'),
    handleRefresh: () => handleRefresh(),
    handlePick: () => handlePick(),
    flashToast,
  });

  // --- Top-band ref for the splitter drag (must live on App so the
  //     callback ref captures the DOM node into a closure that the hook
  //     can read) ---
  let topBandRef: HTMLDivElement | undefined;
  const handlesEnabled = (): boolean => !!conceptionPath();

  return (
    <div class="app">
      <Show when={conceptionPath()}>
        <header class="status-bar">
          <button
            type="button"
            class="nav-toggle"
            classList={{ active: layout().projects }}
            aria-pressed={layout().projects}
            aria-label="Projects"
            title="Projects"
            onClick={() => updateLayout({ projects: !layout().projects })}
          >
            <ProjectsIcon />
          </button>
          <span class="status-item">
            <span class="status-bar-path-label">conception</span>
            <span class="status-bar-path">{conceptionPath()}</span>
          </span>
          <span class="status-bar-spacer" />
          <StatusBarIndicators
            conceptionPath={conceptionPath}
            onInstallSkills={() =>
              bridge.runShellCommand('condash skills install', 'skills install')
            }
            flashToast={flashToast}
          />
          <span class="status-item">
            {(() => {
              const parts: string[] = [];
              const projectCount = (projects() ?? []).length;
              if (projectCount > 0)
                parts.push(`${projectCount} project${projectCount === 1 ? '' : 's'}`);
              if (repos.length > 0)
                parts.push(`${repos.length} repo${repos.length === 1 ? '' : 's'}`);
              const runningCount = allSessions().filter((s) => s.exited === undefined).length;
              if (runningCount > 0) parts.push(`${runningCount} running`);
              return parts.join(' · ');
            })()}
          </span>
          <button
            type="button"
            class="status-bar-action"
            onClick={() => setSearchModalOpen(true)}
            title="Search (Ctrl+K)"
          >
            ⌘K
          </button>
          <button
            ref={settingsButton}
            type="button"
            class="status-bar-action icon-only"
            onClick={() => setSettingsOpen(true)}
            title="Settings"
            aria-label="Settings"
          >
            <SettingsIcon />
          </button>
          <button
            type="button"
            class="status-bar-action icon-only"
            onClick={() => cycleTheme(nextTheme(theme()))}
            title={`Theme: ${themeLabel(theme())} — click to cycle`}
            aria-label="Cycle theme"
          >
            {isDark() ? '☀' : '☾'}
          </button>
        </header>
      </Show>

      <div class="workspace">
        <div class="workspace-center">
          <Show
            when={conceptionPath()}
            fallback={
              <div class="empty">
                <p>Pick a conception directory to list its projects.</p>
                <p class="empty-gloss">
                  A conception is a folder of Markdown projects and knowledge notes that condash
                  renders.
                </p>
                <button onClick={handlePick}>Choose folder…</button>
              </div>
            }
          >
            <Show when={shouldShowWelcome()}>
              <WelcomeScreen
                conceptionPath={conceptionPath()!}
                onCreateProject={() => setNewProjectOpen(true)}
                onOpenTree={handleWelcomeOpenTree}
                onTakeTour={handleWelcomeTakeTour}
                onOpenDocs={handleWelcomeOpenDocs}
                onOpenSettings={() => setSettingsOpen(true)}
                onDismiss={handleWelcomeDismiss}
              />
            </Show>
            <Show when={!shouldShowWelcome()}>
              <div
                class="top-band"
                classList={{ 'top-band-hidden': !layout().projects && layout().working === 'none' }}
                ref={(el) => (topBandRef = el)}
                style={topBandStyle()}
              >
                <section
                  class="pane pane-projects"
                  style={{ display: layout().projects ? undefined : 'none' }}
                >
                  <Show
                    when={(projects() ?? []).length > 0}
                    fallback={<div class="empty">No projects found under projects/.</div>}
                  >
                    <ProjectsView
                      buckets={projectsTabGroups()}
                      openProject={
                        lastProject()
                          ? { path: lastProject()!.path, onScreen: projectTabs.shown() !== null }
                          : null
                      }
                      onOpen={(p) => openProject(p.path)}
                      onToggleStep={handleToggleStep}
                      onDropProject={handleDropOnColumn}
                      onWorkOn={(p) => void bridge.handleWorkOn(p)}
                      onToggleStar={(p) => void handleToggleStar(p)}
                      onFocusTab={(sid) => void bridge.handleFocusLinkedTab(sid)}
                      projectActions={projectActionItems()}
                      onProjectAction={(p, a) => void bridge.handleProjectAction(p, a)}
                      onNewProject={() => setNewProjectOpen(true)}
                      newProjectActions={newProjectActionItems()}
                      onNewProjectAction={(a) => void bridge.handleNewProjectAction(a)}
                      onRefresh={() => {
                        void reloadProjects();
                        // Also re-read the starred set so a hand-edited
                        // `.condash/settings.json` shows up without a
                        // conception switch or restart.
                        void reloadStarred();
                      }}
                    />
                  </Show>
                </section>

                <div
                  class="top-band-splitter"
                  style={{
                    display: layout().projects && layout().working !== 'none' ? undefined : 'none',
                  }}
                  onMouseDown={(e) => startSplitterDrag(e, topBandRef)}
                  title="Drag to resize"
                />

                <div
                  class="right-side"
                  style={{ display: layout().working === 'none' ? 'none' : undefined }}
                >
                  <RightSideLine
                    pane={lastPane()}
                    tabs={projectTabs}
                    projects={projects}
                    onBack={projectTabs.showPane}
                    onOpen={openProject}
                    onClose={projectTabs.closeTab}
                  />

                  {/* Hidden rather than unmounted, so a project comes back at the
                      same place with what was being typed in it. */}
                  <For each={projectTabs.open()}>
                    {(path) => {
                      const project = createMemo(
                        () => projects().find((p) => p.path === path) ?? null,
                      );
                      return (
                        <section
                          class="pane pane-project"
                          style={{ display: projectTabs.shown() === path ? undefined : 'none' }}
                        >
                          <ProjectPreview
                            conceptionPath={conceptionPath()}
                            flashToast={flashToast}
                            project={project()}
                            shown={projectTabs.shown() === path}
                            stepEdits={projectTabs.stepEdits}
                            covered={anyHeightModalOpen()}
                            allProjects={projects}
                            onOpenProject={(p) => openProject(p.path)}
                            onToggleStep={handleToggleStep}
                            onEditStepText={handleEditStepText}
                            onAddStep={handleAddStep}
                            onChangeStatus={(p, status) => void handleDropOnColumn(p.path, status)}
                            onOpenReadme={handleOpenReadme}
                            onOpenFile={handleOpenProjectFile}
                            onOpenInEditor={handleOpenInEditor}
                            onOpenDeliverable={handleOpenProjectDeliverable}
                            onWorkOn={(p) => void bridge.handleWorkOn(p)}
                            onFocusTab={(sid) => void bridge.handleFocusLinkedTab(sid)}
                            projectActions={projectActionItems()}
                            onProjectAction={(p, action) =>
                              void bridge.handleProjectAction(p, action)
                            }
                            onCreateNote={(p) => void handleCreateProjectNote(p)}
                          />
                        </section>
                      );
                    }}
                  </For>

                  <Show when={paneOnScreen() === 'knowledge'}>
                    <section class="pane pane-working">
                      <Show
                        when={knowledge()}
                        fallback={
                          <div class="empty pane-empty">
                            No knowledge/ directory under the selected conception path.
                          </div>
                        }
                      >
                        <KnowledgeView
                          root={knowledge()!}
                          onOpen={handleOpenKnowledgeFile}
                          expanded={knowledgeExpanded}
                          onToggleExpand={(rel) => toggleTreeExpand('knowledge', rel)}
                          mutations={treeMutations}
                          prompts={treePrompts}
                          onAfterMutation={(newPath, kind, source) =>
                            handleAfterTreeMutation('knowledge', newPath, kind, source)
                          }
                          onError={treeError}
                        />
                      </Show>
                    </section>
                  </Show>

                  <Show when={paneOnScreen() === 'resources'}>
                    <section class="pane pane-working">
                      <ResourcesView
                        root={resources() ?? null}
                        loaded={resourcesStore.loaded()}
                        actions={resourcesActions}
                        onOpenConceptionDir={() => {
                          void window.condash.openConceptionDirectory().catch((err) => {
                            flashToast(`Open failed: ${(err as Error).message}`, 'error');
                          });
                        }}
                        expanded={resourcesExpanded}
                        onToggleExpand={(rel) => toggleTreeExpand('resources', rel)}
                        mutations={treeMutations}
                        prompts={treePrompts}
                        onAfterMutation={(newPath, kind, source) =>
                          handleAfterTreeMutation('resources', newPath, kind, source)
                        }
                        onError={treeError}
                      />
                    </section>
                  </Show>

                  <Show when={paneOnScreen() === 'skills'}>
                    <section class="pane pane-working">
                      <SkillsView
                        scope={skillsActiveScope()}
                        onSelectScope={handleSkillsScopeSelect}
                        onRefresh={() => void skillsStore.reload()}
                        root={skillsStore.root() ?? null}
                        onOpen={handleOpenSkillFile}
                        onCopyInstallCommand={() => {
                          void navigator.clipboard
                            .writeText('condash skills install')
                            .then(() => flashToast('Copied install command', 'success'))
                            .catch((err) =>
                              flashToast(`Copy failed: ${(err as Error).message}`, 'error'),
                            );
                        }}
                        expanded={() => skillsExpandedForScope(skillsActiveScope())()}
                        onToggleExpand={(rel) =>
                          toggleTreeExpand('skills', rel, skillsActiveScope())
                        }
                        mutations={skillsMutations}
                        prompts={treePrompts}
                        onAfterMutation={(newPath, kind, source) =>
                          handleAfterTreeMutation('skills', newPath, kind, source)
                        }
                        onError={treeError}
                      />
                    </section>
                  </Show>

                  <Show when={paneOnScreen() === 'code'}>
                    <section class="pane pane-working">
                      <Show
                        when={repos.length > 0}
                        fallback={
                          <Show when={reposLoaded()} fallback={<div class="empty">Loading…</div>}>
                            <div class="empty pane-empty">
                              <p>No repositories configured yet.</p>
                              <p>
                                Add entries under Settings → Workspace & paths → Repositories, or
                                drop them straight into <code>repositories</code> in{' '}
                                <code>.condash/settings.json</code>.
                              </p>
                              <div class="empty-actions">
                                <button
                                  type="button"
                                  class="empty-cta"
                                  onClick={() => openSettingsAt('repositories')}
                                >
                                  + Add repository
                                </button>
                              </div>
                            </div>
                          </Show>
                        }
                      >
                        <CodeView
                          selectedTab={codeTab()}
                          onSelectTab={setCodeTab}
                          repos={repos}
                          lastProject={codeProject()}
                          slots={openWithSlots() ?? {}}
                          liveRepos={liveRepos()}
                          liveSessionCwds={liveSessionCwds()}
                          codeRunSessions={codeRunSessions()}
                          xtermPrefs={terminalPrefs()?.xterm}
                          selectedBranches={branchFilter.selectedBranches()}
                          activeProjectBranches={activeProjectBranches()}
                          stickyAllBranches={branchFilter.stickyAll()}
                          onToggleBranch={branchFilter.toggleBranch}
                          onSetAllSticky={branchFilter.setAllSticky}
                          onSetNoneBranches={branchFilter.setNone}
                          onOpen={handleOpenInEditor}
                          onPull={(path) => void handlePull(path)}
                          onPullAll={() => void handlePullAll()}
                          onLaunch={(slot, path) => void handleLaunch(slot, path)}
                          onForceStop={(r) => void handleForceStop(r)}
                          onStop={handleStopRepo}
                          onRun={(r, wt) => void handleRunRepo(r, wt)}
                          onOpenInTerm={(r, wt) => void bridge.handleOpenInTerm(r, wt)}
                          onCloseSession={(id) => void window.condash.termClose(id)}
                        />
                      </Show>
                    </section>
                  </Show>

                  <Show when={paneOnScreen() === 'automations'}>
                    <section class="pane pane-working">
                      <Show when={paneConception()} keyed>
                        <TasksView
                          tasks={tasks}
                          reload={reloadTasks}
                          hasConception={() => !!conceptionPath()}
                          conceptionPath={conceptionPath}
                          agents={agents}
                          projects={() => projects() ?? []}
                          apps={appOptions}
                          flashToast={flashToast}
                          onChildOpen={setPaneDialogOpen}
                          registerLeaveGuard={registerLeaveGuard}
                          onRun={(agentId, text, taskName, opts) =>
                            void bridge.runTask(agentId, text, taskName, opts)
                          }
                        />
                      </Show>
                    </section>
                  </Show>

                  <Show when={paneOnScreen() === 'logs'}>
                    <section class="pane pane-working">
                      <Show when={paneConception()} keyed>
                        <LogsView
                          conceptionPath={conceptionPath}
                          openRequest={logsOpenRequest}
                          refreshSignal={logsRefreshTick}
                          onRequestConsumed={() => setLogsOpenRequest(null)}
                          onChildOpen={setPaneDialogOpen}
                        />
                      </Show>
                    </section>
                  </Show>

                  <Show when={paneOnScreen() === 'diagnostics'}>
                    <section class="pane pane-working">
                      <Show when={paneConception()} keyed>
                        <PerfView sessions={allSessions} title="Terminal diagnostics" />
                      </Show>
                    </section>
                  </Show>
                </div>
              </div>
            </Show>
          </Show>
        </div>

        <ActivityRail
          // Welcome and an open project stand in for the pane: none is on
          // screen to toggle off.
          workingSurface={shouldShowWelcome() ? 'none' : paneOnScreen()}
          disabled={!handlesEnabled()}
          busy={transitionPending()}
          onToggleWorking={(next) =>
            leaveThen(() => {
              const onScreen = !shouldShowWelcome() && paneOnScreen() === next;
              if (onScreen) toggleWorking(next);
              else showWorking(next);
            })
          }
        />
      </div>

      {/* Always mounted at full window width, below the workspace row: closed,
          only its strip remains, so the strip's Terminal button stays reachable. */}
      <TerminalPane
        open={terminalOpen()}
        masked={terminalAutoCollapsed()}
        onToggle={toggleTerminal}
        toggleDisabled={!handlesEnabled()}
        bottomView={bottomView()}
        onSelectBand={selectBottomBand}
        onShowTerminalBand={() => {
          setBottomView('terminal');
          ensureTerminalOpen();
        }}
        agents={agents()}
        cwd={conceptionPath()}
        xtermPrefs={terminalPrefs()?.xterm}
        autoRefreshOnTabSwitch={terminalPrefs()?.autoRefreshOnTabSwitch}
        voiceEnabled={voiceEnabled()}
        // Voice notices (dictation results, mic/transcribe errors) surface on
        // the app toast — the pane's own onError hop would otherwise drop
        // them, since nothing above the pane consumed it.
        onError={(message) => flashToast(message)}
        linkedProject={
          terminalProject()
            ? {
                title: terminalProject()!.title,
                onScreen: projectTabs.shown() === terminalProject()!.path,
              }
            : null
        }
        onOpenLinkedProject={() => openTerminalProject(terminalProject()!.path)}
        registerHandle={(handle) => {
          terminalHandle = handle;
        }}
      />

      <ModalHost
        liveViewEvents={liveViewEvents}
        requestFocusReturn={requestFocusReturn}
        onChangeVoiceEnabled={handleVoiceEnabledChange}
        onChangeVoicePptShortcut={setVoicePptShortcut}
        openProject={openProjectFromWindow}
        openProjectNote={openProjectNote}
        handleWikilink={handleWikilink}
        handleOpenInEditor={handleOpenInEditor}
        handleOpenKnowledgeFile={handleOpenKnowledgeFile}
        openDeliverable={openDeliverable}
        router={router}
        modal={modal}
        setModal={setModal}
        setNoteDirty={setNoteDirty}
        isDark={isDark}
        helpDoc={helpDoc}
        setHelpDoc={setHelpDoc}
        aboutOpen={aboutOpen}
        setAboutOpen={setAboutOpen}
        shortcutsOpen={shortcutsOpen}
        setShortcutsOpen={setShortcutsOpen}
        promptState={promptState}
        setPromptState={setPromptState}
        pdfPath={pdfPath}
        setPdfPath={setPdfPath}
        htmlPath={htmlPath}
        setHtmlPath={setHtmlPath}
        imagePath={imagePath}
        setImagePath={setImagePath}
        mdxPath={mdxPath}
        setMdxPath={setMdxPath}
        htmlNotePath={htmlNotePath}
        setHtmlNotePath={setHtmlNotePath}
        setHtmlNoteGuard={setHtmlNoteGuard}
        hasUnsavedAnswers={hasUnsavedAnswers}
        searchModalOpen={searchModalOpen}
        setSearchModalOpen={setSearchModalOpen}
        showSessionLog={showSessionLog}
        settingsOpen={settingsOpen}
        setSettingsOpen={setSettingsOpen}
        settingsSection={settingsSection}
        setSettingsSection={setSettingsSection}
        conceptionPath={conceptionPath}
        theme={theme}
        handleThemeChange={handleThemeChange}
        previewTheme={previewTheme}
        cardMinWidth={cardMinWidth}
        handleCardMinWidthChange={handleCardMinWidthChange}
        uiFonts={uiFonts}
        handleUiFontsChange={handleUiFontsChange}
        newProjectOpen={newProjectOpen}
        setNewProjectOpen={setNewProjectOpen}
        reloadProjects={reloadProjects}
        flashToast={flashToast}
        quitConfirmOpen={quitConfirmOpen}
        setQuitConfirmOpen={setQuitConfirmOpen}
        noteDirty={noteDirty}
        handleConfirmQuit={handleConfirmQuit}
        forceStopState={forceStopState}
        setForceStopState={setForceStopState}
        runForceStop={runForceStop}
        initConfirmState={initConfirmState}
        setInitConfirmState={setInitConfirmState}
        runInit={runInit}
        toast={toast}
      />
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');
render(() => <App />, root);

// Follow main's performance-recording state. Inert unless recording is on, and
// then one report per 2.5 s — the renderer half of the perf log, without which a
// stall cannot be attributed to this process or to main.
startRendererPerf();
