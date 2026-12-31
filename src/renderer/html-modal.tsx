import { createResource, createSignal, on, createComputed, onCleanup, Show } from 'solid-js';
import { Modal } from './modal';
import { Button } from './actions';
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
 * In-app preview for a local HTML file. Two modes via the header toggle:
 *   - Rendered — a sandboxed `<webview>` loading the page over the
 *     conception-sandboxed `condash-file://` protocol, so relative references
 *     (`<img src="sibling.jpg">`, relative CSS/JS) resolve against the file's
 *     own directory. The page is untrusted: main answers with a content policy
 *     under which its scripts run without network, and it loads files only from
 *     its own folder and below. Remote assets, files of other folders
 *     (`../shared/logo.png`) and root-absolute (`/assets/…`) paths do not load;
 *     the open-in-OS button is the fallback.
 *   - Source — the raw markup, syntax-highlighted (read via `readNote`, which
 *     is conception-bounded like every file the tree surfaces).
 *
 * The header also reveals the file in the OS file manager and opens it in the
 * OS default browser.
 *
 * Both follow the file, and the page also the files that it has loaded. A style sheet is
 * replaced in place. For anything else the page is loaded again at the same place, unless
 * the reader has typed something in it: the header then offers a Reload.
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
  /** To ask just before a load: the events tell late that a file was emptied or deleted. */
  const isFileThere = async (): Promise<boolean> => {
    const { path: file } = props;
    const text = await readDisk(file);
    if (file !== props.path || diskState() !== 'same') return false;
    if (text !== null && !isBeingWritten(text, source() ?? undefined)) return true;
    // The header says it, and the next change brings the update back.
    markOutOfDate();
    return false;
  };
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
      if (isAsked || (await isFileThere())) preview.restart();
      return;
    }
    if (!isAsked && !isOld && changedFiles.size === 0) {
      setHeld(false);
      return;
    }
    const shown = page;
    if (!shown?.isConnected) return;
    // It may go while it answers: the window closes, or shows the source or another file. Its
    // file may also be emptied.
    const isGone = (): boolean => shown !== page || !shown.isConnected || diskState() !== 'same';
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
    await reloadGuestPage(shown, async () => {
      if (!isAsked && (!(await isFileThere()) || isGone())) return false;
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
      title={filename()}
      path={props.path}
      onClose={props.onClose}
      firstFocus={() => page}
      shows={source.loading ? undefined : url()}
      headExtra={
        <>
          <DiskNotice
            state={diskState() === 'same' && isHeld() ? 'changed' : diskState()}
            onReload={reload}
            reloadTitle={isHeld() ? 'Reload from disk and lose what you typed' : undefined}
          />
          <div class="modal-seg" role="tablist" aria-label="HTML view mode">
            <Button
              type="button"
              role="tab"
              variant="default"
              classList={{ active: mode() === 'rendered' }}
              aria-selected={mode() === 'rendered'}
              onClick={showRendered}
            >
              Rendered
            </Button>
            <Button
              type="button"
              role="tab"
              variant="default"
              classList={{ active: mode() === 'source' }}
              aria-selected={mode() === 'source'}
              onClick={() => setMode('source')}
            >
              Source
            </Button>
          </div>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onReveal(props.path)}
            title="Reveal in file manager"
          >
            ⤷
          </Button>
          <Button
            variant="default"
            class="btn--modal-head"
            onClick={() => props.onOpenInOs(props.path)}
            title="Open in OS default browser"
          >
            ↗
          </Button>
        </>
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
              Source still shows its code. Rendered starts the page again.
            </StoppedPreview>
          </Show>
          <Show keyed when={!preview.isStopped() && !source.loading && url()}>
            {(src) => (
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
                  startAfresh();
                  setHeld(false);
                  noteTyping(element);
                  onCleanup(() => {
                    // A page that was stopped starts again once one of its files changes.
                    if (!preview.isStopped()) forgetFiles();
                  });
                  preview.setWebview(element);
                }}
                src={src}
                class="html-webview"
              />
            )}
          </Show>
        </Show>
      </div>
    </Modal>
  );
}
