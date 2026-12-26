import { createSignal, type Setter } from 'solid-js';
import type { RepoEntry, LogsOpenRequest } from '@shared/types';
import type { ModalState } from '../modal-types';
import type { HelpDoc } from '../help-modal';
import type { Section } from '../settings-modal-parts/data';

/**
 * Single "which singleton overlay is open" model. The menu- / keyboard-opened
 * overlays that are mutually exclusive and carry no router state — search,
 * settings, new-project, about, quit-confirm, shortcuts, and the bundled help
 * doc — are one discriminated union behind a single signal, so the
 * "only one of these is open at a time" invariant lives in one place instead
 * of being implicit across a bag of booleans. `null` = none open.
 *
 * The payload-carrying, router-coupled surfaces (the note `modal`, the
 * pdf/html/image file viewers, the prompt, and the init/force-stop confirms)
 * keep their own signals: they hold state and the modal-router's back-stack
 * reads and writes them independently, so collapsing them into this union
 * would entangle the router.
 */
export type ActiveModal =
  | { kind: 'search' }
  | { kind: 'settings' }
  | { kind: 'newProject' }
  | { kind: 'about' }
  | { kind: 'quitConfirm' }
  | { kind: 'shortcuts' }
  | { kind: 'help'; doc: HelpDoc }
  | null;

/** What the open HTML note answers for: the reader's answers that are not in its file. */
export interface HtmlNoteGuard {
  hasUnsavedAnswers: () => boolean;
  /** Take the note away now, or once the reader has saved or discarded the answers. */
  leaveThen: (leave: () => void) => void;
}

export interface UseModals {
  modal: () => ModalState;
  setModal: Setter<ModalState>;
  pdfPath: () => string | null;
  setPdfPath: Setter<string | null>;
  htmlPath: () => string | null;
  setHtmlPath: Setter<string | null>;
  imagePath: () => string | null;
  setImagePath: Setter<string | null>;
  mdxPath: () => string | null;
  setMdxPath: Setter<string | null>;
  htmlNotePath: () => string | null;
  /** The only way to open, replace or close an HTML note: the note on screen
   *  first asks about unsaved answers, so the path may change later or never. */
  setHtmlNotePath: (path: string | null) => void;
  setHtmlNoteGuard: Setter<HtmlNoteGuard | null>;
  hasUnsavedAnswers: () => boolean;
  /** The single active-overlay signal backing the boolean accessors below. */
  activeModal: () => ActiveModal;
  setActiveModal: (next: ActiveModal) => void;
  focusReturnTarget: () => HTMLElement | null;
  /** Settings just closed and still owes its focus return. */
  focusReturnPending: () => boolean;
  requestFocusReturn: () => void;
  clearFocusReturn: () => void;
  /** Register the mounted pane's unsaved-edit guard; null releases ownership. */
  registerLeaveGuard: (guard: (() => Promise<boolean>) | null) => void;
  /** Run a change that unmounts the working pane once its guard allows it. */
  leaveThen: (change: () => void) => void;
  /** Own departure, main IPC and renderer commit as one conception transition. */
  withConceptionChange: (change: () => Promise<void>) => Promise<boolean>;
  transitionPending: () => boolean;
  /** True from the guard's consent until the new conception is committed: main
   *  already serves the next tree while the renderer still names the old one. */
  conceptionChanging: () => boolean;
  /** A working pane reports its own dialogs here (editor, log viewer). */
  setPaneDialogOpen: Setter<boolean>;
  /** True while a modal that should take over the terminal's vertical space is
   *  open — the note/doc viewers (note, pdf, html, image, mdx, HTML note) and the
   *  full-screen singleton overlays (search, settings, new-project, about,
   *  shortcuts, help), or a dialog a working pane opened. A pane or a project
   *  alone never counts. Excludes the transient confirm dialogs: the
   *  quit-confirm here, plus force-stop / init-confirm / prompt, which live in
   *  their own signals and are intentionally not counted. Drives the
   *  terminal-pane auto-collapse (App effect → `setTerminalAutoCollapsed`). */
  heightModalOpen: () => boolean;
  /** The same without the editor a pane shows over the window, which has its own
   *  leave guard. */
  windowModalOpen: () => boolean;
  helpDoc: () => HelpDoc | null;
  setHelpDoc: (doc: HelpDoc | null) => void;
  searchModalOpen: () => boolean;
  setSearchModalOpen: (open: boolean) => void;
  settingsOpen: () => boolean;
  setSettingsOpen: (open: boolean) => void;
  /** One-shot "open Settings at this section" request (e.g. the Code pane's
   *  empty-state CTA). Read as the SettingsModal's initial section at mount,
   *  then cleared — see ModalHost. */
  settingsSection: () => Section | null;
  setSettingsSection: Setter<Section | null>;
  newProjectOpen: () => boolean;
  setNewProjectOpen: (open: boolean) => void;
  aboutOpen: () => boolean;
  setAboutOpen: (open: boolean) => void;
  quitConfirmOpen: () => boolean;
  setQuitConfirmOpen: (open: boolean) => void;
  shortcutsOpen: () => boolean;
  setShortcutsOpen: (next: boolean | ((cur: boolean) => boolean)) => void;
  noteDirty: () => boolean;
  setNoteDirty: Setter<boolean>;
  initConfirmState: () => { path: string; missing: string[] } | null;
  setInitConfirmState: Setter<{ path: string; missing: string[] } | null>;
  forceStopState: () => RepoEntry | null;
  setForceStopState: Setter<RepoEntry | null>;
  /** Logs pane: external "open this session" requests posted by the
   *  global-search modal. Carries a path + nonce so reactivating the
   *  same session twice in a row still triggers the pane's effect. */
  logsOpenRequest: () => LogsOpenRequest | null;
  setLogsOpenRequest: Setter<LogsOpenRequest | null>;
  nextLogsOpenNonce: () => number;
}

/** Modal + transient overlay signal bag. Holds the open-state for every
 *  modal the App component composes; passed around as a unit so callers
 *  don't carry a dozen individual setters. The singleton overlays share one
 *  `activeModal` discriminated union (see ActiveModal); the boolean accessors
 *  are thin derived views over it so existing call sites stay unchanged. */
export function useModals(): UseModals {
  const [modal, setModal] = createSignal<ModalState>(null);
  const [pdfPath, setPdfPath] = createSignal<string | null>(null);
  const [htmlPath, setHtmlPath] = createSignal<string | null>(null);
  const [imagePath, setImagePath] = createSignal<string | null>(null);
  const [mdxPath, setMdxPath] = createSignal<string | null>(null);
  const [htmlNotePath, applyHtmlNotePath] = createSignal<string | null>(null);
  const [htmlNoteGuard, setHtmlNoteGuard] = createSignal<HtmlNoteGuard | null>(null);
  const setHtmlNotePath = (path: string | null): void => {
    if (path === htmlNotePath()) return;
    const change = (): void => {
      applyHtmlNotePath(path);
    };
    const guard = htmlNoteGuard();
    if (guard) guard.leaveThen(change);
    else change();
  };
  const [activeModal, applyActiveModal] = createSignal<ActiveModal>(null);
  const [focusReturnTarget, setFocusReturnTarget] = createSignal<HTMLElement | null>(null);
  const [focusReturnPending, setFocusReturnPending] = createSignal(false);
  const [paneDialogOpen, setPaneDialogOpen] = createSignal(false);
  let leaveGuard: (() => Promise<boolean>) | null = null;
  const [transitionPending, setTransitionPending] = createSignal(false);
  const [conceptionChanging, setConceptionChanging] = createSignal(false);
  const registerLeaveGuard = (guard: (() => Promise<boolean>) | null): void => {
    leaveGuard = guard;
  };
  const withConceptionChange = async (change: () => Promise<void>): Promise<boolean> => {
    if (transitionPending()) return false;
    setTransitionPending(true);
    try {
      if (leaveGuard && !(await leaveGuard())) return false;
      applyActiveModal(null);
      setConceptionChanging(true);
      await change();
      return true;
    } finally {
      setConceptionChanging(false);
      setTransitionPending(false);
    }
  };
  const leaveThen = (change: () => void): void => {
    if (transitionPending()) return;
    if (!leaveGuard) {
      change();
      return;
    }
    setTransitionPending(true);
    void leaveGuard()
      .then((allowed) => {
        if (allowed) change();
      })
      .finally(() => {
        setTransitionPending(false);
      });
  };
  const setActiveModal = (next: ActiveModal): void => {
    if (transitionPending()) return;
    const opener =
      typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
    const apply = (): void => {
      if (next && !activeModal()) setFocusReturnTarget(opener);
      applyActiveModal(next);
    };
    // Every other singleton opens over the working pane and leaves its edits
    // alone; quitting is the one that would lose them.
    if (next?.kind === 'quitConfirm') leaveThen(apply);
    else apply();
  };
  const [noteDirty, setNoteDirty] = createSignal(false);
  const [initConfirmState, setInitConfirmState] = createSignal<{
    path: string;
    missing: string[];
  } | null>(null);
  const [forceStopState, setForceStopState] = createSignal<RepoEntry | null>(null);
  const [settingsSection, setSettingsSection] = createSignal<Section | null>(null);
  const [logsOpenRequest, setLogsOpenRequest] = createSignal<LogsOpenRequest | null>(null);
  let logsOpenNonce = 0;
  const nextLogsOpenNonce = (): number => ++logsOpenNonce;

  // Toggle one singleton overlay on/off. Opening any overlay implicitly
  // closes whichever was open (mutual exclusion); closing only clears the
  // signal when *this* overlay is the active one, so a stale `setX(false)`
  // can't tear down a different overlay that opened in the meantime.
  const isOpen = (kind: NonNullable<ActiveModal>['kind']): boolean => activeModal()?.kind === kind;
  const setOpen = (
    kind: Exclude<NonNullable<ActiveModal>['kind'], 'help'>,
    open: boolean,
  ): void => {
    if (open) setActiveModal({ kind });
    else if (isOpen(kind)) setActiveModal(null);
  };

  // Any content/utility modal that should reclaim the terminal band. The
  // payload-carrying doc viewers plus every singleton overlay except the
  // quit-confirm; the force-stop / init-confirm / prompt dialogs keep their
  // own signals and are deliberately excluded.
  const windowModalOpen = (): boolean => {
    if (
      modal() !== null ||
      pdfPath() !== null ||
      htmlPath() !== null ||
      imagePath() !== null ||
      mdxPath() !== null ||
      htmlNotePath() !== null
    ) {
      return true;
    }
    const active = activeModal();
    return active !== null && active.kind !== 'quitConfirm';
  };
  const heightModalOpen = (): boolean => windowModalOpen() || paneDialogOpen();

  const helpDoc = (): HelpDoc | null => {
    const m = activeModal();
    return m?.kind === 'help' ? m.doc : null;
  };
  const setHelpDoc = (doc: HelpDoc | null): void => {
    if (doc) setActiveModal({ kind: 'help', doc });
    else if (isOpen('help')) setActiveModal(null);
  };

  return {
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
    hasUnsavedAnswers: () => htmlNoteGuard()?.hasUnsavedAnswers() ?? false,
    activeModal,
    setActiveModal,
    focusReturnTarget,
    focusReturnPending,
    requestFocusReturn: () => setFocusReturnPending(true),
    clearFocusReturn: () => setFocusReturnPending(false),
    registerLeaveGuard,
    leaveThen,
    withConceptionChange,
    transitionPending,
    conceptionChanging,
    setPaneDialogOpen,
    heightModalOpen,
    windowModalOpen,
    helpDoc,
    setHelpDoc,
    searchModalOpen: () => isOpen('search'),
    setSearchModalOpen: (open) => setOpen('search', open),
    settingsOpen: () => isOpen('settings'),
    setSettingsOpen: (open) => setOpen('settings', open),
    settingsSection,
    setSettingsSection,
    newProjectOpen: () => isOpen('newProject'),
    setNewProjectOpen: (open) => setOpen('newProject', open),
    aboutOpen: () => isOpen('about'),
    setAboutOpen: (open) => setOpen('about', open),
    quitConfirmOpen: () => isOpen('quitConfirm'),
    setQuitConfirmOpen: (open) => setOpen('quitConfirm', open),
    shortcutsOpen: () => isOpen('shortcuts'),
    setShortcutsOpen: (next) =>
      setOpen('shortcuts', typeof next === 'function' ? next(isOpen('shortcuts')) : next),
    noteDirty,
    setNoteDirty,
    initConfirmState,
    setInitConfirmState,
    forceStopState,
    setForceStopState,
    logsOpenRequest,
    setLogsOpenRequest,
    nextLogsOpenNonce,
  };
}
