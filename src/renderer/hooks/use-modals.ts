import { batch, createComputed, createSignal, on, type Setter } from 'solid-js';
import type { LeaveAction } from '@shared/api';
import type { RepoEntry } from '@shared/types';
import { copyTitle, modalLabel, type ModalState } from '../modal-types';
import type { HelpDoc } from '../help-modal';
import type { OutsideDocument } from '../outside-document';
import type { Section } from '../settings-modal-parts/data';
import { delayFocusRestores } from '../modal-helpers';
import type { UseToast } from './use-toast';
import { createWindowGuards, type WindowGuards, type WindowPlace } from './window-guards';

/**
 * Single "which singleton overlay is open" model. The menu- / keyboard-opened
 * overlays that are mutually exclusive and carry no router state — search,
 * settings, new-project, about, shortcuts, and the bundled help doc — are one
 * discriminated union behind a single signal, so the "only one of these is open
 * at a time" invariant lives in one place instead of being implicit across a bag
 * of booleans. `null` = none open.
 *
 * The payload-carrying, router-coupled surfaces (the note `modal`, the
 * pdf/html/image file viewers, the prompt, and the init/force-stop confirms)
 * keep their own signals: they hold state and the modal-router's back-stack
 * reads and writes them independently, so collapsing them into this union
 * would entangle the router. The quit question has its own too: it opens over the
 * window on screen, which is still there when it is cancelled.
 */
export type ActiveModal =
  | { kind: 'search' }
  | { kind: 'settings' }
  | { kind: 'newProject' }
  | { kind: 'about' }
  | { kind: 'shortcuts' }
  | { kind: 'help'; doc: HelpDoc }
  | null;

/** The windows that show a document, each kind in a place of its own. */
export type DocumentKind = 'markdown' | 'mdx' | 'htmlNote';

/** Asked when the user leaves while something is still being written. */
export interface LeaveAnyway {
  action: LeaveAction;
  /** What is not finished, as a clause: "a note is still being created". */
  unfinished: string;
  answer: (mayLeave: boolean) => void;
}

export interface UseModalsDeps {
  flashToast: UseToast['flashToast'];
}

/**
 * The setters of `modal`, `mdxPath`, `htmlNotePath` and `activeModal` are the only way
 * to open those windows: the one they replace first asks about its unsaved text, so
 * what they set may come later or never. The document already open comes to the top.
 * Null closes at once: the window that closes itself has asked.
 */
export interface UseModals extends Omit<WindowGuards, 'hasUnsavedIn' | 'showOthers'> {
  /** Ask the windows of these places, then run `leave`: for an opener that does more
   *  than set what is open. */
  leavePlacesThen: (places: readonly WindowPlace[], leave: () => void) => void;
  modal: () => ModalState;
  setModal: (next: ModalState) => void;
  pdfPath: () => string | null;
  setPdfPath: Setter<string | null>;
  htmlPath: () => string | null;
  setHtmlPath: Setter<string | null>;
  imagePath: () => string | null;
  setImagePath: Setter<string | null>;
  mdxPath: () => string | null;
  setMdxPath: (path: string | null) => void;
  htmlNotePath: () => string | null;
  setHtmlNotePath: (path: string | null) => void;
  /** A document outside the conception. It opens from a terminal, over no other window. */
  outsideDocument: () => OutsideDocument | null;
  setOutsideDocument: (document: OutsideDocument | null) => void;
  /** The window goes on in a copy of its file with the text on show, so nothing is asked. */
  goOnInCopy: (kind: DocumentKind, path: string) => void;
  /** The documents from bottom to top: the last one opened is over the others. */
  documentOrder: () => readonly DocumentKind[];
  /** The single active-overlay signal backing the boolean accessors below. */
  activeModal: () => ActiveModal;
  setActiveModal: (next: ActiveModal) => void;
  /** Show another pane or project; ignored while the conception changes. */
  changeRightSide: (change: () => void) => void;
  /** Own departure, main IPC and renderer commit as one conception transition. The
   *  windows are hidden and the workspace is inert meanwhile, and they come back as
   *  they were if nothing changes. */
  withConceptionChange: (change: () => Promise<void>) => Promise<boolean>;
  /** True until the new conception is committed: main already serves the next
   *  tree while the renderer still names the old one. */
  conceptionChanging: () => boolean;
  /** Close every window without asking, as the new conception is committed. */
  closeWindows: () => void;
  /** True while a modal that should take over the terminal's vertical space is
   *  open — the note/doc viewers (note, pdf, html, image, mdx, HTML note) and the
   *  full-screen singleton overlays (search, settings, new-project, about,
   *  shortcuts, help). A pane or a project never counts. Excludes the transient confirm dialogs: quit,
   *  force-stop, init-confirm and prompt are intentionally not counted. Drives the
   *  terminal-pane auto-collapse (App effect → `setTerminalAutoCollapsed`). */
  heightModalOpen: () => boolean;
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
  leaveAnyway: () => LeaveAnyway | null;
  /** Ask whether to leave before `writes` ends. Resolves to true as soon as it does. */
  askToLeaveAnyway: (
    action: LeaveAction,
    writes: Promise<void>,
    unfinished: string,
  ) => Promise<boolean>;
  shortcutsOpen: () => boolean;
  setShortcutsOpen: (next: boolean | ((cur: boolean) => boolean)) => void;
  initConfirmState: () => { path: string; missing: string[] } | null;
  setInitConfirmState: Setter<{ path: string; missing: string[] } | null>;
  forceStopState: () => RepoEntry | null;
  setForceStopState: Setter<RepoEntry | null>;
}

/** Modal + transient overlay signal bag. Holds the open-state for every
 *  modal the App component composes; passed around as a unit so callers
 *  don't carry a dozen individual setters. The singleton overlays share one
 *  `activeModal` discriminated union (see ActiveModal); the boolean accessors
 *  are thin derived views over it so existing call sites stay unchanged. */
export function useModals(deps: UseModalsDeps): UseModals {
  const [modal, applyModal] = createSignal<ModalState>(null);
  const [pdfPath, setPdfPath] = createSignal<string | null>(null);
  const [htmlPath, setHtmlPath] = createSignal<string | null>(null);
  const [imagePath, setImagePath] = createSignal<string | null>(null);
  const [mdxPath, applyMdxPath] = createSignal<string | null>(null);
  const [htmlNotePath, applyHtmlNotePath] = createSignal<string | null>(null);
  const [outsideDocument, setOutsideDocument] = createSignal<OutsideDocument | null>(null);
  const [activeModal, applyActiveModal] = createSignal<ActiveModal>(null);
  const [quitConfirmOpen, applyQuitConfirmOpen] = createSignal(false);
  const [leaveAnyway, setLeaveAnyway] = createSignal<LeaveAnyway | null>(null);
  const [documentOrder, setDocumentOrder] = createSignal<readonly DocumentKind[]>([
    'markdown',
    'mdx',
    'htmlNote',
  ]);
  const [conceptionChanging, setConceptionChanging] = createSignal(false);
  const withConceptionChange = async (change: () => Promise<void>): Promise<boolean> => {
    if (conceptionChanging()) return false;
    setConceptionChanging(true);
    let settle!: () => void;
    delayFocusRestores(new Promise((resolve) => (settle = resolve)));
    try {
      await change();
      return true;
    } finally {
      setConceptionChanging(false);
      settle();
    }
  };
  const { hasUnsavedIn, showOthers, ...windowGuards } = createWindowGuards();
  const leaveWindowsThen: WindowGuards['leaveWindowsThen'] = (leave, reportFailedSave) => {
    if (!conceptionChanging()) windowGuards.leaveWindowsThen(leave, reportFailedSave);
  };
  const leavePlacesThen: UseModals['leavePlacesThen'] = (places, leave) => {
    // The windows are hidden, and come back with their text if nothing changes.
    if (conceptionChanging() && places.some(hasUnsavedIn)) return;
    windowGuards.leaveWindowsThen(
      leave,
      (name) => deps.flashToast(`Not closed: could not save ${name}.`, 'error'),
      places,
    );
  };
  /** In one update: a window moved after it is drawn would lose its focus. */
  const showOnTop = (kind: DocumentKind, show: () => void): void =>
    batch(() => {
      setDocumentOrder((order) => [...order.filter((other) => other !== kind), kind]);
      show();
    });
  const setModal = (next: ModalState): void => {
    const current = modal();
    if (!next) applyModal(null);
    else if (current?.path === next.path && current.readWith === next.readWith) {
      showOnTop('markdown', () => {
        // The same file: showing it again would drop what is typed.
        if (!hasUnsavedIn('markdown')) applyModal(next);
      });
    } else leavePlacesThen(['markdown'], () => showOnTop('markdown', () => applyModal(next)));
  };
  const setMdxPath = (path: string | null): void => {
    const show = (): void => showOnTop('mdx', () => applyMdxPath(path));
    if (path === null) applyMdxPath(null);
    else if (path === mdxPath()) show();
    else leavePlacesThen(['mdx'], show);
  };
  const setHtmlNotePath = (path: string | null): void => {
    const show = (): void => showOnTop('htmlNote', () => applyHtmlNotePath(path));
    if (path === null) applyHtmlNotePath(null);
    else if (path === htmlNotePath()) show();
    else leavePlacesThen(['htmlNote'], show);
  };
  const goOnInCopy: UseModals['goOnInCopy'] = (kind, path) => {
    const current = modal();
    if (kind === 'mdx') applyMdxPath(path);
    else if (kind === 'htmlNote') applyHtmlNotePath(path);
    else if (current) applyModal({ ...current, path, title: copyTitle(modalLabel(current)) });
  };
  const closeWindows = (): void =>
    batch(() => {
      applyModal(null);
      setPdfPath(null);
      setHtmlPath(null);
      setImagePath(null);
      applyMdxPath(null);
      applyHtmlNotePath(null);
      setOutsideDocument(null);
      applyActiveModal(null);
      applyQuitConfirmOpen(false);
      setInitConfirmState(null);
      setForceStopState(null);
    });
  const changeRightSide = (change: () => void): void => {
    if (!conceptionChanging()) change();
  };
  const setActiveModal = (next: ActiveModal): void => {
    if (conceptionChanging()) return;
    const change = (): void => {
      batch(() => {
        // The question would cover the window that opens.
        applyQuitConfirmOpen(false);
        applyActiveModal(next);
      });
    };
    if (next === null || next.kind === activeModal()?.kind) change();
    else leavePlacesThen(['overlay'], change);
  };
  const setQuitConfirmOpen = (open: boolean): void => {
    // Its answer would lead back to the question already on screen.
    if (open && leaveAnyway()) return;
    if (!conceptionChanging()) applyQuitConfirmOpen(open);
  };
  const askToLeaveAnyway: UseModals['askToLeaveAnyway'] = async (action, writes, unfinished) => {
    try {
      return await new Promise<boolean>((resolve, reject) => {
        setLeaveAnyway({ action, unfinished, answer: resolve });
        writes.then(() => resolve(true), reject);
      });
    } finally {
      setLeaveAnyway(null);
    }
  };
  const [initConfirmState, setInitConfirmState] = createSignal<{
    path: string;
    missing: string[];
  } | null>(null);
  const [forceStopState, setForceStopState] = createSignal<RepoEntry | null>(null);
  // What the user opens is seen, also while a note under it waits for an answer. Before the
  // window is drawn, or it could not take the focus.
  const shownWindows = (): unknown[] => [
    modal(),
    pdfPath(),
    htmlPath(),
    imagePath(),
    mdxPath(),
    htmlNotePath(),
    outsideDocument(),
    activeModal(),
    quitConfirmOpen(),
    leaveAnyway(),
    initConfirmState(),
    forceStopState(),
  ];
  createComputed(
    on(shownWindows, (now, before) => {
      if (now.some((window, index) => window && window !== before?.[index])) showOthers();
    }),
  );
  const [settingsSection, setSettingsSection] = createSignal<Section | null>(null);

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
  // payload-carrying doc viewers plus every singleton overlay; the quit /
  // force-stop / init-confirm / prompt dialogs keep their own signals and are
  // deliberately excluded.
  const heightModalOpen = (): boolean =>
    modal() !== null ||
    pdfPath() !== null ||
    htmlPath() !== null ||
    imagePath() !== null ||
    mdxPath() !== null ||
    htmlNotePath() !== null ||
    outsideDocument() !== null ||
    activeModal() !== null;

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
    outsideDocument,
    setOutsideDocument,
    goOnInCopy,
    documentOrder,
    activeModal,
    setActiveModal,
    changeRightSide,
    withConceptionChange,
    conceptionChanging,
    ...windowGuards,
    isAsking: () => windowGuards.isAsking() || quitConfirmOpen() || leaveAnyway() !== null,
    leaveWindowsThen,
    leavePlacesThen,
    closeWindows,
    heightModalOpen,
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
    quitConfirmOpen,
    setQuitConfirmOpen,
    leaveAnyway,
    askToLeaveAnyway,
    shortcutsOpen: () => isOpen('shortcuts'),
    setShortcutsOpen: (next) =>
      setOpen('shortcuts', typeof next === 'function' ? next(isOpen('shortcuts')) : next),
    initConfirmState,
    setInitConfirmState,
    forceStopState,
    setForceStopState,
  };
}
