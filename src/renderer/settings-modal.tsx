import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from 'solid-js';
import { SETTINGS_LINES, type SettingsLine } from '@shared/settings-catalog';
import { DEFAULT_THEME } from '@shared/themes';
import type { CardMinWidthPrefs, ResolvedUiFonts, Theme, TreeEvent } from '@shared/types';
import { ActionBar, Button } from './actions';
import type { GuardWindow, ReportFailedSave } from './hooks/window-guards';
import { DialogPanel } from './modal';
import { ownsKey, useModalEscHandler } from './modal-helpers';
import {
  SCOPE_FILE,
  SCOPE_LABEL,
  SCOPE_MARK,
  SCOPE_ORDER,
  type Section,
  SECTIONS,
  type SettingsScope,
} from './settings-modal-parts/data';
import { createSettingsDrafts } from './settings-modal-parts/drafts';
import { countBySection, findLines } from './settings-modal-parts/find-lines';
import { createOpenGroups } from './settings-modal-parts/open-groups';
import { focusControl } from './settings-modal-parts/setting-line';
import {
  type SettingsWindow,
  SettingsWindowContext,
} from './settings-modal-parts/settings-context';
import { PlacePopover, UnsavedPopover } from './settings-modal-parts/settings-popovers';
import { SettingsRail } from './settings-modal-parts/settings-rail';
import { groupIdOf, SettingsSection } from './settings-modal-parts/settings-section';
import { changedItemOf, type UnsavedChange } from './settings-modal-parts/unsaved-changes';
import './settings-modal.css';

/** How far under the top of the page a section counts as the one shown. */
const SECTION_MARK_OFFSET = 90;

/** The small window that is open over the settings. */
type Popover = { kind: 'unsaved' } | { kind: 'place'; line: SettingsLine; anchor: DOMRect };

/**
 * The Settings window, drawn from the catalog (`shared/settings-catalog.ts`): one line per
 * setting, in sections that belong each to one file. Edits are drafts until Save
 * (`settings-modal-parts/drafts.ts`).
 */
export function SettingsModal(props: {
  conceptionPath: string;
  /** The latest events of the conception. */
  treeEvents: TreeEvent[];
  theme: Theme;
  onChangeTheme: (theme: Theme) => void;
  /** Shows a theme that is not saved, until `null`. */
  onPreviewTheme: (theme: Theme | null) => void;
  /** The section to show at open, instead of the first one. */
  initialSection?: Section;
  onChangeCardMinWidth: (widths: Required<CardMinWidthPrefs>) => void;
  onChangeUiFonts: (fonts: ResolvedUiFonts) => void;
  /** Called once the global file, which is not watched, is written. */
  onGlobalSaved: () => void;
  /** The button that opens Settings: takes the focus on close when the opener cannot. */
  settingsButton: () => HTMLElement | undefined;
  onOpenConception: (path: string) => void;
  /** What takes Settings away asks about unsaved edits first. */
  guardWindow: GuardWindow;
  onClose: () => void;
}) {
  const drafts = createSettingsDrafts(props);
  const { hasUnsaved, pending, unsavedChanges } = drafts;
  const hasProblem = (): boolean =>
    unsavedChanges().some(({ values }) => values.some(({ problem }) => problem !== undefined));

  // --- Search and filters ----------------------------------------------

  const [query, setQuery] = createSignal('');
  const [onlyScope, setOnlyScope] = createSignal<SettingsScope>();
  const [isChangedOnly, setChangedOnly] = createSignal(false);
  const isFiltering = (): boolean => query().trim() !== '' || isChangedOnly();
  const hasFilter = (): boolean => isFiltering() || onlyScope() !== undefined;
  const clearFilters = (): void =>
    batch(() => {
      setQuery('');
      setOnlyScope(undefined);
      setChangedOnly(false);
    });

  // Read again when a file is, but not at each edit: the line being edited would go away.
  const foundLines = createMemo(() => {
    SCOPE_ORDER.forEach(drafts.fileOf);
    const filter = { query: query(), scope: onlyScope(), isChangedOnly: isChangedOnly() };
    return untrack(() => {
      const trees = { global: drafts.globalParsed(), conception: drafts.parsed() };
      return findLines(filter, trees, unsavedChanges());
    });
  });
  const foundSet = createMemo(() => new Set(foundLines()));
  const isFound = (line: SettingsLine): boolean => foundSet().has(line);
  const filters: [typeof query, typeof onlyScope, typeof isChangedOnly] = [
    query,
    onlyScope,
    isChangedOnly,
  ];
  /** All of them, those that are not found last: they are hidden, never unmounted. Their
   *  order stays when a file changes: a field that moves in the page loses its focus. */
  const lines = createMemo(
    on(filters, () => [...foundLines(), ...SETTINGS_LINES.filter((line) => !isFound(line))]),
  );
  const sectionIds = createMemo(
    on(filters, (): Section[] => {
      const inWindow = SECTIONS.map(({ id }) => id);
      if (query().trim() === '') return inWindow;
      return [...new Set([...foundLines().map(({ section }) => section), ...inWindow])];
    }),
  );

  // --- Sections --------------------------------------------------------

  // Read now: the parent forgets the request as soon as the window is there.
  const landingSection = props.initialSection;
  const [section, setSection] = createSignal<Section>(landingSection ?? SECTIONS[0].id);
  let scroller!: HTMLDivElement;

  const elementOf = (id: Section): HTMLElement | null =>
    scroller.querySelector(`#settings-section-${id}`);
  const markShownSection = (): void => {
    const limit = scroller.getBoundingClientRect().top + SECTION_MARK_OFFSET;
    const drawn = sectionIds().filter((id) => elementOf(id)?.checkVisibility());
    const above = drawn.filter((id) => elementOf(id)!.getBoundingClientRect().top < limit);
    const shown = above.at(-1) ?? drawn[0];
    if (shown) setSection(shown);
  };
  let isMarking = false;
  const markSoon = (): void => {
    if (isMarking) return;
    isMarking = true;
    requestAnimationFrame(() => {
      isMarking = false;
      markShownSection();
    });
  };
  const showSection = (id: Section, behavior: ScrollBehavior): void => {
    setSection(id);
    elementOf(id)?.scrollIntoView({ behavior, block: 'start' });
  };
  createEffect(
    on(
      filters,
      () => {
        scroller.scrollTop = 0;
        markSoon();
      },
      { defer: true },
    ),
  );

  // The sections grow when their files are read.
  let hasLanded = landingSection === undefined;
  createEffect(() => {
    if (hasLanded || SCOPE_ORDER.some((scope) => drafts.fileOf(scope).status === 'reading')) return;
    hasLanded = true;
    setTimeout(() => showSection(landingSection!, 'auto'));
  });

  const { isGroupOpen, setGroupOpen } = createOpenGroups();
  const goTo = (change: UnsavedChange): void => {
    const { line } = change;
    batch(() => {
      setPopover(null);
      clearFilters();
      if (line.group) setGroupOpen(groupIdOf(line), true);
    });
    // After the small window gave the focus back.
    setTimeout(() => {
      const element = scroller.querySelector(`[data-setting="${line.key}"]`);
      const items = element?.querySelectorAll(
        '.settings-line-control > .settings-items > .settings-item',
      );
      const target = items?.[changedItemOf(change) ?? -1] ?? element;
      target?.scrollIntoView({ block: 'center' });
      markShownSection();
      // The end of the section before it is above the target.
      if (section() !== line.section) showSection(line.section, 'auto');
      focusControl(target);
    });
  };

  // --- Small windows and leaving ---------------------------------------

  const [popover, setPopover] = createSignal<Popover | null>(null);
  const placeShown = () => {
    const shown = popover();
    return shown?.kind === 'place' ? shown : undefined;
  };
  const showPlace = (line: SettingsLine): void => {
    const chip = document.activeElement?.closest('.settings-scope-chip');
    const opener = chip ?? scroller.querySelector(`[data-setting="${line.key}"]`)!;
    setPopover({ kind: 'place', line, anchor: opener.getBoundingClientRect() });
  };

  const pathOf = (scope: SettingsScope): Promise<string> =>
    scope === 'global' ? window.condash.getSettingsPath() : drafts.findConceptionFile();
  const openFile = (scope: SettingsScope): void =>
    void pathOf(scope).then((path) => window.condash.openPath(path));

  /** What closes Settings, held while it asks about unsaved edits. An object of its own
   *  for each request, to tell it from a later one. */
  const [pendingLeave, setPendingLeave] = createSignal<{
    leave: () => void;
    reportFailedSave?: ReportFailedSave;
  } | null>(null);
  const attemptClose = (): void => {
    if (hasUnsaved()) setPendingLeave({ leave: props.onClose });
    else props.onClose();
  };
  const closeQuestionAndLeave = (): void => {
    const request = pendingLeave();
    batch(() => {
      setPendingLeave(null);
      request?.leave();
    });
  };
  const saveAndLeave = async (): Promise<void> => {
    const request = pendingLeave();
    const isSaved = await drafts.flushDrafts();
    // The user may have gone back to editing during the write.
    if (pendingLeave() !== request) return;
    if (!isSaved) {
      setPendingLeave(null);
      request?.reportFailedSave?.('the settings');
      // A change staged during the write is not on disk: the question stays.
    } else if (!hasUnsaved()) closeQuestionAndLeave();
  };

  // --- Keyboard --------------------------------------------------------

  let searchInput!: HTMLInputElement;
  let keepEditingButton: HTMLButtonElement | undefined;
  let popoverLayer!: HTMLDivElement;
  // The question and the small windows are windows of their own.
  const topElement = (): HTMLElement | undefined => {
    if (pendingLeave()) return keepEditingButton;
    return popover() ? (popoverLayer.querySelector('button') ?? undefined) : searchInput;
  };
  const focusSearch = (): void => {
    searchInput.focus();
    searchInput.select();
  };
  useModalEscHandler(() => {
    if (pendingLeave()) setPendingLeave(null);
    else if (popover()) setPopover(null);
    else if (hasFilter()) {
      clearFilters();
      focusSearch();
    } else attemptClose();
  }, topElement);

  const handleKeydown = (event: KeyboardEvent): void => {
    const isFind = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f';
    if (!isFind || event.shiftKey || event.altKey || pendingLeave()) return;
    if (!ownsKey(event, topElement())) return;
    event.preventDefault();
    if (popover()) {
      setPopover(null);
      // After the small window gave the focus back.
      setTimeout(focusSearch);
    } else focusSearch();
  };
  onMount(() => document.addEventListener('keydown', handleKeydown, true));
  onCleanup(() => document.removeEventListener('keydown', handleKeydown, true));

  props.guardWindow({
    place: 'overlay',
    element: () => searchInput,
    hasUnsaved,
    question: {
      ask: (leave, reportFailedSave) => setPendingLeave({ leave, reportFailedSave }),
      isAsking: () => pendingLeave() !== null,
    },
  });

  // --- Render ----------------------------------------------------------

  const settingsWindow: SettingsWindow = {
    drafts,
    query,
    isFiltering,
    isGroupOpen,
    toggleGroup: (id) => {
      setGroupOpen(id, !isGroupOpen(id));
      markSoon();
    },
    showPlace,
    theme: () =>
      drafts.fileOf('global').status === 'ready'
        ? (drafts.globalParsed().theme ?? DEFAULT_THEME)
        : props.theme,
    previewTheme: props.onPreviewTheme,
    openConception: props.onOpenConception,
  };

  const pendingText = (): string => {
    const count = unsavedChanges().length;
    const isInBoth = new Set(unsavedChanges().map(({ scope }) => scope)).size > 1;
    return `${count} unsaved change${count === 1 ? '' : 's'}${isInBoth ? ' in 2 files' : ''}`;
  };
  const emptyText = (): string => {
    const search = query().trim() ? ` “${query().trim()}”` : '';
    const scope = onlyScope();
    return `No setting matches${search}${scope ? ` in ${SCOPE_LABEL[scope].toLowerCase()}` : ''}.`;
  };
  const saveTitle = (): string =>
    hasProblem() ? 'Correct the value in red first' : 'Write the changes to their files';

  return (
    <SettingsWindowContext.Provider value={settingsWindow}>
      <div class="modal-backdrop settings-modal-backdrop" onClick={attemptClose}>
        <DialogPanel
          class="modal settings-modal settings-modal--full"
          ariaLabel="Settings"
          firstFocus={() => searchInput}
          fallback={props.settingsButton}
        >
          <header class="modal-head settings-head">
            <button
              type="button"
              class="settings-back"
              onClick={attemptClose}
              title="Back (Esc)"
              aria-label="Back"
            >
              <span class="settings-back-arrow" aria-hidden="true">
                ←
              </span>
              <span>Back</span>
            </button>
            <span class="modal-title">Settings</span>
            <span role="status">
              <Show when={pending()}>
                <span class="settings-saving">Saving…</span>
              </Show>
              <Show when={drafts.savedAt() !== null && !pending() && !hasUnsaved()}>
                <span class="modal-saved">✓ Saved</span>
              </Show>
            </span>
            <span class="settings-head-spacer" />
            <Show when={unsavedChanges().length > 0}>
              <button
                type="button"
                class="settings-pending"
                aria-haspopup="dialog"
                onClick={() => setPopover({ kind: 'unsaved' })}
              >
                {pendingText()}
              </button>
            </Show>
            <Button
              variant="default"
              onClick={drafts.discardDrafts}
              disabled={!hasUnsaved() || pending()}
              title="Drop every change and show what the files hold"
            >
              Discard
            </Button>
            <Button
              variant={hasUnsaved() && !hasProblem() ? 'primary' : 'default'}
              class="settings-save"
              onClick={() => void drafts.flushDrafts()}
              disabled={!hasUnsaved() || pending()}
              title={saveTitle()}
            >
              Save
            </Button>
          </header>

          <div class="settings-search-bar">
            <div class="settings-search-field">
              <input
                ref={searchInput}
                type="text"
                class="settings-search"
                placeholder="Search name, key or value"
                value={query()}
                onInput={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowDown') return;
                  event.preventDefault();
                  focusControl(
                    [...scroller.querySelectorAll('.settings-line')].find((line) =>
                      line.checkVisibility(),
                    ),
                  );
                }}
                aria-label="Search settings"
                autocomplete="off"
                spellcheck={false}
              />
              <kbd aria-hidden="true">Ctrl F</kbd>
            </div>
            <div class="seg" role="group" aria-label="Which settings">
              <For each={[undefined, ...SCOPE_ORDER]}>
                {(scope) => (
                  <button
                    type="button"
                    class="seg-item"
                    classList={{ 'seg-item--active': onlyScope() === scope }}
                    aria-pressed={onlyScope() === scope}
                    onClick={() => setOnlyScope(scope)}
                  >
                    {scope ? `${SCOPE_MARK[scope]} ${SCOPE_LABEL[scope]}` : 'All'}
                  </button>
                )}
              </For>
            </div>
            <div class="seg">
              <button
                type="button"
                class="seg-item"
                classList={{ 'seg-item--active': isChangedOnly() }}
                aria-pressed={isChangedOnly()}
                onClick={() => setChangedOnly(!isChangedOnly())}
              >
                Changed from default
              </button>
            </div>
          </div>

          <For each={SCOPE_ORDER}>
            {(scope) => (
              <Show when={drafts.readErrorOf(scope)}>
                <div class="modal-error" role="alert">
                  Cannot read {SCOPE_FILE[scope]} — {drafts.readErrorOf(scope)}. Its settings show
                  as empty here, and cannot be changed until it is read.{' '}
                  <Button size="sm" onClick={() => void drafts.readAgain(scope)}>
                    Read again
                  </Button>
                </div>
              </Show>
            )}
          </For>
          <For each={SCOPE_ORDER}>
            {(scope) => (
              <Show when={drafts.refreshErrors()[scope]}>
                <div class="modal-error" role="alert">
                  Cannot read {SCOPE_FILE[scope]} again — {drafts.refreshErrors()[scope]}. Its
                  settings show as they were last read.
                </div>
              </Show>
            )}
          </For>
          <Show when={drafts.error() ?? drafts.heldBackMessage()}>
            <div class="modal-error" role="alert">
              {drafts.error() ?? drafts.heldBackMessage()}
            </div>
          </Show>

          <div class="settings-shell">
            <SettingsRail
              current={section()}
              counts={countBySection(foundLines())}
              onSelect={(id) => showSection(id, 'smooth')}
              openFile={openFile}
            />
            <div
              ref={scroller}
              class="settings-scroll"
              classList={{ 'settings-scroll--filtering': hasFilter() }}
              onScroll={markSoon}
            >
              <div class="settings-count" role="status">
                {isFiltering()
                  ? `${foundLines().length} setting${foundLines().length === 1 ? '' : 's'} found`
                  : ''}
              </div>
              <For each={sectionIds()}>
                {(id) => <SettingsSection id={id} lines={lines} isFound={isFound} />}
              </For>
              <Show when={foundLines().length === 0}>
                <div class="settings-nothing">
                  <p>{emptyText()}</p>
                  <Button
                    onClick={() => {
                      clearFilters();
                      focusSearch();
                    }}
                  >
                    Clear search and filters
                  </Button>
                </div>
              </Show>
            </div>
          </div>

          <div ref={popoverLayer}>
            <Show when={popover()?.kind === 'unsaved'}>
              <UnsavedPopover
                goTo={goTo}
                onClose={() => setPopover(null)}
                fallback={() => searchInput}
              />
            </Show>
            <Show when={placeShown()} keyed>
              {({ line, anchor }) => (
                <PlacePopover
                  line={line}
                  anchor={anchor}
                  pathOf={pathOf}
                  openFile={openFile}
                  onClose={() => setPopover(null)}
                  fallback={() => searchInput}
                />
              )}
            </Show>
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
                  <Button variant="primary" onClick={() => void saveAndLeave()}>
                    Save and close
                  </Button>
                </ActionBar>
              </DialogPanel>
            </div>
          </Show>
        </DialogPanel>
      </div>
    </SettingsWindowContext.Provider>
  );
}
