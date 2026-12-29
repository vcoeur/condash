import { batch, createEffect, createMemo, createResource, createSignal, For, Show } from 'solid-js';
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
  type BindTextFn,
  type FindProblem,
  buildSavePayload,
  type ColorEntry,
  moveActionTemplate,
  nameOf,
  patchActionTemplate,
  pruneEmpty,
  type RawConfig,
  mergeRawConfig,
  type Section,
  SECTIONS,
  SECTION_KEYS,
  SCOPE_FILE,
  SCOPE_GROUP_LABEL,
  type SettingsScope,
  removeActionTemplate,
  stableEqual,
  TERMINAL_STRING_FIELDS,
  type TextField,
} from './settings-modal-parts/data';
import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import { SearchProvider } from './settings-modal-parts/fields';
import { type FileState, type ReadyFile, readyFile } from './settings-modal-parts/file-state';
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
import { followPath } from './path-changes';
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

const SCOPE_ORDER: SettingsScope[] = ['global', 'conception'];

/** The text typed in a field and not staged yet. */
interface TextDraft {
  text: string;
  field: TextField;
  /** What is wrong with it: it is not staged until it is corrected. */
  problem?: string;
}

/** What the text of a field on the page belongs to. */
interface BoundField {
  persisted: () => string | undefined;
  save: (value: string) => Promise<void>;
}

function labelOf(field: TextField): string {
  const label = field.labels?.[0];
  return (label && nameOf(label)) ?? 'A setting';
}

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
  // Always written there, wherever the file was read from: an older conception may still
  // have a legacy file.
  const writePath = `${props.conceptionPath}/.condash/settings.json`;
  const findConceptionFile = async (): Promise<string> =>
    (await window.condash.getConceptionConfigPath()) ?? writePath;

  const [section, setSection] = createSignal<Section>(props.initialSection ?? SECTIONS[0].id);
  // Captured at render time (NOT inside onMount): the parent clears the
  // one-shot `settingsSection` request as soon as the modal is up, so a
  // reactive read in onMount would see `undefined` and skip the landing.
  const landingSection = props.initialSection;
  const [error, setError] = createSignal<string | null>(null);
  const [savedAt, setSavedAt] = createSignal<number | null>(null);
  const [pending, setPending] = createSignal(false);

  // Two-layer draft model.
  //
  // - **Tree drafts** (globalDraft / conceptionDraft): the entire RawConfig
  //   object as it would be saved. Non-null means the user has staged at
  //   least one mutation that hasn't reached disk. Cleared by Save or Discard.
  // - **Text drafts** (textDrafts): per-input-id ephemeral string for
  //   mid-typing UX. Commits to its tree draft when the field is left, via the
  //   saver registered by `bindText`. Cleared on flush. One with a problem stays
  //   until the user corrects or discards it, and holds back every Save.
  const [globalDraft, setGlobalDraft] = createSignal<RawConfig | null>(null);
  const [conceptionDraft, setConceptionDraft] = createSignal<RawConfig | null>(null);
  const [textDrafts, setTextDrafts] = createSignal<Record<string, TextDraft>>({});
  /** The field typed in since it got the focus. It has no draft when its text is back at the
   *  saved one, and the next key may still come. */
  const [typedField, setTypedField] = createSignal<string | null>(null);
  const [isDraggingRepo, setDraggingRepo] = createSignal(false);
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

  const isDirty = (): boolean =>
    globalDraft() !== null || conceptionDraft() !== null || Object.keys(textDrafts()).length > 0;

  const wrongText = (): TextDraft | undefined =>
    Object.values(textDrafts()).find((draft) => draft.problem);
  /** Whether a Save was refused because of a wrong text that is still there. */
  const [isHeldBack, setHeldBack] = createSignal(false);
  createEffect(() => {
    if (!wrongText()) setHeldBack(false);
  });
  const heldBackMessage = (): string | null => {
    const wrong = isHeldBack() ? wrongText() : undefined;
    return wrong ? `Nothing saved yet. ${labelOf(wrong.field)}: ${wrong.problem}` : null;
  };

  const [globalFile, setGlobalFile] = createSignal<FileState>({ status: 'reading' });
  const [conceptionFile, setConceptionFile] = createSignal<FileState>({ status: 'reading' });
  const fileOf = (scope: SettingsScope): FileState =>
    scope === 'global' ? globalFile() : conceptionFile();
  const setFileOf = (scope: SettingsScope, file: FileState): void => {
    if (scope === 'global') setGlobalFile(file);
    else setConceptionFile(file);
  };
  const readErrorOf = (scope: SettingsScope): string | null => {
    const file = fileOf(scope);
    return file.status === 'unreadable' ? file.error : null;
  };

  const read = async (scope: SettingsScope): Promise<FileState> => {
    try {
      if (scope === 'global') return readyFile(await window.condash.getGlobalSettingsRaw());
      const path = await findConceptionFile();
      const text = await window.condash.readNote(path).catch(async (err) => {
        const isMissing = (await window.condash.locateInConception(path)) === 'missing';
        if (!isMissing) throw err;
        return null;
      });
      // The first save creates it.
      if (text === null) return readyFile('');
      // It may be half written: a draft started from it would replace what comes next.
      if (text === '') throw new Error('the file is empty');
      return readyFile(text);
    } catch (err) {
      return { status: 'unreadable', error: errorMessage(err) };
    }
  };

  /** Why a file that was read once cannot be read again. */
  const [refreshErrors, setRefreshErrors] = createSignal<Partial<Record<SettingsScope, string>>>(
    {},
  );
  /** A file that is not ready holds no edit. */
  const mayReplace = (scope: SettingsScope): boolean =>
    fileOf(scope).status !== 'ready' || (!isDirty() && typedField() === null && !isDraggingRepo());

  /** The rest of the app takes the theme of the file that Settings shows: it would come back
   *  to the old one when Settings closes and drops its preview. */
  const adoptTheme = ({ config }: ReadyFile): void => {
    if (config.theme && config.theme !== props.theme) props.onChangeTheme(config.theme);
  };
  const showFile = (scope: SettingsScope, file: FileState): void => {
    setFileOf(scope, file);
    if (scope === 'global' && file.status === 'ready') adoptTheme(file);
  };

  /** Show what a file holds now. An edit starts from the content on screen: an answer that
   *  comes after an edit or a save is dropped, and the file is read once more. */
  const refresh = async (scope: SettingsScope): Promise<void> => {
    const shown = fileOf(scope);
    let file = await read(scope);
    if (fileOf(scope) !== shown || !mayReplace(scope)) {
      markOutOfDate[scope]();
      return;
    }
    if (shown.status === 'ready') {
      if (shown.text && file.status === 'ready' && !file.text) {
        file = { status: 'unreadable', error: 'the file was deleted' };
      }
      // The last settings stay on screen: a save cannot replace the file, and says so.
      const error = file.status === 'unreadable' ? file.error : undefined;
      setRefreshErrors((errors) => ({ ...errors, [scope]: error }));
      if (file.status !== 'ready' || file.text === shown.text) return;
    }
    if (shown.status === 'unreadable' && file.status === 'ready') setError(null);
    showFile(scope, file);
  };
  const markOutOfDate: Record<SettingsScope, () => void> = {
    global: followPath({
      events: () => undefined,
      path: () => null,
      mayRead: () => mayReplace('global'),
      read: () => refresh('global'),
    }),
    conception: followPath({
      events: () => props.treeEvents,
      path: () => writePath,
      mayRead: () => mayReplace('conception'),
      read: () => refresh('conception'),
    }),
  };
  SCOPE_ORDER.forEach((scope) => markOutOfDate[scope]());
  // Nothing watches the global file.
  onCleanup(window.condash.onWindowFocus(markOutOfDate.global));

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

  // Saved-at indicator timer — shared by both writers so we only ever have one
  // pending clear in-flight, and closing the modal mid-grace doesn't fire
  // setSavedAt on a disposed scope.
  let savedAtTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSavedAtClear = (): void => {
    if (savedAtTimer !== null) clearTimeout(savedAtTimer);
    savedAtTimer = setTimeout(() => {
      setSavedAt((t) => (t && Date.now() - t > 1200 ? null : t));
      savedAtTimer = null;
    }, 1500);
  };
  onCleanup(() => {
    if (savedAtTimer !== null) clearTimeout(savedAtTimer);
  });

  // --- Parsed memos ---------------------------------------------------
  //
  // `disk*` memos reflect what's on disk now, empty while a file is not ready.
  // `parsed` / `globalParsed` overlay the active tree draft so every section,
  // pip, and bound input reads the draft-aware view.

  const configOf = (file: FileState): RawConfig => (file.status === 'ready' ? file.config : {});
  const diskConception = createMemo<RawConfig>(() => configOf(conceptionFile()));
  const diskGlobal = createMemo<RawConfig>(() => configOf(globalFile()));

  const parsed = createMemo<RawConfig>(() => conceptionDraft() ?? diskConception());
  const globalParsed = createMemo<RawConfig>(() => globalDraft() ?? diskGlobal());

  // --- Stage (draft-tree mutators) -----------------------------------

  /** Mutate the tree draft of a ready file, lazily seeding from disk on first
   *  stage. Synchronous; returns Promise<void> for call-site compatibility. */
  const stage = (scope: SettingsScope, mutator: (c: RawConfig) => void): Promise<void> => {
    const file = fileOf(scope);
    if (file.status === 'ready') {
      const setDraft = scope === 'global' ? setGlobalDraft : setConceptionDraft;
      setDraft((current) => {
        const base: RawConfig = current ? { ...current } : structuredClone(file.config);
        mutator(base);
        return base;
      });
    }
    return Promise.resolve();
  };

  /** Stage a mutation to the conception (.condash/settings.json) draft. */
  const patchConfig = (mutator: (config: RawConfig) => void): Promise<void> =>
    stage('conception', mutator);

  /** Stage a mutation to the global (settings.json) draft. */
  const patchSettings = (mutator: (settings: RawConfig) => void): Promise<void> =>
    stage('global', mutator);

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

  // --- Draft-buffered text input -------------------------------------

  const boundFields = new Map<string, BoundField>();
  /** The saved text of each field that was staged since: it may be put back, even when it
   *  is out of the limits. */
  const savedTexts = new Map<string, string>();

  const dropTextDraft = (id: string): void => {
    setTextDrafts((drafts) => {
      if (!(id in drafts)) return drafts;
      const { [id]: _dropped, ...others } = drafts;
      return others;
    });
  };

  /** Stage the text typed in a field, unless the field has left the page. */
  const stageTextDraft = (id: string): void => {
    const typed = textDrafts()[id];
    if (!typed || typed.problem) return;
    const bound = boundFields.get(id);
    if (bound && !savedTexts.has(id)) savedTexts.set(id, bound.persisted() ?? '');
    // At once: between the two, the field would show its old value and lose the caret.
    batch(() => {
      dropTextDraft(id);
      void bound?.save(typed.text);
    });
  };

  /** Read a file again that could not be read. */
  const readAgain = async (scope: SettingsScope): Promise<void> => {
    const file = await read(scope);
    // The answer to an earlier press came first, and its file may be edited by now.
    if (fileOf(scope).status !== 'unreadable') return;
    if (file.status === 'unreadable') {
      setError(`Still cannot read ${SCOPE_FILE[scope]} — ${file.error}.`);
      return;
    }
    setError(null);
    showFile(scope, file);
  };

  /**
   * Bind a text input. On every keystroke the value lives in `textDrafts`; when the
   * field is left it is staged into the tree draft. Nothing reaches disk until Save
   * is clicked.
   *
   * @param id Names the field for as long as it is on the page. In a list, it is made
   *   of the key of the row, never of its position, which another row may take.
   * @param persisted The staged or saved value.
   * @param save Stages a value.
   * @param findProblem Finds what is wrong with the text, which is then not staged.
   */
  const bindField = (
    id: string,
    persisted: () => string | undefined,
    save: (value: string) => Promise<void>,
    findProblem?: FindProblem,
  ): ReturnType<BindTextFn> => {
    boundFields.set(id, { persisted, save });
    const endTyping = (): void => {
      stageTextDraft(id);
      setTypedField((typed) => (typed === id ? null : typed));
    };
    onCleanup(() => {
      boundFields.delete(id);
      // A field that is only updated is bound again by then.
      queueMicrotask(() => {
        if (boundFields.has(id)) return;
        dropTextDraft(id);
        setTypedField((typed) => (typed === id ? null : typed));
      });
    });
    const value = (): string => textDrafts()[id]?.text ?? persisted() ?? '';
    return {
      value: value(),
      onInput: ({ currentTarget: field }) => {
        setTypedField(id);
        // A text that is no number reads as empty, and binding that would erase it.
        const isReadable = !field.validity.badInput;
        if (isReadable && field.value === (persisted() ?? '')) {
          dropTextDraft(id);
          return;
        }
        const isPutBack = isReadable && field.value === savedTexts.get(id);
        const problem = isPutBack ? undefined : findProblem?.(field);
        const text = isReadable ? field.value : value();
        setTextDrafts((drafts) => ({ ...drafts, [id]: { text, field, problem } }));
      },
      onChange: endTyping,
      // The browser sends no `change` for a text that ends as it began.
      onBlur: endTyping,
    };
  };
  const bindText: BindTextFn = Object.assign(bindField, {
    problemOf: (id: string) => textDrafts()[id]?.problem,
  });

  /** Stage what is typed in a field that was not left. First step of any flush. */
  const drainTextDrafts = (): void => {
    batch(() => Object.keys(textDrafts()).forEach(stageTextDraft));
  };

  const serialiseDraft = (draft: RawConfig): string =>
    JSON.stringify(buildSavePayload(draft), null, 2) + '\n';

  /**
   * Write a single tree draft to disk through its CAS write IPC. Returns true
   * if it actually wrote (false when the serialized draft matches disk).
   *
   * **On drift, rebase and retry once rather than failing.** The modal holds
   * its CAS baseline for as long as it is open, so *any* write to the same file
   * meanwhile invalidates it — the status-bar theme cycle, a second condash
   * window, `condash config set`, a hand edit. Surfacing that as a conflict
   * rejected the user's whole staged batch with no way to act on it: the only
   * exit was to close the modal and lose every edit. Instead the draft is
   * three-way merged against the file's new content (`baseline` = what the
   * draft was seeded from) and re-written against the fresh baseline, so the
   * external change and the staged edits both survive.
   *
   * Exactly one retry. A second drift means something is writing continuously,
   * and a loop would either spin or livelock the Save button; the conflict
   * surfaces then, as it did before.
   *
   * **The rebase is refused unless the file's new content actually parses.**
   * Merging against `{}` instead would read every key the user did *not* touch
   * as "deleted on disk".
   * A Save would then quietly reduce `settings.json` to the handful of keys in
   * the draft, taking `lastConceptionPath` and the whole terminal block with it.
   * That is the data loss this retry exists to prevent, arriving through a
   * different door and worse for being silent: the plain conflict at least
   * failed loudly. Same for a file that vanished (`''` reads as `{}`).
   */
  const writeTreeDraft = async (
    draft: RawConfig,
    baseline: RawConfig,
    expected: string,
    reread: () => Promise<string>,
    write: (text: string, next: string) => Promise<string>,
    onWritten: (written: ReadyFile) => void,
  ): Promise<boolean> => {
    const next = serialiseDraft(draft);
    if (next === expected) {
      // Such as a blank row, which is never written: nothing is left to save.
      onWritten(readyFile(expected));
      return false;
    }
    let written: string;
    try {
      written = await write(expected, next);
    } catch (err) {
      if (!(err as Error).message?.includes(WRITE_DRIFT_MARKER)) throw err;
      const fresh = await reread();
      // Nothing safe to rebase onto — surface the drift rather than merging
      // against an empty object. See the note above.
      if (!fresh) throw err;
      let freshFile: ReadyFile;
      try {
        freshFile = readyFile(fresh);
      } catch {
        throw err;
      }
      const rebased = serialiseDraft(mergeRawConfig(baseline, draft, freshFile.config));
      // The external write already says everything the draft did — nothing left
      // to persist, so adopt disk as the new baseline and report "no write".
      if (rebased === fresh) {
        onWritten(freshFile);
        return false;
      }
      written = await write(fresh, rebased);
    }
    onWritten(readyFile(written));
    return true;
  };

  /** What is left of a draft once `submitted` is saved in `onDisk`: nothing, or
   *  what was staged during the write, on top of the new content of the file. */
  const draftAfterWrite = (
    draft: RawConfig | null,
    submitted: RawConfig,
    onDisk: RawConfig,
  ): RawConfig | null => {
    if (!draft || stableEqual(draft, submitted)) return null;
    const rebased = mergeRawConfig(submitted, draft, onDisk);
    // A copy: some edits change a draft in place, and the file must keep what was read.
    return stableEqual(rebased, onDisk) ? null : structuredClone(rebased);
  };

  let writing: Promise<boolean> | null = null;
  /** Persist what is staged at this moment, or once the write under way has ended: its
   *  result is what the next one starts from. Resolves to whether nothing failed. */
  const flushDrafts = async (): Promise<boolean> => {
    while (writing) await writing;
    writing = writeDrafts();
    try {
      return await writing;
    } finally {
      writing = null;
    }
  };

  /** Writes proceed in parallel across the two files but each goes through its own
   *  CAS guard. */
  const writeDrafts = async (): Promise<boolean> => {
    drainTextDrafts();
    setError(null);
    if (wrongText()) {
      setHeldBack(true);
      return false;
    }
    if (!globalDraft() && !conceptionDraft()) {
      setSavedAt(Date.now());
      scheduleSavedAtClear();
      return true;
    }
    setPending(true);
    try {
      const tasks: Promise<unknown>[] = [];
      // Copies: some edits change the rows of a draft in place.
      const gd = structuredClone(globalDraft());
      const ownFile = globalFile();
      if (gd && ownFile.status === 'ready') {
        tasks.push(
          writeTreeDraft(
            gd,
            ownFile.config,
            ownFile.text,
            () => window.condash.getGlobalSettingsRaw(),
            (text, next) => window.condash.writeGlobalSettings(text, next),
            (written) => {
              setGlobalFile(written);
              savedTexts.clear();
              // Live-fire theme + card-min-width once the global file changed,
              // so the rest of the app picks up the new CSS variables.
              const g = written.config;
              adoptTheme(written);
              if (g.uiFonts) props.onChangeUiFonts(g.uiFonts);
              if (g.cardMinWidth) props.onChangeCardMinWidth(g.cardMinWidth);
              props.onGlobalSaved();
              setGlobalDraft((draft) => draftAfterWrite(draft, gd, g));
            },
          ),
        );
      }
      const cd = structuredClone(conceptionDraft());
      const treeFile = conceptionFile();
      if (cd && treeFile.status === 'ready') {
        tasks.push(
          writeTreeDraft(
            cd,
            treeFile.config,
            // Also when read from a legacy file: the save moves it to `writePath` first.
            treeFile.text,
            () => window.condash.readNote(writePath),
            (text, next) => window.condash.writeNote(writePath, text, next),
            (written) => {
              setConceptionFile(written);
              savedTexts.clear();
              setConceptionDraft((draft) => draftAfterWrite(draft, cd, written.config));
            },
          ),
        );
      }
      await Promise.all(tasks);
      setSavedAt(Date.now());
      scheduleSavedAtClear();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setPending(false);
    }
  };

  /** Drop every staged change. The next render falls back to disk content. */
  const discardDrafts = (): void => {
    const typed = Object.entries(textDrafts());
    batch(() => {
      setGlobalDraft(null);
      setConceptionDraft(null);
      setTextDrafts({});
      setError(null);
    });
    savedTexts.clear();
    // A text that is no number never was the value of its field, which still shows it.
    typed.forEach(([id, { field }]) => (field.value = boundFields.get(id)?.persisted() ?? ''));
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
