import { batch, createEffect, createResource, createSignal, For, Show } from 'solid-js';
import { onMount, onCleanup } from 'solid-js';
import type {
  CardMinWidthPrefs,
  Platform,
  AppScopeMemoryPrefs,
  TerminalMemoryPrefs,
  TerminalPrefs,
  TerminalXtermPrefs,
  Theme,
  TreeEvent,
  ResolvedUiFonts,
  UiFontCategory,
  UiFontCategoryPrefs,
  UiFontPrefs,
} from '@shared/types';
import { DEFAULT_CARD_MIN_WIDTH, DEFAULT_UI_FONT_CATEGORY } from '@shared/types';
import {
  addActionTemplate,
  type ColorEntry,
  moveActionTemplate,
  patchActionTemplate,
  pruneEmpty,
  type Section,
  SECTIONS,
  SECTION_KEYS,
  SCOPE_FILE,
  SCOPE_GROUP_LABEL,
  SCOPE_ORDER,
  removeActionTemplate,
  stableEqual,
  TERMINAL_STRING_FIELDS,
} from './settings-modal-parts/data';
import { createSettingsDrafts } from './settings-modal-parts/drafts';
import { SearchProvider } from './settings-modal-parts/fields';
import { FileStateContext } from './settings-modal-parts/section-shell';
import {
  AppearanceSection,
  TerminalSection,
} from './settings-modal-parts/sections-appearance-and-terminal';
import { WorkspaceSection } from './settings-modal-parts/sections-workspace';
import {
  OpenWithSection,
  RepositoriesSection,
} from './settings-modal-parts/sections-repos-and-open-with';
import { RecentConceptionsSection } from './settings-modal-parts/section-recent-conceptions';
import { AgentsSection } from './settings-modal-parts/sections-agents';
import { SyncSection } from './settings-modal-parts/sections-sync';
import type { GuardWindow, ReportFailedSave } from './hooks/window-guards';
import { ActionBar, Button } from './actions';
import { IconClose } from './icons';
import { errorMessage } from './error-message';
import { DialogPanel } from './modal';
import { useModalEscHandler } from './modal-helpers';
import './settings-modal.css';

/**
 * Full-viewport Settings modal. One scrolling surface organised by topic, with
 * the rail grouped under two scope headers — Personal (writes the per-machine
 * `settings.json`) and This conception (writes `<conception>/.condash/settings.json`).
 *
 * Every setting has exactly one home, so each section appears once and carries
 * a scope chip naming its file. There is no inheritance, override, or diff —
 * the old two-tab + badge machinery was removed with the scope-partition
 * revamp.
 *
 * Writes are funnelled through `patchSettings` (settings.json) and
 * `patchConfig` (.condash/settings.json), each of which stages a draft; on Save
 * the drafts round-trip through the `writeGlobalSettings` / `writeNote` IPC's
 * atomic CAS so the schema-validation path stays consistent across the two
 * files.
 */

export function SettingsModal(props: {
  conceptionPath: string;
  /** The latest events of the conception. */
  treeEvents: TreeEvent[];
  theme: Theme;
  onChangeTheme: (theme: Theme) => void;
  /** Overlay a theme on the running UI without committing it — the picker
   *  drives this from its **staged selection**, and drops it (`null`) on
   *  unmount. Distinct from `onChangeTheme` so a preview never becomes the
   *  committed value the picker reads back as checked. */
  onPreviewTheme: (theme: Theme | null) => void;
  /** One-shot landing section at open (e.g. the Code pane's empty-state CTA
   *  opens Settings at Repositories). Falls back to the first rail section. */
  initialSection?: Section;
  /** Resolved card-min-width prefs (every key filled). Drives the live
   *  values shown in the Appearance section. */
  cardMinWidth: Required<CardMinWidthPrefs>;
  /** Commit a partial card-min-width patch. The renderer applies the new
   *  CSS variables and persists. */
  onChangeCardMinWidth: (patch: CardMinWidthPrefs) => void;
  /** Fully-resolved per-category UI fonts. Drives the live values shown in
   *  the Appearance section. */
  uiFonts: ResolvedUiFonts;
  /** Commit a partial per-category UI-font patch. The renderer applies the new
   *  CSS variables and persists. */
  onChangeUiFonts: (patch: UiFontPrefs) => void;
  /** Called once the global file, which is not watched, is written. */
  onGlobalSaved: () => void;
  /** The button that opens Settings: takes the focus on close when the opener cannot. */
  settingsButton: () => HTMLElement | undefined;
  onOpenConception: (path: string) => void;
  /** What takes Settings away asks about unsaved edits first. */
  guardWindow: GuardWindow;
  onClose: () => void;
}) {
  const {
    findConceptionFile,
    error,
    setError,
    savedAt,
    pending,
    setDraggingRepo,
    isDirty,
    heldBackMessage,
    fileOf,
    readErrorOf,
    refreshErrors,
    diskGlobal,
    diskConception,
    parsed,
    globalParsed,
    patchConfig,
    patchSettings,
    readAgain,
    bindText,
    flushDrafts,
    discardDrafts,
  } = createSettingsDrafts(props);

  const [section, setSection] = createSignal<Section>(props.initialSection ?? SECTIONS[0].id);
  // Captured at render time (NOT inside onMount): the parent clears the
  // one-shot `settingsSection` request as soon as the modal is up, so a
  // reactive read in onMount would see `undefined` and skip the landing.
  const landingSection = props.initialSection;

  /** What closes Settings, held while it asks about unsaved edits. An object of its own
   *  for each request, to tell it from a later one. */
  const [pendingLeave, setPendingLeave] = createSignal<{
    leave: () => void;
    reportFailedSave?: ReportFailedSave;
  } | null>(null);
  // Search filter — empty string disables filtering. Passed through
  // SearchProvider so every Subgroup can match its own keywords.
  const [searchQuery, setSearchQuery] = createSignal('');

  // Perf recording is deliberately NOT part of the draft/save flow the rest of
  // this modal uses. It routes through `perfSetEnabled`, the same verb the
  // Performance pane calls, because that verb both read-merge-writes the
  // `terminal` block and re-applies the preference to the running recorder. A
  // plain config patch would persist the flag and change nothing until the next
  // launch — `syncPerfLogging` is only called at boot, on a conception switch,
  // and by that verb. Hence: live state, applied immediately, no Save needed.
  const [perfRecording, setPerfRecording] = createSignal(false);
  onMount(() => {
    const readVitals = (): void => {
      void window.condash
        .perfVitals()
        .then((vitals) => setPerfRecording(vitals.recording))
        .catch(() => {
          /* keep the last reading; toggling re-syncs from the reply */
        });
    };
    readVitals();
    // Poll, don't read once. The Performance pane carries the same toggle and
    // polls on the same cadence, so a read-once checkbox silently contradicts
    // the pane the moment recording is flipped from there — and recording is
    // also switched off by a conception change, which no renderer initiates.
    const timer = setInterval(readVitals, 2500);
    onCleanup(() => clearInterval(timer));
  });
  const applyPerfRecording = async (value: boolean): Promise<void> => {
    try {
      const vitals = await window.condash.perfSetEnabled(value);
      setPerfRecording(vitals.recording);
    } catch (err) {
      // Surface it: a settings write can fail (ENOSPC, read-only home), and a
      // checkbox that silently springs back with no explanation is worse than
      // the error itself.
      setError(errorMessage(err));
    }
  };

  // Used to pick OS-appropriate placeholder text for path / shell fields.
  const [appInfo] = createResource(
    () => true,
    () => window.condash.getAppInfo(),
  );
  const platform = (): Platform | undefined => appInfo()?.platform;

  // One-shot landing scroll for the `initialSection` request (e.g. the Code
  // pane's empty-state CTA). The modal's data resources reflow the sections
  // when they resolve, so wait for them before moving the scroller — the
  // target section (Repositories, the last one) then lands at the container
  // bottom, where its content is fully visible.
  let landingScheduled = false;
  createEffect(() => {
    if (landingScheduled || landingSection === undefined) return;
    const isReading = SCOPE_ORDER.some((scope) => fileOf(scope).status === 'reading');
    if (isReading || appInfo() === undefined) return;
    landingScheduled = true;
    setTimeout(() => scrollToSection(landingSection, 'auto'), 0);
  });

  const attemptClose = (): void => {
    if (isDirty()) {
      setPendingLeave({ leave: props.onClose });
      return;
    }
    props.onClose();
  };

  let searchInput: HTMLInputElement | undefined;
  let keepEditingButton: HTMLButtonElement | undefined;
  // rAF guard for the scroller's onScroll → SECTIONS layout-read loop.
  let rafScheduled = false;
  // The question about unsaved edits is a window of its own.
  useModalEscHandler(
    () => (pendingLeave() ? setPendingLeave(null) : attemptClose()),
    () => (pendingLeave() ? keepEditingButton : searchInput),
  );
  props.guardWindow({
    place: 'overlay',
    element: () => searchInput,
    hasUnsaved: isDirty,
    question: {
      ask: (leave, reportFailedSave) => setPendingLeave({ leave, reportFailedSave }),
      isAsking: () => pendingLeave() !== null,
    },
  });

  // --- Per-section dirty pip ------------------------------------------

  /** True when any key owned by `id` differs between disk and the active
   *  draft — drives the rail's unsaved-changes pip. */
  const sectionDirty = (id: Section): boolean => {
    const keys = SECTION_KEYS[id];
    if (keys.length === 0) return false;
    const meta = SECTIONS.find((s) => s.id === id);
    const isGlobal = meta?.scope !== 'conception';
    const disk = isGlobal ? diskGlobal() : diskConception();
    const effective = isGlobal ? globalParsed() : parsed();
    for (const k of keys) {
      if (!stableEqual(disk[k], effective[k])) return true;
    }
    return false;
  };

  // --- External openers ----------------------------------------------

  const openConfigExternally = (): void => {
    void findConceptionFile().then((path) => window.condash.openPath(path));
  };

  const [settingsPathRes] = createResource(() => window.condash.getSettingsPath());

  const openSettingsExternally = (): void => {
    const path = settingsPathRes();
    if (path) void window.condash.openPath(path);
  };

  const closeQuestionAndLeave = (): void => {
    const request = pendingLeave();
    batch(() => {
      setPendingLeave(null);
      request?.leave();
    });
  };

  const handleSaveAndLeave = async (): Promise<void> => {
    const request = pendingLeave();
    const isSaved = await flushDrafts();
    // The user may have gone back to editing during the write.
    if (pendingLeave() !== request) return;
    if (!isSaved) {
      setPendingLeave(null);
      request?.reportFailedSave?.('the settings');
      // A change staged during the write is not on disk: the question stays.
    } else if (!isDirty()) closeQuestionAndLeave();
  };

  // --- Appearance (global) -------------------------------------------

  const globalTheme = (): Theme => globalParsed().theme ?? props.theme ?? 'system';
  const setGlobalTheme = (next: Theme): Promise<void> =>
    patchSettings((c) => {
      c.theme = next;
    });

  const uiFontOf = (category: UiFontCategory): Required<UiFontCategoryPrefs> => ({
    ...DEFAULT_UI_FONT_CATEGORY,
    ...props.uiFonts[category],
    ...(globalParsed().uiFonts?.[category] ?? {}),
  });
  const setGlobalUiFonts = (patch: UiFontPrefs): Promise<void> =>
    patchSettings((c) => {
      // Deep-merge each category so a family patch doesn't drop a saved
      // weight/size (and vice-versa).
      const merged: UiFontPrefs = { ...(c.uiFonts ?? {}) };
      for (const category of Object.keys(patch) as UiFontCategory[]) {
        merged[category] = { ...(merged[category] ?? {}), ...patch[category] };
      }
      c.uiFonts = merged;
    });

  const cardMinWidthGlobal = (key: keyof CardMinWidthPrefs): number =>
    globalParsed().cardMinWidth?.[key] ?? DEFAULT_CARD_MIN_WIDTH[key];

  const setGlobalCardMinWidth = (patch: CardMinWidthPrefs): Promise<void> =>
    patchSettings((c) => {
      const merged: CardMinWidthPrefs = { ...(c.cardMinWidth ?? {}), ...patch };
      for (const k of Object.keys(merged) as (keyof CardMinWidthPrefs)[]) {
        if (merged[k] === undefined) delete merged[k];
      }
      c.cardMinWidth = Object.keys(merged).length > 0 ? merged : undefined;
    });

  // --- Terminal prefs (global) ---------------------------------------

  const terminalPrefs = (): TerminalPrefs => (globalParsed().terminal as TerminalPrefs) ?? {};

  /** Mutate the `terminal` block. Hold the dynamic-row arrays aside while
   *  `pruneEmpty` cleans the scalar keys — otherwise pruneEmpty strips required
   *  `label`/`template` fields whose value is '' (blank-row placeholders) and
   *  leaves `{}` rows the schema rejects. */
  const patchTerminal = (mutator: (prefs: TerminalPrefs) => TerminalPrefs): Promise<void> =>
    patchSettings((c) => {
      const next = mutator({ ...((c.terminal as TerminalPrefs | undefined) ?? {}) });
      const { projectActions, newProjectActions, ...rest } = next;
      const cleaned = (pruneEmpty(rest) as TerminalPrefs) ?? {};
      if (projectActions !== undefined && projectActions.length > 0) {
        cleaned.projectActions = projectActions;
      }
      if (newProjectActions !== undefined && newProjectActions.length > 0) {
        cleaned.newProjectActions = newProjectActions;
      }
      c.terminal = Object.keys(cleaned).length > 0 ? cleaned : undefined;
    });

  const setTerminalString = (
    key: (typeof TERMINAL_STRING_FIELDS)[number]['key'],
    value: string,
  ): Promise<void> =>
    patchTerminal((p) => {
      const next = { ...p } as Record<string, unknown>;
      next[key] = value || undefined;
      return next as TerminalPrefs;
    });

  const patchProjectActionField = (
    index: number,
    patch: Partial<import('@shared/types').ActionTemplate>,
  ): Promise<void> =>
    patchTerminal((p) => ({
      ...p,
      projectActions: patchActionTemplate(p.projectActions, index, patch),
    }));

  const addProjectActionField = (): Promise<void> =>
    patchTerminal((p) => ({ ...p, projectActions: addActionTemplate(p.projectActions) }));

  const removeProjectActionField = (index: number): Promise<void> =>
    patchTerminal((p) => ({ ...p, projectActions: removeActionTemplate(p.projectActions, index) }));

  const moveProjectActionField = (index: number, delta: -1 | 1): Promise<void> =>
    patchTerminal((p) => ({
      ...p,
      projectActions: moveActionTemplate(p.projectActions, index, delta),
    }));

  const patchNewProjectActionField = (
    index: number,
    patch: Partial<import('@shared/types').ActionTemplate>,
  ): Promise<void> =>
    patchTerminal((p) => ({
      ...p,
      newProjectActions: patchActionTemplate(p.newProjectActions, index, patch),
    }));

  const addNewProjectActionField = (): Promise<void> =>
    patchTerminal((p) => ({ ...p, newProjectActions: addActionTemplate(p.newProjectActions) }));

  const removeNewProjectActionField = (index: number): Promise<void> =>
    patchTerminal((p) => ({
      ...p,
      newProjectActions: removeActionTemplate(p.newProjectActions, index),
    }));

  const moveNewProjectActionField = (index: number, delta: -1 | 1): Promise<void> =>
    patchTerminal((p) => ({
      ...p,
      newProjectActions: moveActionTemplate(p.newProjectActions, index, delta),
    }));

  const xtermPrefs = (): TerminalXtermPrefs => terminalPrefs().xterm ?? {};

  const updateXterm = (patch: Partial<TerminalXtermPrefs>): Promise<void> =>
    patchTerminal((p) => {
      const xterm = (p.xterm ?? {}) as TerminalXtermPrefs;
      const merged: TerminalXtermPrefs = { ...xterm, ...patch };
      if (patch.colors) {
        merged.colors = { ...(xterm.colors ?? {}), ...patch.colors };
      }
      return { ...p, xterm: merged };
    });

  const updateColor = (key: ColorEntry['key'], value: string): void =>
    void updateXterm({ colors: { [key]: value || undefined } as never });

  // Per-tab memory caps. Shallow-merge into `terminal.memory`,
  // pruning undefined keys so the config stays minimal.
  const updateMemory = (patch: Partial<TerminalMemoryPrefs>): Promise<void> =>
    patchTerminal((p) => {
      const memory = (p.memory ?? {}) as TerminalMemoryPrefs;
      const merged: TerminalMemoryPrefs = { ...memory };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) {
          delete (merged as Record<string, unknown>)[k];
        } else {
          (merged as Record<string, unknown>)[k] = v;
        }
      }
      return { ...p, memory: merged };
    });

  // App-scope backstop caps — a nested object under `terminal.memory.appScope`.
  const updateAppScopeMemory = (patch: Partial<AppScopeMemoryPrefs>): Promise<void> =>
    patchTerminal((p) => {
      const memory = (p.memory ?? {}) as TerminalMemoryPrefs;
      const appScope = (memory.appScope ?? {}) as AppScopeMemoryPrefs;
      const mergedApp: AppScopeMemoryPrefs = { ...appScope };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) {
          delete (mergedApp as Record<string, unknown>)[k];
        } else {
          (mergedApp as Record<string, unknown>)[k] = v;
        }
      }
      return { ...p, memory: { ...memory, appScope: mergedApp } };
    });

  // On by default: store only the explicit "off" state; `true` / undefined
  // prune to undefined so the block stays minimal (matches the memory.enabled
  // precedent).
  const setAutoRefreshOnTabSwitch = (value: boolean | undefined): Promise<void> =>
    patchTerminal((p) => ({ ...p, autoRefreshOnTabSwitch: value === false ? false : undefined }));

  // --- Scroll-to-section ---------------------------------------------

  const scrollToSection = (id: Section, behavior: ScrollBehavior = 'smooth'): void => {
    setSection(id);
    const el = document.getElementById(`settings-section-${id}`);
    if (el) el.scrollIntoView({ behavior, block: 'start' });
  };

  // --- Render --------------------------------------------------------

  return (
    <div class="modal-backdrop settings-modal-backdrop" onClick={attemptClose}>
      <DialogPanel
        class="modal settings-modal settings-modal--full"
        ariaLabel="Settings"
        firstFocus={() => searchInput}
        fallback={props.settingsButton}
      >
        <header class="modal-head settings-head">
          <button class="settings-back" onClick={attemptClose} title="Back (Esc)" aria-label="Back">
            <span class="settings-back-arrow" aria-hidden="true">
              ←
            </span>
            <span>Back</span>
          </button>
          <span class="modal-title">Settings</span>
          <Show when={pending()}>
            <span class="modal-saving" title="Saving">
              …
            </span>
          </Show>
          <Show when={savedAt() !== null && !pending() && !isDirty()}>
            <span class="modal-saved" title="Saved">
              ✓
            </span>
          </Show>
          <Show when={isDirty() && !pending()}>
            <span class="modal-dirty" title="Unsaved changes — click Save to write to disk">
              ●
            </span>
          </Show>
          <span class="settings-head-spacer" />
          <Button
            variant={isDirty() ? 'primary' : 'default'}
            class="settings-save"
            onClick={() => void flushDrafts()}
            disabled={!isDirty() || pending()}
            title="Save staged changes to disk"
          >
            Save
          </Button>
          <Button
            variant="default"
            onClick={discardDrafts}
            disabled={!isDirty() || pending()}
            title="Drop every staged change and revert to the file on disk"
          >
            Discard
          </Button>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={attemptClose}
            title="Close (Esc)"
            aria-label="Close settings"
          >
            <IconClose />
          </Button>
        </header>

        <div class="settings-search-bar">
          <input
            ref={searchInput}
            type="search"
            class="settings-search"
            placeholder="Search settings…"
            value={searchQuery()}
            onInput={(e) => setSearchQuery(e.currentTarget.value)}
            aria-label="Filter settings"
          />
          <Show when={searchQuery().trim().length > 0}>
            <button
              type="button"
              class="settings-search-clear"
              onClick={() => setSearchQuery('')}
              title="Clear search"
              aria-label="Clear search"
            >
              ×
            </button>
          </Show>
        </div>

        <For each={SCOPE_ORDER}>
          {(scope) => (
            <Show when={readErrorOf(scope)}>
              <div class="modal-error" role="alert">
                Cannot read {SCOPE_FILE[scope]} — {readErrorOf(scope)}. Its settings show as empty
                here, and cannot be changed until it is read.{' '}
                <Button size="sm" onClick={() => void readAgain(scope)}>
                  Read again
                </Button>
              </div>
            </Show>
          )}
        </For>
        <For each={SCOPE_ORDER}>
          {(scope) => (
            <Show when={refreshErrors()[scope]}>
              <div class="modal-error" role="alert">
                Cannot read {SCOPE_FILE[scope]} again — {refreshErrors()[scope]}. Its settings show
                as they were last read.
              </div>
            </Show>
          )}
        </For>
        <Show when={error() ?? heldBackMessage()}>
          <div class="modal-error">{error() ?? heldBackMessage()}</div>
        </Show>

        <div class="settings-shell">
          <nav class="settings-rail" aria-label="Settings sections">
            <For each={SCOPE_ORDER}>
              {(scope) => (
                <div class="settings-rail-group" data-scope={scope}>
                  <p class="settings-rail-group-head">{SCOPE_GROUP_LABEL[scope]}</p>
                  <ul class="settings-rail-list">
                    <For each={SECTIONS.filter((s) => s.scope === scope)}>
                      {(s) => (
                        <li>
                          <button
                            class="settings-rail-item"
                            classList={{ active: section() === s.id }}
                            onClick={() => scrollToSection(s.id)}
                          >
                            <span class="settings-rail-item-label">{s.label}</span>
                            <Show when={sectionDirty(s.id)}>
                              <span
                                class="settings-rail-item-pip"
                                title="Section has unsaved changes"
                                aria-label="Unsaved changes"
                              >
                                ●
                              </span>
                            </Show>
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                </div>
              )}
            </For>
            <div class="settings-rail-actions">
              <Button
                variant="default"
                onClick={openSettingsExternally}
                title={`Open ${SCOPE_FILE.global} with the OS default editor`}
              >
                Open {SCOPE_FILE.global}
              </Button>
              <Button
                variant="default"
                onClick={openConfigExternally}
                title={`Open ${SCOPE_FILE.conception} with the OS default editor`}
              >
                Open .condash/settings.json
              </Button>
            </div>
          </nav>

          <div
            class="settings-scroll"
            onScroll={(e) => {
              if (rafScheduled) return;
              rafScheduled = true;
              const scroller = e.currentTarget;
              requestAnimationFrame(() => {
                rafScheduled = false;
                const scrollerOffsetTop = scroller.offsetTop;
                const top = scroller.scrollTop + 8;
                let active: Section = SECTIONS[0].id;
                for (const s of SECTIONS) {
                  const el = document.getElementById(`settings-section-${s.id}`);
                  if (el && el.offsetTop - scrollerOffsetTop <= top) {
                    active = s.id;
                  }
                }
                if (active !== section()) setSection(active);
              });
            }}
          >
            <FileStateContext.Provider value={fileOf}>
              <SearchProvider query={searchQuery}>
                <RecentConceptionsSection
                  onOpen={props.onOpenConception}
                  onError={(err) => setError(errorMessage(err))}
                />

                <AppearanceSection
                  bindText={bindText}
                  theme={globalTheme}
                  previewTheme={props.onPreviewTheme}
                  setTheme={setGlobalTheme}
                  uiFont={uiFontOf}
                  setUiFonts={setGlobalUiFonts}
                  cardMinWidth={cardMinWidthGlobal}
                  setCardMinWidth={setGlobalCardMinWidth}
                />

                <TerminalSection
                  bindText={bindText}
                  prefs={terminalPrefs}
                  xterm={xtermPrefs}
                  setString={setTerminalString}
                  projectActions={() => terminalPrefs().projectActions ?? []}
                  patchProjectAction={patchProjectActionField}
                  addProjectAction={addProjectActionField}
                  removeProjectAction={removeProjectActionField}
                  moveProjectAction={moveProjectActionField}
                  newProjectActions={() => terminalPrefs().newProjectActions ?? []}
                  patchNewProjectAction={patchNewProjectActionField}
                  addNewProjectAction={addNewProjectActionField}
                  removeNewProjectAction={removeNewProjectActionField}
                  moveNewProjectAction={moveNewProjectActionField}
                  updateXterm={updateXterm}
                  updateColor={updateColor}
                  updateMemory={updateMemory}
                  updateAppScopeMemory={updateAppScopeMemory}
                  perfRecording={perfRecording}
                  setPerfRecording={applyPerfRecording}
                  setAutoRefreshOnTabSwitch={setAutoRefreshOnTabSwitch}
                  platform={platform}
                />

                <AgentsSection parsed={globalParsed} bindText={bindText} patch={patchSettings} />

                <OpenWithSection parsed={globalParsed} bindText={bindText} patch={patchSettings} />

                <SyncSection bindText={bindText} parsed={globalParsed} patch={patchSettings} />

                <WorkspaceSection
                  bindText={bindText}
                  parsed={parsed}
                  patch={patchConfig}
                  platform={platform}
                />

                <RepositoriesSection
                  parsed={parsed}
                  bindText={bindText}
                  patch={patchConfig}
                  onDragging={setDraggingRepo}
                />
              </SearchProvider>
            </FileStateContext.Provider>
          </div>
        </div>

        <Show when={pendingLeave()}>
          <div class="settings-confirm-backdrop" onClick={() => setPendingLeave(null)}>
            <DialogPanel
              class="settings-confirm"
              ariaLabel="Unsaved edits"
              firstFocus={() => keepEditingButton}
            >
              <h3>Save before closing?</h3>
              <p>You have staged changes that haven't been written to disk yet.</p>
              <ActionBar>
                <Button
                  ref={keepEditingButton}
                  variant="default"
                  onClick={() => setPendingLeave(null)}
                >
                  Keep editing
                </Button>
                <Button variant="danger" onClick={closeQuestionAndLeave}>
                  Discard and close
                </Button>
                <Button variant="primary" onClick={() => void handleSaveAndLeave()}>
                  Save and close
                </Button>
              </ActionBar>
            </DialogPanel>
          </div>
        </Show>
      </DialogPanel>
    </div>
  );
}
