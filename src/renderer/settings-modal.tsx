import { batch, createEffect, createMemo, createResource, createSignal, For, Show } from 'solid-js';
import { onMount, onCleanup } from 'solid-js';
import type {
  CardMinWidthPrefs,
  Platform,
  AppScopeMemoryPrefs,
  TerminalLoggingPrefs,
  TerminalMemoryPrefs,
  TerminalPrefs,
  TerminalXtermPrefs,
  Theme,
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
  type SettingsTab,
  removeActionTemplate,
  stableEqual,
  TERMINAL_STRING_FIELDS,
  type TextField,
} from './settings-modal-parts/data';
import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import { SearchProvider } from './settings-modal-parts/fields';
import { parseErrorOf, parseRawConfig } from './settings-modal-parts/parse';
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
import { VoiceSection } from './settings-modal-parts/sections-voice';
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
  target: SettingsTab;
  persisted: () => string | undefined;
  save: (value: string) => Promise<void>;
}

function labelOf(field: TextField): string {
  return field.labels?.[0]?.querySelector('span')?.textContent ?? 'A setting';
}

export function SettingsModal(props: {
  conceptionPath: string;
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
  /** Mirror a saved `voice.enabled` into the running UI so the terminal-pane
   *  Dictate/Read controls follow the setting without a reload. Fired from the
   *  global-write callback, so it always carries the on-disk truth. */
  onChangeVoiceEnabled: (next: boolean) => void;
  /** Mirror a saved `voice.pptShortcut` into the running UI so the
   *  push-to-talk chord follows the setting without a reload. Verbatim:
   *  undefined → default chord, '' → disabled. */
  onChangeVoicePptShortcut?: (next: string | undefined) => void;
  /** The button that opens Settings: takes the focus on close when the opener cannot. */
  settingsButton: () => HTMLElement | undefined;
  onOpenConception: (path: string) => void;
  /** What takes Settings away asks about unsaved edits first. */
  guardWindow: GuardWindow;
  onClose: () => void;
}) {
  // Conception read path: `.condash/settings.json` (canonical) or a legacy
  // fallback. Write path: always `.condash/settings.json`.
  const writePath = `${props.conceptionPath}/.condash/settings.json`;
  const [readPath, { mutate: mutateReadPath }] = createResource(
    () => props.conceptionPath,
    () => window.condash.getConceptionConfigPath(),
  );
  const configurationPath = (): string => readPath() ?? writePath;

  const [section, setSection] = createSignal<Section>(props.initialSection ?? SECTIONS[0].id);
  // Captured at render time (NOT inside onMount): the parent clears the
  // one-shot `settingsSection` request as soon as the modal is up, so a
  // reactive read in onMount would see `undefined` and skip the landing.
  const landingSection = props.initialSection;
  const [error, setError] = createSignal<string | null>(null);
  const [savedAt, setSavedAt] = createSignal<number | null>(null);
  const [pending, setPending] = createSignal(false);
  const [voiceSavedRevision, setVoiceSavedRevision] = createSignal(0);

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
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const isDirty = (): boolean =>
    globalDraft() !== null || conceptionDraft() !== null || Object.keys(textDrafts()).length > 0;

  // Refetched with a text, when the file was read again after a failure.
  const [content, { mutate: mutateContent, refetch: resetContent }] = createResource<
    string,
    string
  >(
    () => configurationPath(),
    (path, { refetching }) =>
      typeof refetching === 'string' ? refetching : window.condash.readNote(path),
  );

  // Raw text of `settings.json`. Empty string means the file doesn't exist yet
  // on this machine — the modal still renders, the first save creates it.
  const [globalContent, { mutate: mutateGlobalContent, refetch: resetGlobalContent }] =
    createResource<string>((_source, { refetching }) =>
      typeof refetching === 'string' ? refetching : window.condash.getGlobalSettingsRaw(),
    );

  /** The text of each file as far as it is known: a resource that failed throws when
   *  it is read, and Settings must still close. */
  const conceptionText = (): string | undefined => (content.error ? '' : content());
  const globalText = (): string | undefined => (globalContent.error ? '' : globalContent());

  /** Why a file could not be read, broken JSON included. Its draft then starts from
   *  nothing, so it is never written nor merged: it would replace every list there. */
  const readErrorOf = (target: SettingsTab): string | null => {
    const error: unknown = target === 'global' ? globalContent.error : content.error;
    if (error) return errorMessage(error);
    return parseErrorOf((target === 'global' ? globalText() : conceptionText()) ?? '');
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
    if (conceptionText() === undefined || globalText() === undefined || appInfo() === undefined) {
      return;
    }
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
  // `disk*` memos reflect what's on disk now (CAS baseline at save time).
  // `parsed` / `globalParsed` overlay the active tree draft so every section,
  // pip, and bound input reads the draft-aware view.

  const diskConception = createMemo<RawConfig>(() => parseRawConfig(conceptionText() ?? ''));
  const diskGlobal = createMemo<RawConfig>(() => parseRawConfig(globalText() ?? ''));

  const parsed = createMemo<RawConfig>(() => conceptionDraft() ?? diskConception());
  const globalParsed = createMemo<RawConfig>(() => globalDraft() ?? diskGlobal());

  // --- Stage (draft-tree mutators) -----------------------------------

  /** Mutate the tree draft for `target`, lazily seeding from disk on first
   *  stage. Synchronous; returns Promise<void> for call-site compatibility. */
  const stage = (target: SettingsTab, mutator: (c: RawConfig) => void): Promise<void> => {
    if (target === 'global') {
      setGlobalDraft((current) => {
        const base: RawConfig = current ? { ...current } : structuredClone(diskGlobal());
        mutator(base);
        return base;
      });
    } else {
      setConceptionDraft((current) => {
        const base: RawConfig = current ? { ...current } : structuredClone(diskConception());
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
    void window.condash.openPath(configurationPath());
  };

  const [settingsPathRes] = createResource(() => window.condash.getSettingsPath());

  const openSettingsExternally = (): void => {
    const path = settingsPathRes();
    if (path) void window.condash.openPath(path);
  };

  // --- Draft-buffered text input -------------------------------------

  const boundFields = new Map<string, BoundField>();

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
    // At once: between the two, the field would show its old value and lose the caret.
    batch(() => {
      dropTextDraft(id);
      void boundFields.get(id)?.save(typed.text);
    });
  };

  /** Whether a text typed in a field belongs to this file. */
  const isTextOf = (id: string, target: SettingsTab): boolean =>
    boundFields.get(id)?.target === target;

  const hasChangesTo = (target: SettingsTab): boolean =>
    (target === 'global' ? globalDraft() : conceptionDraft()) !== null ||
    Object.keys(textDrafts()).some((id) => isTextOf(id, target));

  /** Drop what is staged and typed for one file. */
  const dropChangesTo = (target: SettingsTab): void => {
    const typed = Object.entries(textDrafts()).filter(([id]) => isTextOf(id, target));
    batch(() => {
      if (target === 'global') setGlobalDraft(null);
      else setConceptionDraft(null);
      typed.forEach(([id]) => dropTextDraft(id));
    });
    // A text that is no number never was the value of its field, which still shows it.
    typed.forEach(([id, { field }]) => (field.value = boundFields.get(id)?.persisted() ?? ''));
  };

  /** Read a file again that could not be read. Drops the changes made to it meanwhile, if
   *  the button said so when it was pressed. */
  const readAgain = async (target: SettingsTab): Promise<void> => {
    const mayDrop = hasChangesTo(target);
    try {
      const text = await (target === 'global'
        ? window.condash.getGlobalSettingsRaw()
        : window.condash.readNote(configurationPath()));
      if (!readErrorOf(target) || (hasChangesTo(target) && !mayDrop)) return;
      const parseError = parseErrorOf(text);
      if (parseError) throw new Error(parseError);
      setError(null);
      dropChangesTo(target);
      void (target === 'global' ? resetGlobalContent(text) : resetContent(text));
    } catch (err) {
      setError(`Still cannot read ${SCOPE_FILE[target]} — ${errorMessage(err)}.`);
    }
  };

  /**
   * Bind the text inputs of one file. On every keystroke the value lives in
   * `textDrafts`; when the field is left it is staged into the tree draft. Nothing
   * reaches disk until Save is clicked.
   *
   * @param id Names the field for as long as it is on the page. In a list, it is made
   *   of the key of the row, never of its position, which another row may take.
   * @param persisted The staged or saved value.
   * @param save Stages a value.
   * @param findProblem Finds what is wrong with the text, which is then not staged.
   */
  const bindTextOf = (target: SettingsTab): BindTextFn => {
    const bind = (
      id: string,
      persisted: () => string | undefined,
      save: (value: string) => Promise<void>,
      findProblem?: FindProblem,
    ): ReturnType<BindTextFn> => {
      boundFields.set(id, { target, persisted, save });
      onCleanup(() => {
        boundFields.delete(id);
        // A field that is only updated is bound again by then.
        queueMicrotask(() => {
          if (!boundFields.has(id)) dropTextDraft(id);
        });
      });
      const value = (): string => textDrafts()[id]?.text ?? persisted() ?? '';
      return {
        value: value(),
        onInput: ({ currentTarget: field }) => {
          const problem = findProblem?.(field);
          if (!problem && field.value === (persisted() ?? '')) {
            dropTextDraft(id);
            return;
          }
          // A text that is no number reads as empty, and binding that would erase it.
          const text = field.validity.badInput ? value() : field.value;
          setTextDrafts((drafts) => ({ ...drafts, [id]: { text, field, problem } }));
        },
        onChange: () => stageTextDraft(id),
        // The browser sends no `change` for a text that ends as it began.
        onBlur: () => stageTextDraft(id),
      };
    };
    return Object.assign(bind, { problemOf: (id: string) => textDrafts()[id]?.problem });
  };
  const bindGlobalText = bindTextOf('global');
  const bindConceptionText = bindTextOf('conception');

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
   * `parseRawConfig` falls back to `{}` for unparseable text — a deliberate
   * choice elsewhere, so the editor still mounts on a broken file — and merging
   * against `{}` reads every key the user did *not* touch as "deleted on disk".
   * A Save would then quietly reduce `settings.json` to the handful of keys in
   * the draft, taking `lastConceptionPath` and the whole terminal block with it.
   * That is the data loss this retry exists to prevent, arriving through a
   * different door and worse for being silent: the plain conflict at least
   * failed loudly. Same for a file that vanished (`''` parses to `{}` too).
   */
  const writeTreeDraft = async (
    draft: RawConfig,
    baseline: string,
    expected: string,
    reread: () => Promise<string>,
    write: (text: string, next: string) => Promise<string>,
    onWritten: (written: string) => void,
  ): Promise<boolean> => {
    const next = serialiseDraft(draft);
    if (next === expected) {
      // Such as a blank row, which is never written: nothing is left to save.
      onWritten(expected);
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
      if (!fresh || parseErrorOf(fresh) !== null) throw err;
      const rebased = serialiseDraft(
        mergeRawConfig(parseRawConfig(baseline), draft, parseRawConfig(fresh)),
      );
      // The external write already says everything the draft did — nothing left
      // to persist, so adopt disk as the new baseline and report "no write".
      if (rebased === fresh) {
        onWritten(fresh);
        return false;
      }
      written = await write(fresh, rebased);
    }
    onWritten(written);
    return true;
  };

  /** What is left of a draft once `submitted` is on disk as `written`: nothing, or
   *  what was staged during the write, on top of the new content of the file. */
  const draftAfterWrite = (
    draft: RawConfig | null,
    submitted: RawConfig,
    written: string,
  ): RawConfig | null => {
    if (!draft || stableEqual(draft, submitted)) return null;
    const onDisk = parseRawConfig(written);
    const rebased = mergeRawConfig(submitted, draft, onDisk);
    return stableEqual(rebased, onDisk) ? null : rebased;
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
    const [wrong] = Object.values(textDrafts());
    if (wrong) {
      setError(`Nothing saved yet. ${labelOf(wrong.field)}: ${wrong.problem}`);
      return false;
    }
    setError(null);
    if (!globalDraft() && !conceptionDraft()) {
      setSavedAt(Date.now());
      scheduleSavedAtClear();
      return true;
    }
    setPending(true);
    try {
      const tasks: Promise<unknown>[] = [];
      // Copies: some edits change the rows of a draft in place.
      const gd = readErrorOf('global') ? null : structuredClone(globalDraft());
      if (gd) {
        tasks.push(
          writeTreeDraft(
            gd,
            globalText() ?? '',
            globalText() ?? '',
            () => window.condash.getGlobalSettingsRaw(),
            (text, next) => window.condash.writeGlobalSettings(text, next),
            (written) => {
              mutateGlobalContent(written);
              setVoiceSavedRevision((revision) => revision + 1);
              // Live-fire theme + card-min-width once the global file changed,
              // so the rest of the app picks up the new CSS variables.
              const g = parseRawConfig(written);
              if (g.theme && g.theme !== props.theme) props.onChangeTheme(g.theme);
              if (g.uiFonts) props.onChangeUiFonts(g.uiFonts);
              if (g.cardMinWidth) props.onChangeCardMinWidth(g.cardMinWidth);
              // Voice is a plain boolean mirror — fire it on every global write
              // (not only when the key is present) so an external edit that
              // dropped the key also lands as off. The PTT chord rides the
              // same flush (verbatim — '' disables, undefined means default).
              props.onChangeVoiceEnabled(g.voice?.enabled === true);
              props.onChangeVoicePptShortcut?.(g.voice?.pptShortcut);
              setGlobalDraft((draft) => draftAfterWrite(draft, gd, written));
            },
          ),
        );
      }
      const cd = readErrorOf('conception') ? null : structuredClone(conceptionDraft());
      if (cd) {
        const readFrom = configurationPath();
        const expectedConception = readFrom === writePath ? (conceptionText() ?? '') : '';
        tasks.push(
          writeTreeDraft(
            cd,
            // The draft was seeded from whatever `configurationPath()` resolved
            // to, which on an unmigrated conception is a legacy file elsewhere —
            // so the merge baseline is that text even when the CAS expectation
            // for the (not-yet-existing) canonical path is the empty string.
            conceptionText() ?? '',
            expectedConception,
            () => window.condash.readNote(writePath),
            (text, next) => window.condash.writeNote(writePath, text, next),
            (written) => {
              mutateContent(written);
              if (readFrom !== writePath) mutateReadPath(writePath);
              setConceptionDraft((draft) => draftAfterWrite(draft, cd, written));
            },
          ),
        );
      }
      await Promise.all(tasks);
      const unread = SCOPE_ORDER.filter((target) => readErrorOf(target) && hasChangesTo(target));
      if (unread.length > 0) {
        const files = unread.map((target) => SCOPE_FILE[target]).join(' and ');
        throw new Error(`Changes to ${files} are not saved. Read again first.`);
      }
      if (!gd) setVoiceSavedRevision((revision) => revision + 1);
      setSavedAt(Date.now());
      scheduleSavedAtClear();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setPending(false);
    }
  };

  /** Drop every staged change. The next render falls back to disk content. */
  const discardDrafts = (): void => {
    SCOPE_ORDER.forEach(dropChangesTo);
    setError(null);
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

  const updateLogging = (patch: Partial<TerminalLoggingPrefs>): Promise<void> =>
    patchTerminal((p) => {
      const logging = (p.logging ?? {}) as TerminalLoggingPrefs;
      const merged: TerminalLoggingPrefs = { ...logging };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) {
          delete (merged as Record<string, unknown>)[k];
        } else {
          (merged as Record<string, unknown>)[k] = v;
        }
      }
      return { ...p, logging: merged };
    });

  // Per-tab memory caps. Mirrors updateLogging: shallow-merge into
  // `terminal.memory`, pruning undefined keys so the config stays minimal.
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
          {(target) => (
            <Show when={readErrorOf(target)}>
              <div class="modal-error" role="alert">
                Cannot read {SCOPE_FILE[target]} — {readErrorOf(target)}. Its settings show as empty
                here, and changes to them cannot be saved.{' '}
                <Button size="sm" onClick={() => void readAgain(target)}>
                  {hasChangesTo(target) ? 'Drop the changes and read again' : 'Read again'}
                </Button>
              </div>
            </Show>
          )}
        </For>
        <Show when={error()}>
          <div class="modal-error">{error()}</div>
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
            <SearchProvider query={searchQuery}>
              <RecentConceptionsSection onOpen={props.onOpenConception} />

              <AppearanceSection
                bindText={bindGlobalText}
                theme={globalTheme}
                previewTheme={props.onPreviewTheme}
                setTheme={setGlobalTheme}
                uiFont={uiFontOf}
                setUiFonts={setGlobalUiFonts}
                cardMinWidth={cardMinWidthGlobal}
                setCardMinWidth={setGlobalCardMinWidth}
              />

              <TerminalSection
                bindText={bindGlobalText}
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
                updateLogging={updateLogging}
                updateMemory={updateMemory}
                updateAppScopeMemory={updateAppScopeMemory}
                perfRecording={perfRecording}
                setPerfRecording={applyPerfRecording}
                setAutoRefreshOnTabSwitch={setAutoRefreshOnTabSwitch}
                platform={platform}
              />

              <AgentsSection
                parsed={globalParsed}
                bindText={bindGlobalText}
                patch={patchSettings}
              />

              <OpenWithSection
                parsed={globalParsed}
                bindText={bindGlobalText}
                patch={patchSettings}
              />

              <VoiceSection
                bindText={bindGlobalText}
                parsed={globalParsed}
                patch={patchSettings}
                active={section() === 'voice'}
                savedRevision={voiceSavedRevision()}
              />

              <SyncSection bindText={bindGlobalText} parsed={globalParsed} patch={patchSettings} />

              <WorkspaceSection
                bindText={bindConceptionText}
                parsed={parsed}
                patch={patchConfig}
                platform={platform}
              />

              <RepositoriesSection
                parsed={parsed}
                bindText={bindConceptionText}
                patch={patchConfig}
              />
            </SearchProvider>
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
