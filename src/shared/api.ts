import type { NoteImage } from './html-note/export/limits';
import type { ProjectImage, ProjectSource } from './html-note/export/project-notes';
import type { TaskDef, TaskListItem } from './tasks';
import type {
  Agent,
  AutoSyncStatus,
  BootstrapData,
  CardMinWidthPrefs,
  ConceptionInitState,
  DashboardConfigView,
  DashboardSettings,
  DashboardState,
  DashboardTabSummariesMessage,
  DirtyDetails,
  HelpDocName,
  KnowledgeNode,
  LayoutState,
  OpenPullRequest,
  OpenWithSlotKey,
  PathLocation,
  OpenWithSlots,
  Platform,
  Project,
  ProjectCreateInput,
  ProjectCreateResult,
  ProjectFileEntry,
  PullBranchResult,
  PullRequestInfo,
  RepoEntry,
  RepoEvent,
  ResourceNode,
  RunningTaskRun,
  SearchResults,
  SkillNode,
  SkillScope,
  SkillsSyncStatus,
  StepMarker,
  SyncStatusSnapshot,
  PerfVitals,
  RendererPerfReport,
  TabInfo,
  TaskConfigEntry,
  TaskRunGroup,
  TermDataMessage,
  TermExitMessage,
  TermLogSessionMeta,
  TermLogSessionRead,
  TermSession,
  TermSpawnRequest,
  TerminalLink,
  TerminalPrefs,
  Theme,
  TransitionResult,
  TreeEvent,
  TreeExpansionPrefs,
  TreeRoot,
  VoiceAudioClip,
  VoiceCredentialStatus,
  VoicePartialMessage,
  VoiceSpeakResult,
  VoiceStreamChunk,
  VoiceStreamStartRequest,
  VoiceStreamStartResult,
  VoiceTranscribeResult,
} from './types';

export interface CondashApi {
  /**
   * One-shot boot bundle: the active conception path plus every mount-time
   * settings value (theme, layout, welcome, card min-widths, tree expansion,
   * branch filter, skills scope, open-with slots, terminal prefs) in a single
   * round-trip backed by a single settings read in main. The renderer calls
   * this once at startup so its stores skip the serial `getConceptionPath` gate
   * and the ~15 separate settings getters (review finding S6). Every field
   * matches the shape its individual getter returns; the getters remain for
   * reloads and other call sites.
   */
  bootstrap(): Promise<BootstrapData>;
  listProjects(): Promise<Project[]>;
  getProject(path: string): Promise<Project | null>;
  getProjectForgeLink(path: string): Promise<string | null>;
  readKnowledgeTree(): Promise<KnowledgeNode | null>;
  /** Tree under <conception>/resources/ — every file (any extension),
   * carrying mime + coarse category for the renderer's icon picker.
   * Resolves to null when the directory is missing. */
  readResourcesTree(): Promise<ResourceNode | null>;
  /** Tree of the scope's skills directory plus the scope's AGENTS.md pinned
   *  at the top:
   *  - `conception` → `<conception>/AGENTS.md` + `<conception>/.agents/skills/`
   *  - `user`       → `~/.config/agents/AGENTS.md` + `~/.config/agents/skills/`
   *  Both surfaces are agedum sources, never compiled outputs. Shipped-SHA
   *  stamps are populated from `.condash-skills.json` when present. Resolves
   *  to null when neither the skills directory nor the AGENTS.md exists. */
  readSkillsTree(scope: SkillScope): Promise<SkillNode | null>;
  /** Read-only content of a Skills-pane file. Permits the active conception
   *  and the user-scope agedum sources (the user scope lives outside the
   *  conception); rejects anything else. */
  readSkillFile(path: string): Promise<string>;
  /** Search the conception tree. `scopes` narrows the backend to those
   *  source buckets (`projects` | `knowledge` | `resources` | `skills` |
   *  `logs`); omitted/empty searches every bucket. Narrowing skips the walk +
   *  read of the unselected buckets — notably the heavy logs tree. */
  search(query: string, scopes?: string[]): Promise<SearchResults>;
  /** Posix README paths (`Project.path`) of every item whose README matches
   *  `query` — the Projects-pane filter bar's search. Uncapped, README-only,
   *  same query grammar as `search`. */
  searchProjectReadmes(query: string): Promise<string[]>;
  listRepos(): Promise<RepoEntry[]>;
  /** Per-primary partial reload — returns the primary's `RepoEntry` plus
   * its submodule children freshly re-read. Driven by the structural
   * FS-watcher event `repo-worktrees-changed`. Empty array when the
   * primary is no longer in `condash.json`. */
  listReposForPrimary(primaryName: string): Promise<RepoEntry[]>;
  /** Drop the in-memory git-status cache. Use from Refresh so the next
   * listRepos() runs `git status` everywhere instead of returning TTL-
   * cached values. */
  invalidateGitStatus(): Promise<void>;
  /** Detailed `git status -s` + `git diff --numstat HEAD` for a worktree path.
   * Powers the click-to-inspect popover on the per-branch `N dirty` badge.
   * Returns null when the path is missing or not a git repo. */
  getDirtyDetails(path: string, opts?: { scopeToSubtree?: boolean }): Promise<DirtyDetails | null>;
  listOpenWith(): Promise<OpenWithSlots>;
  launchOpenWith(slot: OpenWithSlotKey, path: string): Promise<void>;
  forceStopRepo(repoName: string): Promise<void>;
  /** Fast-forward a worktree to its upstream — the Code-pane per-branch
   * "Pull branch" action (`git pull --ff-only`). Refuses on a dirty tree and
   * reports updated / up-to-date / diverged via the result so the caller can
   * toast the outcome; throws on an unexpected git failure (no upstream,
   * network, not a repo). */
  pullBranch(path: string): Promise<PullBranchResult>;
  /** Resolve the open GitHub PR whose head is `branch` (via `gh pr list
   * --head`, run in the worktree at `path`). Powers the Code-pane per-branch
   * "Open PR" menu item. Returns null when there's no open PR for the branch
   * or the lookup can't run (unauthenticated gh, no GitHub remote); the menu
   * omits the row on null and never surfaces an error. */
  lookupPullRequest(path: string, branch: string): Promise<PullRequestInfo | null>;
  /** List every open GitHub PR for the repo the `apps:` token `app` resolves
   * to (one `gh pr list` per repo), each carrying its head branch. Powers the
   * Projects-pane card badges: the renderer indexes these by head branch so
   * each project card matches its own branch without a per-card call. Returns
   * an empty array for an unknown app or a lookup that can't run. */
  listOpenPullRequests(app: string): Promise<OpenPullRequest[]>;
  openInEditor(path: string): Promise<void>;
  pickConceptionPath(): Promise<string | null>;
  getConceptionPath(): Promise<string | null>;
  /** Switch the active conception to one of the recents. Promotes the path
   * to the head of `recentConceptionPaths`, swaps the FS watchers, and
   * fires the same broadcast `pickConceptionPath`'s success branch does.
   * Returns the path so the renderer can re-render against it without a
   * second `getConceptionPath` round-trip. */
  openConception(path: string): Promise<string>;
  /** Path to the conception's editable config file (`condash.json`,
   * falling back to legacy `configuration.json`). Returns `null` when no
   * conception is active. */
  getConceptionConfigPath(): Promise<string | null>;
  /** Per-machine list of recently-opened conception paths, newest first.
   * Drives the File → Open Recent submenu and the Settings modal. */
  getRecentConceptionPaths(): Promise<string[]>;
  /** Drop the entire recents list. Does not touch `lastConceptionPath` —
   * the active conception is whichever the user has open right now. */
  clearRecentConceptionPaths(): Promise<void>;
  /** Drop one entry from the recents list. Does not touch `lastConceptionPath`. */
  removeRecentConceptionPath(path: string): Promise<void>;
  /** Probe a candidate workspace path: does it have projects/ and condash.json? */
  detectConceptionState(path: string): Promise<ConceptionInitState>;
  /** Lay the bundled conception-template/ tree into `path`. Existing files preserved. */
  initConception(path: string): Promise<{ created: string[] }>;
  getTheme(): Promise<Theme>;
  setTheme(theme: Theme): Promise<void>;
  /** Composite-layout state (which panes are shown + their sizes).
   * Persisted in the global per-machine settings.json. */
  getLayout(): Promise<LayoutState>;
  setLayout(layout: LayoutState): Promise<void>;
  /** Whether the first-launch welcome screen was dismissed by the user.
   * Stored as `welcome.dismissed` in settings.json. */
  getWelcomeDismissed(): Promise<boolean>;
  setWelcomeDismissed(value: boolean): Promise<void>;
  /** Whether the welcome was shown once after a template init. Stored as
   * `welcome.initShown`; `false` marks a pending show-after-init. */
  getWelcomeInitShown(): Promise<boolean>;
  setWelcomeInitShown(value: boolean): Promise<void>;
  /** Per-pane card grid min-width (CSS pixels). Returned as a fully-resolved
   *  object — missing keys are filled in with `DEFAULT_CARD_MIN_WIDTH` so
   *  the renderer never has to deal with `undefined`. */
  getCardMinWidth(): Promise<Required<CardMinWidthPrefs>>;
  /** Persist the user-edited card min-widths. Keys explicitly set to the
   *  built-in default are dropped from settings.json so the file stays
   *  small and re-defaulting works automatically when the bundled
   *  defaults change in a future release. */
  setCardMinWidth(prefs: CardMinWidthPrefs): Promise<void>;
  /** Per-pane set of expanded directory `relPath`s for the three tree
   *  panes. The empty-string entry stands in for the pane root. Returns a
   *  fully-resolved object — every key has at least an empty array so the
   *  renderer never has to deal with `undefined`. */
  getTreeExpansion(): Promise<Required<TreeExpansionPrefs>>;
  /** Persist the per-pane expanded-directory sets. The patch is a full
   *  replacement; pass `{}` to clear back to the all-collapsed default. */
  setTreeExpansion(prefs: TreeExpansionPrefs): Promise<void>;
  /** Branch names the Code-pane top-of-pane filter currently pins as
   *  visible on every app card. Always returns a deduped array (possibly
   *  empty); the renderer wraps it in a `Set` for membership tests. */
  getSelectedBranches(): Promise<string[]>;
  /** Persist the Code-pane pinned-branches set. Pass an empty array to
   *  hide every non-primary row (the on-purpose default). */
  setSelectedBranches(list: string[]): Promise<void>;
  /** Whether the branch-pin selector is in "All (sticky)" mode — every
   *  branch shown, new branches auto-pinned. Defaults to true when the
   *  field is undefined and `selectedBranches` is empty (preserves the
   *  old "empty = show all" behaviour). Issue #169. */
  getBranchFilterStickyAll(): Promise<boolean>;
  /** Persist the All-sticky mode flag. */
  setBranchFilterStickyAll(value: boolean): Promise<void>;
  /** Active scope (conception vs user) in the Skills pane.
   *  Persisted per-machine; defaults to `conception`. */
  getSkillsActiveScope(): Promise<SkillScope>;
  setSkillsActiveScope(scope: SkillScope): Promise<void>;
  /** Absolute path to `~/.config/condash/settings.json` (or platform equivalent),
   * for the settings modal's "Open externally" button. */
  getSettingsPath(): Promise<string>;
  /**
   * Raw text content of `settings.json`. Returns `''` when the file is
   * absent — the Settings modal treats that as "fresh defaults" and creates
   * the file on first save. Used to drive the Global tab's editor and to
   * compute inheritance badges by comparing against the conception's
   * `condash.json`.
   *
   * Verb-prefix note: this `get` paired with `writeGlobalSettings` breaks the
   * `read*`/`write*` file-backed pairing used elsewhere (`readNote`/`writeNote`,
   * `readTask`/`writeTask`). It is a known, contained inconsistency on one
   * resource — left as-is rather than renamed, since the channel string is the
   * IPC wire name and the contract is sound in practice. New file-backed
   * channels should use the `read*`/`write*` pair; `get*`/`set*` is for small
   * scalar prefs (theme, layout, …).
   */
  getGlobalSettingsRaw(): Promise<string>;
  /**
   * Atomic CAS write to `settings.json`. The main process canonicalises
   * the JSON through `globalSettingsSchema` before writing — so the bytes
   * that hit disk can differ from `newContent` (Zod reorders keys to
   * schema order). Returns whatever was actually written so the caller can
   * keep its CAS baseline aligned with disk.
   */
  writeGlobalSettings(expectedContent: string, newContent: string): Promise<string>;
  toggleStep(
    path: string,
    lineIndex: number,
    expectedMarker: StepMarker,
    newMarker: StepMarker,
  ): Promise<void>;
  editStepText(
    path: string,
    lineIndex: number,
    expectedText: string,
    newText: string,
  ): Promise<void>;
  addStep(path: string, text: string): Promise<void>;
  /** List a project directory's contents — files *and* directories (see
   *  `ProjectFileEntry.kind`), recursively, dot-entries skipped. Directory
   *  entries are included so the preview's file tree shows empty dirs. */
  listProjectFiles(path: string): Promise<ProjectFileEntry[]>;
  /** Create an empty file named `name` inside `<projectDir>/<dirRelPath>/`
   *  (`dirRelPath: ''` = the project root; `projectPath` is the README path
   *  or the project directory). The project dir must realpath to an actual
   *  item directory (`projects/<month>/<dated-slug>/`) and the target's
   *  parent must exist and resolve back under it; names with path
   *  separators, leading/trailing dots, or Windows reserved device names,
   *  and already-existing targets, are rejected. Returns the new file's
   *  absolute posix path. */
  createProjectFile(projectPath: string, dirRelPath: string, name: string): Promise<string>;
  /** Like `createProjectFile` but creates an empty directory. */
  createProjectDir(projectPath: string, dirRelPath: string, name: string): Promise<string>;
  /**
   * Set a project's `**Status**` field. On done-edges (close: prev != done →
   * done; reopen: done → prev != done) also append a `Closed.` /
   * `Reopened.` entry to `## Timeline`. Other transitions only edit the
   * header. The returned `TransitionResult.timelineAppended` is non-null
   * exactly when a timeline line was written, so the renderer can refresh
   * the popup's timeline pane and show a leftover-branch toast on close.
   */
  setStatus(
    path: string,
    newStatus: string,
    opts?: { summary?: string },
  ): Promise<TransitionResult>;
  /**
   * Create a new project / incident / document under
   * `projects/<YYYY-MM>/<YYYY-MM-DD>-<slug>/`. The renderer's "+ New
   * project" form dispatches here with the minimal field set (Apps stays
   * empty for now, the user fills it in later by editing the README or
   * via the popup). Returns the new directory and README paths so the
   * caller can refresh the list and auto-open the popup.
   */
  createProject(input: ProjectCreateInput): Promise<ProjectCreateResult>;
  /**
   * Slugs of the starred projects, from the conception-scoped
   * `starredProjects` config key. Drives the Projects-pane card star and its
   * starred-first ordering. Empty when nothing is starred or no conception is
   * set.
   */
  getStarredProjects(): Promise<string[]>;
  /**
   * Star or unstar one project by slug, persisting into
   * `<conception>/.condash/settings.json`. Returns the new full slug list so
   * the caller can reconcile without a second read.
   */
  setProjectStar(slug: string, starred: boolean): Promise<string[]>;
  /**
   * Drop the stars of the given done items, in one config write, and return
   * the surviving slug list. A star pins a live item to the top of its
   * section, so it does not outlive the close.
   *
   * The caller passes the done slugs because the Projects pane already holds
   * the parsed project list — deriving them in main would walk and parse the
   * whole tree again. A slug that is starred but absent from the argument is
   * left alone, so a partial list can only under-prune, never over-prune.
   */
  pruneStarredProjects(doneSlugs: string[]): Promise<string[]>;
  readNote(path: string): Promise<string>;
  /**
   * Atomically write `newContent` if disk still matches `expectedContent`.
   * For `condash.json`, the main process canonicalises the JSON
   * through the Zod schema before writing — so the bytes that hit disk can
   * differ from `newContent` (e.g. Zod reorders object keys to schema
   * order). Returns whatever was actually written so the caller can keep
   * its CAS baseline aligned with disk.
   */
  writeNote(path: string, expectedContent: string, newContent: string): Promise<string>;
  /**
   * Read one of the bundled help docs (`docs/<name>.md`). The main process
   * whitelists the shipped names; anything else rejects.
   */
  readHelpDoc(name: HelpDocName): Promise<string>;
  /**
   * Subscribe to per-path tree events emitted by the main-process file watcher.
   * Each callback receives a debounced batch. Returns an unsubscribe function.
   */
  onTreeEvents(callback: (events: TreeEvent[]) => void): () => void;
  /**
   * Subscribe to per-repo events emitted when a repo's working tree or
   * `.git/{index,HEAD,refs/heads}` changes. The renderer uses these to
   * patch a single `RepoEntry.dirty` (or a worktree's dirty count) in
   * place — no list refetch, no Suspense remount, dropdowns stay open.
   * Returns an unsubscribe function.
   */
  onRepoEvents(callback: (events: RepoEvent[]) => void): () => void;

  /** List the conception's configured agents (`agents` list in
   *  `condash.json` / `settings.json`), each a `{id,label,command}` launcher.
   *  Empty when no conception / no agents. */
  listAgents(): Promise<Agent[]>;

  /** List tasks defined under `<conception>/tasks/*`, each with its referenced
   *  agent, agent presence, and parsed markers. Empty when no conception. */
  listTasks(): Promise<TaskListItem[]>;
  /** Read one task by slug (name / agent / submit / prompt). Null when absent. */
  readTask(slug: string): Promise<TaskDef | null>;
  /** Create / update a task directory (`task.json` + `prompt.md`). When
   *  `previousSlug` differs from `slug`, the old directory is removed (rename).
   *  Returns the resolved slug. */
  writeTask(slug: string, def: TaskDef, previousSlug?: string): Promise<string>;
  /** Delete a task directory by slug. */
  deleteTask(slug: string): Promise<void>;
  /** Snapshot of the headless scheduled runs currently in flight — the Tasks
   *  pane's "Running" section. */
  listRunningTaskRuns(): Promise<RunningTaskRun[]>;
  /** Kill (and discard) the live run with this sid. False when none is live. */
  killTaskRun(sid: string): Promise<boolean>;
  /** Subscribe to the live headless task-run roster, pushed on each run start /
   *  exit so the Tasks pane's "Running" section updates without polling. The
   *  initial state is seeded by `listRunningTaskRuns()`. Returns an unsubscribe
   *  function. */
  onTaskRuns(callback: (runs: RunningTaskRun[]) => void): () => void;

  termSpawn(request: TermSpawnRequest): Promise<{ id: string; cwd: string }>;
  /** Relaunch an exited session with its original command, cwd, and side, and
   *  retire the dead row. Rejects for an unknown id or a still-running session. */
  termRestart(id: string): Promise<{ id: string; cwd: string }>;
  /** Read main-process performance vitals without disturbing the recording
   *  window. Cheap enough to poll from the perf pane. */
  perfVitals(): Promise<PerfVitals>;
  /** Turn performance recording on or off, persisting `terminal.perf.enabled`
   *  and reopening the recorder. Returns the resulting vitals. */
  perfSetEnabled(enabled: boolean): Promise<PerfVitals>;
  /** Ship one window of renderer counters into the main-process perf record.
   *  Sent once per 2.5 s drain while recording — never per frame. The reply is
   *  authoritative on whether to keep sampling, so the renderer stops on its own
   *  if recording ended without a push arriving. */
  perfRendererReport(report: RendererPerfReport): Promise<{ recording: boolean }>;
  /** Subscribe to performance-recording state. Fires whenever main applies the
   *  `terminal.perf.enabled` preference. Returns an unsubscribe function. */
  onPerfState(callback: (state: { recording: boolean }) => void): () => void;
  termWrite(id: string, data: string): Promise<void>;
  /**
   * Transcribe a recorded clip (push-to-talk) and insert the transcript into
   * session `id`'s PTY input through the same terminal-service write path
   * typed input uses. Native STT runs in main through OpenRouter only;
   * no model/provider fallback. An optional owner consumes that start's
   * one-use snapshot for pending/refused-start Stop. Empty transcript
   * and dead sessions are reported no-ops — `reason` names which, so the
   * pane can show a notice instead of writing nothing silently.
   */
  voiceTranscribe(
    id: string,
    clip: VoiceAudioClip,
    ownerId?: string,
  ): Promise<VoiceTranscribeResult>;
  /** Resolve key presence/source from last-saved settings in main, without
   *  validation, provider requests or returning key material. Takes no draft. */
  voiceCredentialStatus(): Promise<VoiceCredentialStatus>;
  /**
   * Reserve an owner-bound PCM session. Main snapshots model/keys/vocabulary
   * for periodic OpenRouter native captions and one full final WAV. The rate
   * must describe actual capture; refusal is typed `{ok:false, reason}`.
   */
  voiceStreamStart(request: VoiceStreamStartRequest): Promise<VoiceStreamStartResult>;
  /** Forward one chunk of raw s16le PCM (base64, no WAV header) from the
   *  recording tap to the active stream. No-op when no stream is live. */
  voiceStreamAudio(chunk: VoiceStreamChunk): Promise<void>;
  /**
   * Abort preview work, transcribe the full captured audio once with the
   * snapshotted OpenRouter model and vocabulary, and insert once into the
   * original target. Final words/boundaries can revise provisional captions.
   */
  voiceStreamStop(ownerId: string): Promise<VoiceTranscribeResult>;
  /** Abort the owner's active requests, fence late results and commit nothing. */
  voiceStreamCancel(ownerId: string): Promise<void>;
  /** Subscribe to accumulated partial transcripts pushed while a stream is
   *  live. Returns an unsubscribe function. */
  onVoicePartial(callback: (msg: VoicePartialMessage) => void): () => void;
  /**
   * Synthesize the session's recent visible output to speech (on-demand
   * readback — never automatic). Reads the same recent-output slice the
   * dashboard summarizer uses (recent scrollback, not a parsed "final
   * answer") and returns base64 MP3 for the renderer to play. Uses only
   * OpenRouter and the selected model/voice; errors never select a fallback.
   */
  voiceSpeak(id: string): Promise<VoiceSpeakResult>;
  /** Read the system clipboard via the main process. Used by the terminal's
   * Ctrl+V handler — the renderer's navigator.clipboard.readText() is
   * permission-gated and unreliable in Electron. */
  clipboardReadText(): Promise<string>;
  termResize(id: string, cols: number, rows: number): Promise<void>;
  /** The pty's current winsize, or null for an unknown session. Main owns the
   *  pty, so this is the only authoritative geometry — the renderer writes
   *  geometry but is never told it. Read when hydrating a hidden tab back into a
   *  DOM Terminal so the snapshot is replayed at the size its frame was drawn
   *  for (the alternate buffer never reflows, so replaying at any other size
   *  mangles a full-screen TUI irrecoverably). */
  termGeometry(id: string): Promise<{ cols: number; rows: number } | null>;
  /** Resolve a local OSC 8 document against the owning terminal's cwd and conception. */
  termResolveDocument(id: string, uri: string): Promise<string>;
  /** Find the existing files, folders and projects named in a terminal's plain
   *  text. Main looks relative paths up in the terminal's current folder, then in
   *  the projects of `linkedSlugs`, then in the conception. Read-only, with no
   *  workspace bound: opening a target stays bounded by the verb that opens it.
   *  `fresh` looks at the disk again instead of trusting an answer of the last 30 s. */
  termFindLinks(
    id: string,
    text: string,
    linkedSlugs: string[],
    fresh: boolean,
  ): Promise<TerminalLink[]>;
  termClose(id: string): Promise<void>;
  termGetPrefs(): Promise<TerminalPrefs>;
  /** Replace the persisted terminal prefs in settings.json. The patch is a
   * full replacement; pass `{}` to clear back to defaults. */
  termSetPrefs(prefs: TerminalPrefs): Promise<void>;
  termLatestScreenshot(dir: string): Promise<string | null>;
  /** Snapshot of currently-tracked sessions (live or recently exited). */
  termList(): Promise<TermSession[]>;
  /** Pull the buffered output for an existing session, used on renderer
   * mount to replay history into a freshly-created xterm. */
  termAttach(id: string): Promise<{ output: string; exited?: number } | null>;
  /** Re-side a session — used by the Code-pane pop-out button to surface a
   * running dev server in the bottom "My terms" pane. */
  termSetSide(id: string, side: 'my' | 'code'): Promise<void>;
  onTermData(callback: (msg: TermDataMessage) => void): () => void;
  onTermExit(callback: (msg: TermExitMessage) => void): () => void;
  /** Sessions changed (spawn / exit / close). Receives the full snapshot. */
  onTermSessions(callback: (sessions: TermSession[]) => void): () => void;
  /** The open, still-live tabs as `[{sid,cwd,repo,cmd}]` — the `{TABS}`
   *  provided-var payload (capability 2). Used to seed `{TABS}` for a manual
   *  task run from the Tasks pane. */
  termTabsContext(): Promise<TabInfo[]>;

  /** Latest dashboard snapshot (overview + per-tab cards + history), or `null`
   *  when the engine has not produced one yet. Read on Dashboard-pane mount so
   *  it shows the last state without waiting for the next cycle. */
  dashboardGetState(): Promise<DashboardState | null>;
  /** Resolved dashboard config minus the secret key (plus `hasApiKey`). Drives
   *  the Dashboard pane's accurate off / no-key / waiting empty states. */
  dashboardGetConfigView(): Promise<DashboardConfigView>;
  /** Run a one-shot completion against the given dashboard settings to verify
   *  the key / base URL / model work. Tests the unsaved draft values, so the
   *  user can confirm before saving. Resolves `{ ok, error? }`, never rejects. */
  dashboardTestConnection(settings: DashboardSettings): Promise<{ ok: boolean; error?: string }>;
  /** Force an immediate re-summarization of one tab card (the per-card "Update
   *  now" button), bypassing the interval and activity gate. No-ops when the
   *  engine is off / unkeyed / mid-cycle or the sid isn't a live tab. */
  dashboardRefreshTab(sid: string): Promise<void>;
  /** Subscribe to full dashboard-state snapshots pushed after each engine
   *  cycle. Returns an unsubscribe function. */
  onDashboardState(callback: (state: DashboardState) => void): () => void;
  /** Subscribe to the per-tab summaries pushed each cycle (tab titles + hover
   *  popovers). Returns an unsubscribe function. */
  onDashboardTabSummaries(callback: (msg: DashboardTabSummariesMessage) => void): () => void;

  /** Latest auto-sync engine status (phase + next-run ETA + last result). Read
   *  on the Settings section mount so it shows current state immediately. */
  autoSyncGetStatus(): Promise<AutoSyncStatus>;
  /** Run one auto-sync sweep now, regardless of the cadence (the "Commit &
   *  push now" button). Resolves the resulting status; no-ops when the engine is
   *  unarmed or already mid-sweep. */
  autoSyncNow(): Promise<AutoSyncStatus>;
  /** Subscribe to auto-sync status pushed on every engine state change. Returns
   *  an unsubscribe function. */
  onAutoSyncStatus(callback: (status: AutoSyncStatus) => void): () => void;
  /** Read-only sync snapshot of the conception checkout (uncommitted-file
   *  count, unpushed-commit count, recent commits) for the status-bar auto-sync
   *  indicator. Disjoint from the engine — never takes the sync lock. Zeroed
   *  when no conception is active or git can't be read. */
  syncStatusSnapshot(): Promise<SyncStatusSnapshot>;
  /** Aggregate shipped-skills sync state for the status-bar indicator: whether
   *  condash-shipped skills are installed and how many files are missing /
   *  outdated. Read-only. Not-installed defaults when no conception is active. */
  skillsSyncStatus(): Promise<SkillsSyncStatus>;

  /** List the day-directories present under
   * `<conception>/.condash/logs/` — newest first. Empty when no
   * conception is active or no logs have been captured. */
  logsListDays(): Promise<{ day: string; path: string; sessions: number }[]>;
  /** List session-file metadata (path, time, size, repo, cmd) for one
   * day. `day` is `YYYY-MM-DD`. */
  logsListSessions(day: string): Promise<TermLogSessionMeta[]>;
  /** Read a session's plain-text body + parsed `# condash: {...}` header /
   * footer metadata. */
  logsReadSession(filePath: string): Promise<TermLogSessionRead>;
  /** Wipe an entire day-directory. */
  logsDeleteDay(day: string): Promise<{ deleted: boolean }>;
  /** Delete a single session (one pty spawn). Bounded under
   *  `<conception>/.condash/logs/`; rejects paths outside the logs root
   *  or files that don't end in `.txt`. */
  logsDeleteSession(filePath: string): Promise<{ deleted: boolean }>;
  /** Enumerate the segregated task-run store under
   *  `.condash/{scheduled,manual}/<slug>/` (capabilities 1 + 4). One group per
   *  `<trigger>/<slug>`, runs newest-first. Powers the Logs pane's "Task runs"
   *  view; never reads `.condash/logs/`. */
  logsListTaskRuns(): Promise<TaskRunGroup[]>;

  /** Per-task config map keyed by slug (`{schedule?, excludeFromLogs?}`), from
   *  the effective config (capability 1). Empty when no conception. */
  getTaskConfig(): Promise<Record<string, TaskConfigEntry>>;
  /** Persist one task's config entry into `settings.json`'s `taskConfig`. An
   *  entry with neither a schedule nor `excludeFromLogs` is removed. */
  setTaskConfig(slug: string, entry: TaskConfigEntry): Promise<void>;

  /** Open the configured conception directory in the OS file manager. */
  openConceptionDirectory(): Promise<void>;
  /** Open an `http(s):` or `mailto:` URL with the OS default handler.
   *  Other schemes (incl. `file:`) are rejected for safety — call
   *  `openPath` for local filesystem paths. */
  openExternal(target: string): Promise<void>;
  /** Open a local filesystem path with the OS default handler. Used by
   *  the Settings modal's "Open externally" buttons for condash.json
   *  and settings.json. Caller must pass an absolute path. */
  openPath(target: string): Promise<void>;
  /** Reveal a file or directory in the OS file manager (selects it in its
   *  parent folder). Used by the "reveal in file manager" affordance on the
   *  Resources / Logs / Deliverables / Code card panes. Absolute path. */
  showInFolder(target: string): Promise<void>;
  /** Create a new note file under <projectPath>/notes/. The slug is sanitised
   *  and prefixed with the next zero-padded NN- counter. Returns the absolute
   *  path of the new file (always created — caller can then open it). */
  createProjectNote(projectPath: string, slug: string): Promise<string>;
  /** Create a new markdown file under one of the three tree panes'
   *  directories. `dirRelPath` is relative to the pane's on-disk root (`''`
   *  for the root). `filename` is sanitised to lowercase-hyphen and an
   *  `.md` extension is appended when missing. Resources accept any
   *  extension; knowledge / skills always force `.md`. Refuses to overwrite
   *  an existing file. Returns the new file's absolute path so the caller
   *  can re-fetch the tree and open the file in the editor.
   *  When `root === 'skills'`, `skillTab` selects which tab's directory is
   *  `root === 'skills'` is rejected — the Skills pane is read-only. */
  treeCreateMd(root: TreeRoot, dirRelPath: string, filename: string): Promise<string>;
  /** Create a new subdirectory under one of the two writable tree panes
   *  (Knowledge / Resources). `name` is sanitised to lowercase-hyphen.
   *  Idempotent: a no-op if the directory already exists, but always
   *  returns its absolute path. `root === 'skills'` is rejected. */
  treeMkdir(root: TreeRoot, dirRelPath: string, name: string): Promise<string>;
  /** Pop an OS file picker, then copy the chosen file into the target tree
   *  directory. Resolves to the destination's absolute path, or `null` when
   *  the user cancels. Refuses to overwrite an existing file.
   *  `root === 'skills'` is rejected. */
  treeImportFile(root: TreeRoot, dirRelPath: string): Promise<string | null>;
  /** Trigger app quit. Renderer is responsible for any user confirmation. */
  quitApp(): Promise<void>;
  /** App version + bundled release metadata used by the About modal.
   *  `platform` is the Node platform string (`linux`/`darwin`/`win32`) used
   *  by the renderer to pick OS-appropriate placeholders. */
  getAppInfo(): Promise<{
    name: string;
    version: string;
    electron: string;
    chrome: string;
    node: string;
    platform: Platform;
  }>;
  /** Build a `file://` URL for a local path (handles Windows drive letters
   *  and percent-encoding). Returns the URL plus the basename so the
   *  renderer can render it without doing its own POSIX-only path split. */
  pdfToFileUrl(path: string): Promise<{ url: string; filename: string }>;
  /** Where a path leads, symbolic links followed. The HTML note viewer asks
   *  before it follows a link, since anybody may have written the note. */
  locateInConception(path: string): Promise<PathLocation>;
  /** Export a rendered note as a PDF. `html` is the self-contained document
   *  the renderer built (see `note-modal-parts/export-pdf.ts`); `path` is the
   *  source note, used only to seed the save dialog's default `<name>.pdf`
   *  target. The main process pops the save dialog, prints the document in a
   *  hidden window via `printToPDF`, and writes the result. Resolves to the
   *  saved file's path, or `null` when the user cancels the dialog. */
  exportNotePdf(path: string, html: string): Promise<string | null>;
  /** Save an HTML note as one file that needs no other. `html` is the document
   *  the renderer built; `path` only seeds the save dialog. After the save, a
   *  message lists `missingImages`, the paths of images the file has not got.
   *  Resolves to the saved path, or `null` when the dialog is cancelled. */
  exportNoteHtml(path: string, html: string, missingImages: string[]): Promise<string | null>;
  /** An image of a note as a `data:` address, to put in an export, or why there
   *  is none: no such image inside the conception, or an address of more than
   *  `room` characters. The size is checked before the file is read. */
  readNoteImage(path: string, room: number): Promise<NoteImage>;
  /** The README and the notes of a project, read once, and the names of its
   *  other files. `path` is its README. Nothing is read from `local/`. */
  readProjectForExport(path: string): Promise<ProjectSource>;
  /** An image of a project for its export. `path` is its README, and
   *  `imagePath` starts at the conception. No image comes from a `local/`
   *  folder, by its name or through a link; `room` is as in `readNoteImage`. */
  readProjectImage(path: string, imagePath: string, room: number): Promise<ProjectImage>;
  /** Save a project as one HTML file. `path`, its README, only seeds the save
   *  dialog. Resolves to the saved path, or `null` when it is cancelled. */
  exportProjectHtml(path: string, html: string): Promise<string | null>;
  /** Save an svg block's diagram as a standalone `.svg` file. `defaultPath`
   *  only seeds the save dialog (`<note-stem>-<block-id>.svg` beside the
   *  note) — never read or written itself; the write target is whatever the
   *  user picks. `svg` is the sanitized, token-resolved markup the viewer
   *  drew. Resolves to the saved path, or `null` when the dialog is
   *  cancelled. */
  saveSvg(defaultPath: string, svg: string): Promise<string | null>;
  /**
   * Subscribe to commands sent by the application menu (File → Search,
   * File → Open conception directory, File → Quit). Returns an unsubscribe.
   */
  onMenuCommand(callback: (command: MenuCommand) => void): () => void;
  /** File → Open Recent → <path> click. Returns an unsubscribe. */
  onMenuOpenRecent(callback: (path: string) => void): () => void;
  /** File → Open Recent → Clear menu click. Returns an unsubscribe. */
  onMenuClearRecents(callback: () => void): () => void;
  /**
   * Subscribe to file-watcher status notices pushed by the main process — a
   * chokidar error (e.g. inotify exhaustion) that leaves coverage partial, so
   * the renderer can surface an actionable toast instead of the failure being
   * stderr-only. Returns an unsubscribe.
   */
  onWatcherStatus(callback: (message: WatcherStatusMessage) => void): () => void;
  /** The page of a webview was ended because it asked too much of the main
   *  process. `webContentsId` tells which webview. Returns an unsubscribe. */
  onPreviewStopped(callback: (webContentsId: number) => void): () => void;
}

/** A file-watcher status notice surfaced to the user (W3). */
export interface WatcherStatusMessage {
  message: string;
  kind: 'error' | 'info';
}

export type MenuCommand =
  | 'search'
  | 'open-folder'
  | 'open-conception'
  | 'open-settings'
  | 'new-project'
  | 'request-quit'
  | 'toggle-terminal'
  | 'show-code'
  | 'show-knowledge'
  | 'show-resources'
  | 'show-skills'
  | 'show-dashboard'
  | 'refresh'
  | 'about'
  | 'help-welcome'
  | 'help-quick-start'
  | 'help-shortcuts'
  | 'help-configuration'
  | 'help-cli'
  | 'help-why-markdown';

declare global {
  interface Window {
    condash: CondashApi;
  }
}
