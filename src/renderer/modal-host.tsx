// Modal + overlay host. App() composes the workspace and the always-mounted
// terminal pane, then mounts every modal / overlay / toast through this
// component. Extracting the repetitive `<Show when={…}><XModal …/></Show>`
// tail keeps main.tsx focused on the composition root (stores + hooks wiring)
// while this file owns the modal render tree. Every prop is a stable reference
// (signal accessor, setter, handler, or sub-controller object) passed straight
// through from App, so the modals render exactly when and how they did inline.

import { batch, createEffect, For, on, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { isHtmlNote } from '@shared/file-category';
import type { LeaveAction } from '@shared/api';
import type { Deliverable, TreeEvent } from '@shared/types';
import { NoteModal } from './note-modal';
import { PdfModal } from './pdf-modal';
import { HtmlModal } from './html-modal';
import { HtmlNoteModal } from './html-note-modal';
import { MdxModal } from './mdx-modal';
import { ImageModal } from './image-modal';
import { OutsideDocumentWindow } from './outside-document';
import { HelpModal } from './help-modal';
import { PromptModal } from './prompt-modal';
import { SearchModal } from './search-modal';
import { SettingsModal } from './settings-modal';
import { NewProjectModal } from './new-project-modal';
import { NextModal } from './next-modal';
import { AboutModal } from './about-modal';
import { ConfirmModal, DiscardEditsModal } from './confirm-modal';
import { ShortcutsOverlay } from './shortcuts-overlay';
import { focusTopWindow } from './modal-helpers';
import type { ModalRouter } from './modal-router';
import type { KeptVersion } from './note-modal-parts/kept-versions';
import type { NoteCopy } from './note-saver';
import type { ProjectsStore } from './projects-store';
import type { DocumentKind, UseModals } from './hooks/use-modals';
import type { UseProjectActions } from './hooks/use-project-actions';
import type { NextChange } from './hooks/use-next-change';
import type { UseTreeActions } from './hooks/use-tree-actions';
import type { UseTheme } from './hooks/use-theme';
import type { UseCardMinWidth } from './hooks/use-card-min-width';
import type { UseUiFonts } from './hooks/use-ui-fonts';
import type { UseConception } from './hooks/use-conception';
import type { UseConfigBindings } from './hooks/use-config-bindings';
import type { UseRepoActions } from './hooks/use-repo-actions';
import type { UseToast } from './hooks/use-toast';
import type { UseProjectTabs } from './hooks/use-project-tabs';
import type { WindowPlace } from './hooks/window-guards';
import type { UsePromptModal } from './hooks/use-prompt-modal';

/** Props for {@link ModalHost} — the full set of state accessors, setters, and
 *  handlers the modal tree reads, passed through verbatim from App. Field types
 *  reuse the owning hook / store interfaces so the surface stays exact. */
export interface ModalHostProps {
  liveViewEvents: () => TreeEvent[];
  reloadConfig: UseConfigBindings['reloadConfig'];
  settingsButton: () => HTMLElement | undefined;
  /** Close the window on screen and open a project, by its README path, in a tab
   *  of the right side, which takes the focus. */
  openProject: (path: string) => void;
  /** The same, with one of its notes open over it. */
  openProjectNote: (projectPath: string, notePath: string, projectTitle: string) => void;
  handleWikilink: UseProjectActions['handleWikilink'];
  handleOpenInEditor: UseTreeActions['handleOpenInEditor'];
  handleOpenKnowledgeFile: UseTreeActions['handleOpenKnowledgeFile'];
  openDeliverable: (deliverable: Deliverable) => void;
  router: ModalRouter;
  // --- Note modal ---
  modal: UseModals['modal'];
  setModal: UseModals['setModal'];
  isDark: UseTheme['isDark'];
  // --- Help / about / shortcuts ---
  helpDoc: UseModals['helpDoc'];
  setHelpDoc: UseModals['setHelpDoc'];
  aboutOpen: UseModals['aboutOpen'];
  setAboutOpen: UseModals['setAboutOpen'];
  shortcutsOpen: UseModals['shortcutsOpen'];
  setShortcutsOpen: UseModals['setShortcutsOpen'];
  // --- Prompt modal ---
  promptState: UsePromptModal['promptState'];
  setPromptState: UsePromptModal['setPromptState'];
  // --- File viewers ---
  pdfPath: UseModals['pdfPath'];
  setPdfPath: UseModals['setPdfPath'];
  htmlPath: UseModals['htmlPath'];
  setHtmlPath: UseModals['setHtmlPath'];
  imagePath: UseModals['imagePath'];
  setImagePath: UseModals['setImagePath'];
  mdxPath: UseModals['mdxPath'];
  setMdxPath: UseModals['setMdxPath'];
  htmlNotePath: UseModals['htmlNotePath'];
  setHtmlNotePath: UseModals['setHtmlNotePath'];
  outsideDocument: UseModals['outsideDocument'];
  setOutsideDocument: UseModals['setOutsideDocument'];
  goOnInCopy: UseModals['goOnInCopy'];
  documentOrder: UseModals['documentOrder'];
  guardWindow: UseModals['guardWindow'];
  isAskingForWindow: UseModals['isAskingForWindow'];
  answerForWindow: UseModals['answerForWindow'];
  leavePlacesThen: UseModals['leavePlacesThen'];
  leftStepField: UseProjectTabs['leftStepField'];
  // --- Search modal ---
  searchModalOpen: UseModals['searchModalOpen'];
  setSearchModalOpen: UseModals['setSearchModalOpen'];
  // --- Settings modal ---
  settingsOpen: UseModals['settingsOpen'];
  setSettingsOpen: UseModals['setSettingsOpen'];
  settingsSection: UseModals['settingsSection'];
  setSettingsSection: UseModals['setSettingsSection'];
  conceptionPath: () => string | null;
  openConception: UseConception['openRecent'];
  theme: UseTheme['theme'];
  handleThemeChange: UseTheme['handleThemeChange'];
  previewTheme: UseTheme['previewTheme'];
  handleCardMinWidthChange: UseCardMinWidth['handleCardMinWidthChange'];
  handleUiFontsChange: UseUiFonts['handleUiFontsChange'];
  // --- New project modal ---
  newProjectOpen: UseModals['newProjectOpen'];
  setNewProjectOpen: UseModals['setNewProjectOpen'];
  reloadProjects: ProjectsStore['reload'];
  // --- Who or what moves a project next ---
  nextChange: NextChange;
  projects: ProjectsStore['projects'];
  flashToast: UseToast['flashToast'];
  // --- Quit confirm ---
  quitConfirmOpen: UseModals['quitConfirmOpen'];
  setQuitConfirmOpen: UseModals['setQuitConfirmOpen'];
  handleConfirmQuit: UseConception['handleConfirmQuit'];
  leaveAnyway: UseModals['leaveAnyway'];
  // --- Force-stop confirm ---
  forceStopState: UseModals['forceStopState'];
  setForceStopState: UseModals['setForceStopState'];
  runForceStop: UseRepoActions['runForceStop'];
  // --- Init confirm ---
  initConfirmState: UseModals['initConfirmState'];
  setInitConfirmState: UseModals['setInitConfirmState'];
  runInit: UseConception['runInit'];
  // --- Toast ---
  toast: UseToast['toast'];
  dismissToast: UseToast['dismissToast'];
}

/** Asked before a page is left while something is still being written. */
const LEAVE_ANYWAY: Record<
  LeaveAction,
  { title: string; body: (unfinished: string) => string; confirmLabel: string }
> = {
  close: {
    title: 'Close without waiting?',
    body: (unfinished) =>
      `Not closing yet: ${unfinished}. The window closes by itself once this is done. ` +
      'If you close it now, it may be lost.',
    confirmLabel: 'Close anyway',
  },
  reload: {
    title: 'Reload without waiting?',
    body: (unfinished) =>
      `Not reloading yet: ${unfinished}. The window reloads by itself once this is done. ` +
      'If you reload it now, it may be lost.',
    confirmLabel: 'Reload anyway',
  },
  quit: {
    title: 'Quit without waiting?',
    body: (unfinished) =>
      `Not quitting yet: ${unfinished}. Condash quits by itself once this is done. ` +
      'If you quit now, it may be lost.',
    confirmLabel: 'Quit anyway',
  },
};

/** Render every modal / overlay / toast App composes. Each block is mounted
 *  on its own `Show` (or always-on for the prompt) exactly as it was inline in
 *  App. */
export function ModalHost(props: ModalHostProps) {
  const {
    openProject,
    openProjectNote,
    handleWikilink,
    handleOpenInEditor,
    handleOpenKnowledgeFile,
    openDeliverable,
    router,
    modal,
    setModal,
    isDark,
    helpDoc,
    setHelpDoc,
    aboutOpen,
    setAboutOpen,
    shortcutsOpen,
    setShortcutsOpen,
    promptState,
    setPromptState,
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
    documentOrder,
    leavePlacesThen,
    searchModalOpen,
    setSearchModalOpen,
    settingsOpen,
    setSettingsOpen,
    settingsSection,
    setSettingsSection,
    conceptionPath,
    theme,
    handleThemeChange,
    previewTheme,
    handleCardMinWidthChange,
    handleUiFontsChange,
    newProjectOpen,
    setNewProjectOpen,
    reloadProjects,
    flashToast,
    quitConfirmOpen,
    setQuitConfirmOpen,
    handleConfirmQuit,
    forceStopState,
    setForceStopState,
    runForceStop,
    initConfirmState,
    setInitConfirmState,
    runInit,
    toast,
    dismissToast,
  } = props;

  // Consume the one-shot "open Settings at this section" request as soon as
  // the modal is up — the SettingsModal reads it as its initial section at
  // mount, and leaving it set would re-land there on a later plain open.
  createEffect(() => {
    if (settingsOpen()) setSettingsSection(null);
  });

  /** The place where another file goes when this one opens. */
  const placesTakenBy = (path: string): WindowPlace[] => {
    if (isHtmlNote(path)) return path === htmlNotePath() ? [] : ['htmlNote'];
    return path === modal()?.path ? [] : ['markdown'];
  };
  // Moving a window that is already open to the top opens nothing.
  createEffect(on(documentOrder, focusTopWindow, { defer: true }));

  const tellAboutCopy = ({ path, original }: NoteCopy): void => {
    const event = original === 'deleted' ? 'was deleted' : 'changed';
    const name = path.split('/').pop();
    flashToast(`The note ${event} on disk while you were writing. Your text is in ${name}.`);
  };

  const tellAboutKept = ({ note, file }: KeptVersion): void =>
    flashToast(
      `A program replaced text that you typed in ${note.split('/').pop()}. Your version is in ${file}.`,
    );

  const documentWindows: Record<DocumentKind, () => JSX.Element> = {
    markdown: () => (
      <Show when={modal()}>
        <NoteModal
          guardWindow={props.guardWindow}
          conceptionPath={conceptionPath()}
          treeEvents={props.liveViewEvents()}
          state={modal()}
          onGoOnInCopy={(path) => props.goOnInCopy('markdown', path)}
          onLeaveCopy={tellAboutCopy}
          onLeaveKept={tellAboutKept}
          deliverables={
            modal()?.deliverables &&
            (props.projects().find((project) => project.path === modal()?.path)?.deliverables ??
              modal()?.deliverables)
          }
          onClose={() => router.closeChildModal(() => setModal(null))}
          onOpenInEditor={handleOpenInEditor}
          onReveal={(p) => void window.condash.showInFolder(p)}
          onOpenDeliverable={openDeliverable}
          onWikilink={handleWikilink}
          onOpenMarkdown={(path) => router.navigateInModal({ path })}
          onBack={router.handleModalBack}
          onOpenPdf={(path) => setPdfPath(path)}
          onOpenMdx={setMdxPath}
          onOpenHtmlNote={setHtmlNotePath}
          onOpenHelp={(doc) => setHelpDoc(doc)}
          dark={isDark()}
        />
      </Show>
    ),
    mdx: () => (
      <Show when={mdxPath()}>
        <MdxModal
          guardWindow={props.guardWindow}
          path={mdxPath()!}
          onGoOnInCopy={(path) => props.goOnInCopy('mdx', path)}
          onLeaveCopy={tellAboutCopy}
          treeEvents={props.liveViewEvents()}
          onClose={() => router.closeChildModal(() => setMdxPath(null))}
          onOpenInEditor={handleOpenInEditor}
          onReveal={(p) => void window.condash.showInFolder(p)}
          onWikilink={handleWikilink}
          onOpenMarkdown={(path) => setModal({ path, readOnly: true })}
          onOpenPdf={(path) => setPdfPath(path)}
          onOpenMdx={setMdxPath}
          onOpenHtmlNote={setHtmlNotePath}
        />
      </Show>
    ),
    htmlNote: () => (
      <Show when={htmlNotePath()}>
        <HtmlNoteModal
          guardWindow={props.guardWindow}
          path={htmlNotePath()!}
          onGoOnInCopy={(path) => props.goOnInCopy('htmlNote', path)}
          onLeaveCopy={tellAboutCopy}
          treeEvents={props.liveViewEvents()}
          dark={isDark()}
          onClose={() => router.closeChildModal(() => setHtmlNotePath(null))}
          onOpenInEditor={handleOpenInEditor}
          onReveal={(p) => void window.condash.showInFolder(p)}
          // In one update: the other window must find the focus on the link.
          onOpenMarkdown={(path) =>
            leavePlacesThen(['htmlNote', ...placesTakenBy(path)], () =>
              batch(() => {
                setHtmlNotePath(null);
                router.navigateInModal({ path, readOnly: true });
              }),
            )
          }
          onOpenImage={(path) => setImagePath(path)}
          onOpenHtml={(path) => setHtmlPath(path)}
          onOpenPdf={(path) => setPdfPath(path)}
          onOpenMdx={(path) =>
            leavePlacesThen(path === mdxPath() ? ['htmlNote'] : ['htmlNote', 'mdx'], () =>
              batch(() => {
                setHtmlNotePath(null);
                setMdxPath(path);
              }),
            )
          }
          onOpenHtmlNote={setHtmlNotePath}
        />
      </Show>
    ),
  };

  return (
    <>
      {/* First, so under what opens later: it never opens over another window. */}
      <Show when={outsideDocument()}>
        {(document) => (
          <OutsideDocumentWindow
            document={document()}
            dark={isDark()}
            onClose={() => setOutsideDocument(null)}
            onOpenInEditor={handleOpenInEditor}
            flashToast={flashToast}
          />
        )}
      </Show>

      {/* The backdrops share one z-index, so the last window here is on top: the
          documents in the order they were opened, then what opens over them. */}
      <For each={documentOrder()}>{(kind) => documentWindows[kind]()}</For>

      <Show when={helpDoc()}>
        <HelpModal doc={helpDoc()!} onClose={() => setHelpDoc(null)} />
      </Show>

      <Show when={aboutOpen()}>
        <AboutModal onClose={() => setAboutOpen(false)} />
      </Show>

      <Show when={shortcutsOpen()}>
        <ShortcutsOverlay onClose={() => setShortcutsOpen(false)} />
      </Show>

      <PromptModal
        guardWindow={props.guardWindow}
        state={promptState()}
        onClose={() => setPromptState(null)}
      />

      <Show when={props.nextChange.nextWindow()} keyed>
        {(request) => (
          <NextModal
            guardWindow={props.guardWindow}
            request={request}
            projects={props.projects}
            onSave={props.nextChange.saveNext}
            onClose={props.nextChange.closeNextWindow}
          />
        )}
      </Show>

      <Show when={pdfPath()}>
        <PdfModal
          path={pdfPath()!}
          treeEvents={props.liveViewEvents()}
          onClose={() => router.closeChildModal(() => setPdfPath(null))}
          onOpenInOs={handleOpenInEditor}
          onReveal={(p) => void window.condash.showInFolder(p)}
        />
      </Show>

      <Show when={htmlPath()}>
        <HtmlModal
          path={htmlPath()!}
          treeEvents={props.liveViewEvents()}
          onClose={() => router.closeChildModal(() => setHtmlPath(null))}
          onOpenInOs={handleOpenInEditor}
          onReveal={(p) => void window.condash.showInFolder(p)}
        />
      </Show>

      <Show when={imagePath()}>
        <ImageModal
          path={imagePath()!}
          treeEvents={props.liveViewEvents()}
          onClose={() => router.closeChildModal(() => setImagePath(null))}
          onOpenInOs={handleOpenInEditor}
          onReveal={(p) => void window.condash.showInFolder(p)}
        />
      </Show>

      <Show when={searchModalOpen()}>
        <SearchModal
          conceptionPath={conceptionPath()}
          treeEvents={props.liveViewEvents()}
          onClose={() => setSearchModalOpen(false)}
          // A project is known by its README path; search returns its folder.
          onOpenProject={(projectDir) => openProject(`${projectDir}/README.md`)}
          onOpenFile={(path, projectPath, projectTitle) => {
            if (projectPath && projectTitle) {
              openProjectNote(`${projectPath}/README.md`, path, projectTitle);
              return;
            }
            handleOpenKnowledgeFile(path);
          }}
          leaveForFile={(path, open) => leavePlacesThen(placesTakenBy(path), open)}
        />
      </Show>

      <Show when={settingsOpen() && conceptionPath()}>
        <SettingsModal
          guardWindow={props.guardWindow}
          conceptionPath={conceptionPath()!}
          treeEvents={props.liveViewEvents()}
          initialSection={settingsSection() ?? undefined}
          theme={theme()}
          onChangeTheme={handleThemeChange}
          onPreviewTheme={previewTheme}
          onChangeCardMinWidth={handleCardMinWidthChange}
          onChangeUiFonts={handleUiFontsChange}
          onGlobalSaved={() => void props.reloadConfig()}
          settingsButton={props.settingsButton}
          onOpenConception={props.openConception}
          onClose={() => setSettingsOpen(false)}
        />
      </Show>

      <Show when={newProjectOpen()}>
        <NewProjectModal
          guardWindow={props.guardWindow}
          conceptionPath={conceptionPath()}
          onClose={() => setNewProjectOpen(false)}
          onCreated={(result, isOpen) => {
            // Its tab opens now and fills in once the list has it.
            void reloadProjects();
            if (isOpen) openProject(result.readme);
            flashToast(`Created ${result.relPath}`, 'success');
          }}
        />
      </Show>

      <Show when={forceStopState()}>
        {(repo) => (
          <ConfirmModal
            title={`Force-stop ${repo().name}?`}
            body="The repo's run command will be killed via the configured force_stop. Use only when the dev server is unresponsive."
            confirmLabel="Force-stop"
            destructive
            firstFocus="confirm"
            onCancel={() => setForceStopState(null)}
            onConfirm={() => {
              const r = repo();
              setForceStopState(null);
              void runForceStop(r);
            }}
          />
        )}
      </Show>

      <Show when={initConfirmState()}>
        {(state) => (
          <ConfirmModal
            title="Initialise from template?"
            body={
              `This folder is missing ${state().missing.join(' and ')}.\n\n` +
              'Initialise it from the bundled conception template? ' +
              'Skill files, seed indexes, and example config will be laid down. ' +
              'Existing files are left alone.'
            }
            confirmLabel="Initialise"
            firstFocus="confirm"
            onCancel={() => setInitConfirmState(null)}
            onConfirm={() => {
              const path = state().path;
              setInitConfirmState(null);
              void runInit(path);
            }}
          />
        )}
      </Show>

      <Show when={quitConfirmOpen()}>
        {/* Portalled, to be over the dialogs that are. */}
        <Portal mount={document.body}>
          <ConfirmModal
            title="Quit Condash?"
            body="Any running terminal sessions will be terminated."
            confirmLabel="Quit"
            cancelLabel="Cancel"
            destructive
            firstFocus="confirm"
            onCancel={() => setQuitConfirmOpen(false)}
            onConfirm={() => {
              setQuitConfirmOpen(false);
              handleConfirmQuit();
            }}
          />
        </Portal>
      </Show>

      <Show when={props.leaveAnyway()}>
        {(question) => (
          <Portal mount={document.body}>
            <ConfirmModal
              title={LEAVE_ANYWAY[question().action].title}
              body={LEAVE_ANYWAY[question().action].body(question().unfinished)}
              confirmLabel={LEAVE_ANYWAY[question().action].confirmLabel}
              destructive
              onCancel={() => question().answer(false)}
              onConfirm={() => question().answer(true)}
            />
          </Portal>
        )}
      </Show>

      <Show when={props.isAskingForWindow()}>
        {/* Portalled, to be over the dialogs that are. */}
        <Portal mount={document.body}>
          <DiscardEditsModal
            verb="close"
            backdropClass="unsaved-text-question"
            fallback={props.leftStepField}
            onCancel={() => props.answerForWindow(false)}
            onConfirm={() => props.answerForWindow(true)}
          />
        </Portal>
      </Show>

      <Show when={toast()}>
        {(t) => (
          <div
            class="toast"
            data-kind={t().kind}
            role={t().kind === 'error' ? 'alert' : 'status'}
            aria-live={t().kind === 'error' ? 'assertive' : 'polite'}
            // The press must not take the focus from where the user types.
            onMouseDown={(event) => event.preventDefault()}
            onClick={dismissToast}
          >
            {t().msg}
          </div>
        )}
      </Show>
    </>
  );
}
