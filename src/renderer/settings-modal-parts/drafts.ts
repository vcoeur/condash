import { batch, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { CardMinWidthPrefs, Theme, TreeEvent, UiFontPrefs } from '@shared/types';
import { errorMessage } from '../error-message';
import { followPath } from '../path-changes';
import {
  type BindTextFn,
  type FindProblem,
  nameOf,
  type RawConfig,
  SCOPE_FILE,
  SCOPE_ORDER,
  type SettingsScope,
  type TextField,
} from './data';
import { type FileState, type ReadyFile, readyFile } from './file-state';
import { draftAfterWrite, writeTreeDraft } from './save-draft';
import type { SettingsTrees } from './setting-values';
import { findUnsavedChanges, isFieldOf, restoreSaved, type UnsavedChange } from './unsaved-changes';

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

/** The parts of the props of Settings that its drafts need. */
interface SettingsDraftsProps {
  conceptionPath: string;
  /** The latest events of the conception. */
  treeEvents: TreeEvent[];
  theme: Theme;
  onChangeTheme: (theme: Theme) => void;
  /** Commit a partial card-min-width patch. The renderer applies the new
   *  CSS variables and persists. */
  onChangeCardMinWidth: (patch: CardMinWidthPrefs) => void;
  /** Commit a partial per-category UI-font patch. The renderer applies the new
   *  CSS variables and persists. */
  onChangeUiFonts: (patch: UiFontPrefs) => void;
  /** Called once the global file, which is not watched, is written. */
  onGlobalSaved: () => void;
}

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
  /** The field typed in since it got the focus. It has no draft when its text is back at the
   *  saved one, and the next key may still come. */
  const [typedField, setTypedField] = createSignal<string | null>(null);
  const [isDraggingRepo, setDraggingRepo] = createSignal(false);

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

  const savedTrees = (): SettingsTrees => ({
    global: diskGlobal(),
    conception: diskConception(),
  });
  const unsavedChanges = (): UnsavedChange[] =>
    findUnsavedChanges(
      savedTrees(),
      { global: globalParsed(), conception: parsed() },
      textDrafts(),
    );

  /** A text that is no number never was the value of its field, which still shows it. */
  const showPersisted = (typed: [string, TextDraft][]): void =>
    typed.forEach(([id, { field }]) => (field.value = boundFields.get(id)?.persisted() ?? ''));

  /** Put back what is saved for one line, and drop what is typed in it. */
  const undoChange = ({ line, scope }: UnsavedChange): void => {
    const typed = Object.entries(textDrafts()).filter(([id]) => isFieldOf(line, id));
    const isStaged = (scope === 'global' ? globalDraft() : conceptionDraft()) !== null;
    batch(() => {
      typed.forEach(([id]) => dropTextDraft(id));
      if (!isStaged) return;
      void stage(scope, (draft) => restoreSaved(draft, savedTrees()[scope], line));
      // A write under way ends by comparing the draft with what it wrote.
      if (writing || unsavedChanges().some((change) => change.scope === scope)) return;
      if (scope === 'global') setGlobalDraft(null);
      else setConceptionDraft(null);
    });
    showPersisted(typed);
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
    showPersisted(typed);
  };

  return {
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
    unsavedChanges,
    undoChange,
    discardDrafts,
  };
}
