import {
  createResource,
  createSignal,
  on,
  createComputed,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { Modal } from './modal';
import { NoteBar } from './note-bar';
import { createDiskState, DiskNotice, isBeingWritten, readDisk } from './disk-state';
import { GuestPage, isTypedIn, noteTyping, reloadGuestPage, reloadStyleSheets } from './guest-page';
import { highlightCode, pathToCondashFileUrl } from './markdown';
import type { TreeEvent } from '@shared/types';
import { RenderedHtml } from './note-modal-parts/rendered-html';
import { createChangedPageFiles } from './page-files';
import { followPath } from './path-changes';
import { createStoppedPreview, StoppedPreview } from './stopped-preview';
import './html-modal.css';

type HtmlMode = 'rendered' | 'source';

/** A site generator writes many files: the page is updated once they have stopped changing. */
const QUIET_MS = 400;
/** Or after this long, if they never stop. */
const MOST_WAIT_MS = 3000;

/**
 * In-app preview for a local HTML file. Two modes via the menu of the bar:
 *   - Rendered — a sandboxed `<webview>` loading the page over the
 *     conception-sandboxed `condash-file://` protocol, so relative references
 *     (`<img src="sibling.jpg">`, relative CSS/JS) resolve against the file's
 *     own directory. The page is untrusted: main answers with a content policy
 *     under which its scripts run without network, and it loads files only from
 *     its own folder and below. Remote assets, files of other folders
 *     (`../shared/logo.png`) and root-absolute (`/assets/…`) paths do not load;
 *     "Open in default app" is the fallback.
 *   - Source — the raw markup, syntax-highlighted (read via `readNote`, which
 *     is conception-bounded like every file the tree surfaces).
 *
 * Both follow the file, and the page also the files that it has loaded. A style sheet is
 * replaced in place. For anything else the page is loaded again at the same place, unless
 * the reader has typed something in it: the bar then offers a Reload.
 */
export function HtmlModal(props: {
  path: string;
  treeEvents?: readonly TreeEvent[];
  onClose: () => void;
  onOpenInOs: (path: string) => void;
  onReveal: (path: string) => void;
}) {
  let page: HTMLElement | undefined;
  const [mode, setMode] = createSignal<HtmlMode>('rendered');
  const preview = createStoppedPreview(() => props.path);
  const showRendered = (): void => {
    preview.restart();
    setMode('rendered');
  };

  const filename = (): string => props.path.split('/').pop() ?? props.path;
  const url = (): string => pathToCondashFileUrl(props.path);

  const [diskState, setDiskState] = createDiskState(() => props.path);
  // Read before the page loads, to tell later whether its file was emptied.
  const [source, { mutate: setSource }] = createResource(
    () => props.path,
    async (path) => {
      const text = await readDisk(path);
      if (path === props.path && text === null) setDiskState('deleted');
      return text;
    },
  );
  /** An update that would lose what the reader typed in the page. */
  const [isHeld, setHeld] = createSignal(false);
  const { changedFiles, isPageOld, startAfresh, forgetFiles } = createChangedPageFiles({
    path: () => props.path,
    events: () => props.treeEvents,
    shows: preview.shows,
    onChange: () => updateSoon(),
  });
  /** Counts the webviews that were asked for in place of the one on show. */
  const [renewals, setRenewals] = createSignal(0);
  /** What the file held when the page on show was loaded, as last read here. */
  let loadedText: string | null | undefined;
  const update = async (isAsked: boolean): Promise<void> => {
    clearTimeout(updateTimer);
    updateTimer = undefined;
    // One that is being replaced or written is not loaded half way.
    if (diskState() !== 'same') return;
    const { path: file } = props;
    const isOld = await isPageOld();
    if (file !== props.path || diskState() !== 'same') return;
    // First: a page that was stopped early is not known to be old.
    if (preview.isStopped()) {
      // It starts in a new webview, which has no page to keep while the file is empty.
      const text = isAsked ? undefined : await readDisk(file);
      const isChanged = isOld || changedFiles.size > 0 || text !== loadedText;
      if ((isAsked || (text && isChanged)) && file === props.path) preview.restart();
      return;
    }
    // The page on show would stay.
    if (isAsked && source() === '') {
      setRenewals((count) => count + 1);
      return;
    }
    if (!isAsked && !isOld && changedFiles.size === 0) {
      setHeld(false);
      return;
    }
    const shown = page;
    if (!shown?.isConnected) return;
    // It may go while it answers: the window closes, or shows the source or another file. The
    // app may also be told that its file was emptied.
    const isReplaced = (): boolean => shown !== page || !shown.isConnected;
    const isGone = (): boolean => isReplaced() || diskState() !== 'same';
    const sheets = [...changedFiles].flatMap(([path, mark]) =>
      mark !== null && /\.css$/i.test(path) ? [pathToCondashFileUrl(path)] : [],
    );
    if (!isAsked && !isOld && sheets.length === changedFiles.size) {
      if ((await reloadStyleSheets(shown, sheets)) || isGone()) return;
    }
    const isTyped = !isAsked && (await isTypedIn(shown));
    if (isGone()) return;
    if (isTyped) {
      setHeld(isOld || changedFiles.size > 0);
      return;
    }
    // Main reads the file as it answers, and has the page stay when that is empty or missing.
    await reloadGuestPage(shown, () => {
      if (isAsked ? isReplaced() : isGone()) return false;
      const text = source();
      shown.addEventListener('did-navigate', () => (loadedText = text), { once: true });
      startAfresh();
      setHeld(false);
      return true;
    });
  };
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  let firstChangeAt = 0;
  const updateSoon = (): void => {
    if (updateTimer === undefined) firstChangeAt = performance.now();
    clearTimeout(updateTimer);
    const wait = Math.min(QUIET_MS, firstChangeAt + MOST_WAIT_MS - performance.now());
    updateTimer = setTimeout(() => void update(false), wait);
  };
  onCleanup(() => clearTimeout(updateTimer));
  createComputed(
    on(
      () => props.path,
      () => {
        setHeld(false);
        forgetFiles();
      },
      { defer: true },
    ),
  );

  let isReloadAsked = false;
  const followDisk = async (): Promise<void> => {
    const { path } = props;
    const isAsked = isReloadAsked;
    isReloadAsked = false;
    const text = await readDisk(path);
    if (path !== props.path) return;
    if (text === null) {
      setDiskState('deleted');
      return;
    }
    if (!isAsked && isBeingWritten(text, source() ?? undefined)) {
      setDiskState('changed');
      return;
    }
    setDiskState('same');
    setSource(text);
    if (isAsked) await update(true);
    else updateSoon();
  };
  const markOutOfDate = followPath({
    events: () => props.treeEvents,
    path: () => props.path,
    mayRead: () => !source.loading,
    read: followDisk,
  });

  const reload = (): void => {
    isReloadAsked = true;
    markOutOfDate();
  };

  // highlight.js is lazy-loaded (out of the boot chunk); resource, not memo.
  const [sourceHtml] = createResource(
    () => (mode() === 'source' && !source.loading ? (source() ?? '') : null),
    (text) => highlightCode(text, props.path),
  );

  return (
    <Modal
      class="html-modal"
      ariaLabel={`HTML: ${filename()}`}
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => page}
      shows={source.loading ? undefined : url()}
      headLeading={
        <NoteBar
          title={filename()}
          path={props.path}
          diskNotice={
            <DiskNotice
              state={diskState() === 'same' && isHeld() ? 'changed' : diskState()}
              onReload={reload}
              reloadTitle={isHeld() ? 'Reload from disk and lose what you typed' : undefined}
            />
          }
          actions={{
            showSource: mode() === 'rendered' && { run: () => setMode('source') },
            hideSource: mode() === 'source' && { run: showRendered },
            openInDefaultApp: { run: () => props.onOpenInOs(props.path) },
            showInFolder: { run: () => props.onReveal(props.path) },
          }}
        />
      }
    >
      <div class="html-body">
        <Show
          when={mode() === 'rendered'}
          fallback={
            <div class="html-source">
              <RenderedHtml class="md-rendered raw-code" html={sourceHtml() ?? ''} />
            </div>
          }
        >
          <Show when={preview.isStopped()}>
            <StoppedPreview>
              “Show source” in the menu still shows its code. “Hide source” then starts the page
              again.
            </StoppedPreview>
          </Show>
          <Show keyed when={!preview.isStopped() && !source.loading && `${renewals()} ${url()}`}>
            {(_renewedAddress) => (
              // Deliberately NO `partition` — same lesson as the PDF viewer
              // (3.19.4): a custom partition runs in a non-default session.
              // Worse here, the `condash-file://` protocol handler is registered
              // on the *default* session, so a partitioned webview can't resolve
              // the document or its relative assets at all (blank). The page is
              // isolated by the content policy of the protocol answer instead,
              // and main asks before a link leaves for the system browser.
              <GuestPage
                ref={(element) => {
                  page = element;
                  loadedText = source();
                  startAfresh(true);
                  setHeld(false);
                  noteTyping(element);
                  onCleanup(() => {
                    // A page that was stopped starts again once one of its files changes.
                    if (!preview.isStopped()) forgetFiles();
                  });
                  preview.setWebview(element);
                }}
                src={untrack(url)}
                class="html-webview"
              />
            )}
          </Show>
        </Show>
      </div>
    </Modal>
  );
}
