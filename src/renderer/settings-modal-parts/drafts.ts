import { batch, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { pickByDottedPath } from '@shared/dotted-path';
import type { CatalogSetting, SettingsLine } from '@shared/settings-catalog';
import { DEFAULT_THEME } from '@shared/themes';
import {
  type CardMinWidthPrefs,
  DEFAULT_CARD_MIN_WIDTH,
  DEFAULT_UI_FONT_CATEGORY,
  type ResolvedUiFonts,
  type Theme,
  type TreeEvent,
  UI_FONT_CATEGORIES,
} from '@shared/types';
import { errorMessage } from '../error-message';
import { followPath } from '../path-changes';
import {
  type BindTextFn,
  buildSavePayload,
  type FindProblem,
  type RawConfig,
  SCOPE_FILE,
  SCOPE_ORDER,
  type SettingsScope,
  stableEqual,
  type TextField,
} from './data';
import { type FileState, type ReadyFile, readyFile } from './file-state';
import { draftAfterWrite, writeTreeDraft } from './save-draft';
import { ownValue, removeValues, scopeOf, setValue, type SettingsTrees } from './setting-values';
import { findUnsavedChanges, isFieldOf, restoreSaved, type UnsavedChange } from './unsaved-changes';

/** The text typed in a field and not staged yet. */
interface TextDraft {
  text: string;
  field: TextField;
  /** What is wrong with it: it is not staged until it is corrected. */
  problem?: string;
  /** Whether the field holds something that is no number. `text` is then the one before. */
  isUnreadable?: boolean;
}

/** What the text of a field on the page belongs to. */
interface BoundField {
  persisted: () => string | undefined;
  save: (value: string) => Promise<void>;
}

/** The parts of the props of Settings that its drafts need. */
interface SettingsDraftsProps {
  conceptionPath: string;
  /** The latest events of the conception. */
  treeEvents: TreeEvent[];
  theme: Theme;
  onChangeTheme: (theme: Theme) => void;
  /** Show the saved card widths in the app. */
  onChangeCardMinWidth: (widths: Required<CardMinWidthPrefs>) => void;
  /** Show the saved fonts in the app. */
  onChangeUiFonts: (fonts: ResolvedUiFonts) => void;
  /** Called once the global file, which is not watched, is written. */
  onGlobalSaved: () => void;
}

export type SettingsDrafts = ReturnType<typeof createSettingsDrafts>;

/** The two files of Settings, what is edited in them and not saved yet, and the save. */
export function createSettingsDrafts(props: SettingsDraftsProps) {
  // Always written there, wherever the file was read from: an older conception may still
  // have a legacy file.
  const writePath = `${props.conceptionPath}/.condash/settings.json`;
  const findConceptionFile = async (): Promise<string> =>
    (await window.condash.getConceptionConfigPath()) ?? writePath;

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
  /** The field typed in since it got the focus. It has no draft when its text is staged by
   *  Enter or is back at the saved one, and the next key may still come. */
  const [typedField, setTypedField] = createSignal<string | null>(null);
  const [isDraggingRepo, setDraggingRepo] = createSignal(false);

  const isDirty = (): boolean =>
    globalDraft() !== null || conceptionDraft() !== null || Object.keys(textDrafts()).length > 0;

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

  /** The text of a file of the conception, or null when it is not there. */
  const readIfThere = (path: string): Promise<string | null> =>
    window.condash.readNote(path).catch(async (err) => {
      const isMissing = (await window.condash.locateInConception(path)) === 'missing';
      if (!isMissing) throw err;
      return null;
    });

  const read = async (scope: SettingsScope): Promise<FileState> => {
    try {
      if (scope === 'global') return readyFile(await window.condash.getGlobalSettingsRaw());
      const text = await readIfThere(await findConceptionFile());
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
  const setRefreshError = (scope: SettingsScope, error?: string): void =>
    void setRefreshErrors((errors) => ({ ...errors, [scope]: error }));
  /** A file that is not ready holds no edit. */
  const mayReplace = (scope: SettingsScope): boolean =>
    fileOf(scope).status !== 'ready' || (!isDirty() && typedField() === null && !isDraggingRepo());

  /** A file said to be unreadable is read during an edit too, to know when it is back. */
  const mayRead = (scope: SettingsScope): boolean =>
    mayReplace(scope) || refreshErrors()[scope] !== undefined;

  /** The rest of the app takes the theme of the file that Settings shows: it would come back
   *  to the old one when Settings closes and drops its preview. */
  const adoptTheme = ({ config }: ReadyFile): void => {
    const theme = config.theme ?? DEFAULT_THEME;
    if (theme !== props.theme) props.onChangeTheme(theme);
  };
  /** Show the saved look in the app, with the default of what the file does not hold. */
  const adoptLook = (file: ReadyFile): void => {
    const { uiFonts, cardMinWidth } = file.config;
    adoptTheme(file);
    props.onChangeUiFonts(
      Object.fromEntries(
        UI_FONT_CATEGORIES.map((category) => [
          category,
          { ...DEFAULT_UI_FONT_CATEGORY, ...uiFonts?.[category] },
        ]),
      ) as ResolvedUiFonts,
    );
    props.onChangeCardMinWidth({ ...DEFAULT_CARD_MIN_WIDTH, ...cardMinWidth });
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
    if (shown.status === 'ready' && fileOf(scope) === shown) {
      if (shown.text && file.status === 'ready' && !file.text) {
        file = { status: 'unreadable', error: 'the file was deleted' };
      }
      // The last settings stay on screen: a save cannot replace the file, and says so.
      setRefreshError(scope, file.status === 'unreadable' ? file.error : undefined);
      if (file.status !== 'ready' || file.text === shown.text) return;
    }
    if (fileOf(scope) !== shown || !mayReplace(scope)) {
      markOutOfDate[scope]();
      return;
    }
    if (shown.status === 'unreadable' && file.status === 'ready') setError(null);
    showFile(scope, file);
  };
  const markOutOfDate: Record<SettingsScope, () => void> = {
    global: followPath({
      events: () => undefined,
      path: () => null,
      mayRead: () => mayRead('global'),
      read: () => refresh('global'),
    }),
    conception: followPath({
      events: () => props.treeEvents,
      path: () => writePath,
      mayRead: () => mayRead('conception'),
      read: () => refresh('conception'),
    }),
  };
  // While it is missing, one of these older files is shown.
  for (const legacyName of ['condash.json', 'configuration.json']) {
    followPath({
      events: () => props.treeEvents,
      path: () => `${props.conceptionPath}/${legacyName}`,
      mayRead: () => true,
      read: async () => markOutOfDate.conception(),
    });
  }
  SCOPE_ORDER.forEach((scope) => markOutOfDate[scope]());
  // Nothing watches the global file.
  onCleanup(window.condash.onWindowFocus(markOutOfDate.global));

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

  const savedTrees = (): SettingsTrees => ({
    global: diskGlobal(),
    conception: diskConception(),
  });

  // --- Stage (draft-tree mutators) -----------------------------------

  let writing: Promise<boolean> | null = null;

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
      if (!writing) dropSettledDraft(scope);
    }
    return Promise.resolve();
  };

  /** A draft equal to its file is no edit: it would hold back the changes of the file. A
   *  write under way still compares with it. */
  const dropSettledDraft = (scope: SettingsScope): void => {
    const draft = scope === 'global' ? globalDraft() : conceptionDraft();
    if (!draft) return;
    if (!stableEqual(buildSavePayload(draft), buildSavePayload(savedTrees()[scope]))) return;
    if (scope === 'global') setGlobalDraft(null);
    else setConceptionDraft(null);
  };

  /** Stage a mutation to the conception (.condash/settings.json) draft. */
  const patchConfig = (mutator: (config: RawConfig) => void): Promise<void> =>
    stage('conception', mutator);

  /** Stage a mutation to the global (settings.json) draft. */
  const patchSettings = (mutator: (settings: RawConfig) => void): Promise<void> =>
    stage('global', mutator);

  /** Stage the value of a setting. An empty one leaves the file, as the default one does. What
   *  means the same as in the file keeps its form: no list and an empty list are equal. */
  const changeValue = (setting: CatalogSetting, value: unknown): void => {
    const scope = scopeOf(setting);
    void stage(scope, (config) => {
      setValue(config, setting.key, value);
      const next = ownValue(setting, config);
      const saved = savedTrees()[scope];
      if (stableEqual(next, ownValue(setting, saved))) {
        setValue(config, setting.key, structuredClone(pickByDottedPath(saved, setting.key)));
      } else if (next === undefined || stableEqual(next, setting.default)) {
        setValue(config, setting.key, undefined);
      }
    });
  };

  // The theme may also be chosen in the top bar, which writes the file: the last choice is
  // the one shown, over an edit too.
  createEffect(
    on(
      () => props.theme,
      (theme) => {
        const file = globalFile();
        if (file.status !== 'ready' || (file.config.theme ?? DEFAULT_THEME) === theme) return;
        batch(() => {
          setGlobalFile({ ...file, config: { ...file.config, theme } });
          if (globalDraft()) void patchSettings((config) => void (config.theme = theme));
        });
      },
      { defer: true },
    ),
  );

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
        // Now, not once the field is left: the page would move under the click that leaves it.
        setHeldBack(false);
        // A text that is no number reads as empty, and binding that would erase it.
        const isReadable = !field.validity.badInput;
        if (isReadable && field.value === (persisted() ?? '')) {
          dropTextDraft(id);
          return;
        }
        const isPutBack = isReadable && field.value === savedTexts.get(id);
        const problem = isPutBack ? undefined : findProblem?.(field);
        const text = isReadable ? field.value : value();
        const draft = { text, field, problem, isUnreadable: !isReadable };
        setTextDrafts((drafts) => ({ ...drafts, [id]: draft }));
      },
      // Also sent by Enter, which leaves the field focused: the next key may still come.
      onChange: () => stageTextDraft(id),
      // The browser sends no `change` for a text that ends as it began.
      onBlur: endTyping,
    };
  };
  const bindText: BindTextFn = Object.assign(bindField, {
    problemOf: (id: string) => textDrafts()[id]?.problem,
    isTyped: (id: string) => id in textDrafts() || typedField() === id,
  });

  /** Stage what is typed in a field that was not left. First step of any flush. */
  const drainTextDrafts = (): void => {
    batch(() => Object.keys(textDrafts()).forEach(stageTextDraft));
  };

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

  /** Read the file of the conception again, which another program has changed. */
  const rereadConception = async (): Promise<string> => {
    const text = await readIfThere(writePath);
    if (text !== null) return text;
    throw new Error(`${SCOPE_FILE.conception} was deleted. Put it back, then save again`);
  };
  const showWritten = (scope: SettingsScope, written: ReadyFile): void => {
    setFileOf(scope, written);
    setRefreshError(scope);
    savedTexts.clear();
  };

  /** Writes proceed in parallel across the two files but each goes through its own
   *  CAS guard. */
  const writeDrafts = async (): Promise<boolean> => {
    drainTextDrafts();
    setError(null);
    if (wrongValue()) {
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
      // Copies: an edit made during the write is told from what is written.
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
              showWritten('global', written);
              adoptLook(written);
              props.onGlobalSaved();
              setGlobalDraft((draft) => draftAfterWrite(draft, gd, written.config));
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
            rereadConception,
            (text, next) => window.condash.writeNote(writePath, text, next),
            (written) => {
              showWritten('conception', written);
              setConceptionDraft((draft) => draftAfterWrite(draft, cd, written.config));
            },
          ),
        );
      }
      // Until both have ended: an edit made meanwhile is compared with what each one wrote.
      const results = await Promise.allSettled(tasks);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      setSavedAt(Date.now());
      scheduleSavedAtClear();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      batch(() => {
        SCOPE_ORDER.forEach(dropSettledDraft);
        setPending(false);
      });
    }
  };

  const unsavedChanges = createMemo<UnsavedChange[]>(() =>
    findUnsavedChanges(
      savedTrees(),
      { global: globalParsed(), conception: parsed() },
      textDrafts(),
    ),
  );
  const wrongValue = (): UnsavedChange['values'][number] | undefined =>
    unsavedChanges()
      .flatMap(({ values }) => values)
      .find(({ problem }) => problem !== undefined);
  /** Whether a Save was refused because of a wrong value, and nothing was typed since. */
  const [isHeldBack, setHeldBack] = createSignal(false);
  createEffect(() => {
    if (!wrongValue()) setHeldBack(false);
  });
  const heldBackMessage = (): string | null => {
    const wrong = isHeldBack() ? wrongValue() : undefined;
    return wrong ? `Nothing saved yet. ${wrong.setting.name}: ${wrong.problem}` : null;
  };
  /** What closing would lose. An edit undone while it is written is still to be saved. */
  const hasUnsaved = (): boolean => unsavedChanges().length > 0 || (pending() && isDirty());

  /** A text that is no number never was the value of its field, which still shows it. */
  const showPersisted = (typed: [string, TextDraft][]): void =>
    typed.forEach(([id, { field }]) => (field.value = boundFields.get(id)?.persisted() ?? ''));

  /** Change a whole line, and drop what is typed in it. */
  const changeLine = (line: SettingsLine, mutator: (config: RawConfig) => void): void => {
    const typed = Object.entries(textDrafts()).filter(([id]) => isFieldOf(line, id));
    batch(() => {
      typed.forEach(([id]) => dropTextDraft(id));
      void stage(scopeOf(line), mutator);
    });
    showPersisted(typed);
  };
  /** Put back what is saved for one line. */
  const undoChange = ({ line, scope }: UnsavedChange): void =>
    changeLine(line, (draft) => restoreSaved(draft, savedTrees()[scope], line));
  /** Take a line out of its file, so that its default applies. */
  const useDefault = (line: SettingsLine): void =>
    changeLine(line, (draft) => removeValues(draft, line));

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
    showPersisted(typed);
  };

  return {
    findConceptionFile,
    error,
    setError,
    savedAt,
    pending,
    setDraggingRepo,
    hasUnsaved,
    isDirty,
    heldBackMessage,
    fileOf,
    readErrorOf,
    refreshErrors,
    parsed,
    globalParsed,
    patchConfig,
    patchSettings,
    readAgain,
    bindText,
    flushDrafts,
    unsavedChanges,
    changeValue,
    undoChange,
    useDefault,
    discardDrafts,
  };
}
