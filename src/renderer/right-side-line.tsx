import { createEffect, For, on, onCleanup, Show } from 'solid-js';
import type { Project, WorkingSurface } from '@shared/types';
import { paneTitle } from './activity-rail';
import { ChevronIcon, IconClose, TerminalIcon } from './icons';
import { linkedTabsOf } from './link-store';
import { focusRightSide, PANE_TITLE_ID } from './modal-helpers';
import type { UseProjectTabs } from './hooks/use-project-tabs';
import './right-side-line.css';

/** The line at the top of the right side, the same whether it shows a pane or a
 *  project: the pane, or the way back to it, then the open projects. */
export function RightSideLine(props: {
  /** The pane on screen, or the one behind the project. */
  pane: WorkingSurface;
  tabs: Pick<UseProjectTabs, 'open' | 'shown' | 'lastSeen' | 'seen'>;
  projects: () => readonly Project[];
  onBack: () => void;
  onOpen: (path: string) => void;
  onClose: (path: string) => void;
}) {
  let strip: HTMLElement | undefined;

  const slugOf = (path: string): string => path.split('/').at(-2) ?? path;
  // A project just created is not in the list yet: its folder names it until then.
  const titleOf = (path: string): string =>
    props.projects().find((project) => project.path === path)?.title ?? slugOf(path);

  const revealTab = (): void =>
    strip
      ?.querySelector('.project-tab.current')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  createEffect(on([props.tabs.shown, props.tabs.seen], revealTab));

  // Narrowing the right side can push the current tab out of the strip.
  const watchStrip = (element: HTMLElement): void => {
    strip = element;
    const observer = new ResizeObserver(revealTab);
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  };
  const scrollStrip = (event: WheelEvent & { currentTarget: HTMLElement }): void => {
    if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY;
  };

  // Both remove the button that had the focus.
  const goBack = (): void => {
    props.onBack();
    focusRightSide();
  };
  const closeTab = (path: string): void => {
    const index = props.tabs.open().indexOf(path);
    props.onClose(path);
    const left = props.tabs.open();
    if (props.tabs.shown() || left.length === 0) focusRightSide();
    else
      strip
        ?.querySelectorAll<HTMLElement>('.project-tab-open')
        [Math.min(index, left.length - 1)].focus();
  };

  return (
    <div class="right-side-line">
      <Show
        when={props.tabs.shown()}
        fallback={
          <span id={PANE_TITLE_ID} class="right-side-home">
            <ChevronIcon />
            {paneTitle(props.pane)}
          </span>
        }
      >
        <button
          type="button"
          id={PANE_TITLE_ID}
          class="right-side-home"
          title={`Back to ${paneTitle(props.pane)}`}
          aria-label={`Back to ${paneTitle(props.pane)}`}
          onClick={goBack}
        >
          <ChevronIcon />
          {paneTitle(props.pane)}
        </button>
      </Show>
      <Show when={props.tabs.open().length > 0}>
        <nav class="project-tabs" aria-label="Open projects" ref={watchStrip} onWheel={scrollStrip}>
          <For each={props.tabs.open()}>
            {(path) => (
              <div
                class="project-tab"
                classList={{
                  current: props.tabs.shown() === path,
                  last: props.tabs.lastSeen() === path,
                }}
              >
                <button
                  type="button"
                  class="project-tab-open"
                  title={titleOf(path)}
                  aria-current={props.tabs.shown() === path ? 'page' : undefined}
                  onClick={() => props.onOpen(path)}
                >
                  <Show when={linkedTabsOf(slugOf(path)).length > 0}>
                    <span class="project-tab-terminal" role="img" aria-label="In the terminal:">
                      <TerminalIcon />
                    </span>
                  </Show>
                  {titleOf(path)}
                </button>
                <button
                  type="button"
                  class="project-tab-close"
                  title="Close"
                  aria-label={`Close ${titleOf(path)}`}
                  onClick={() => closeTab(path)}
                >
                  <IconClose />
                </button>
              </div>
            )}
          </For>
        </nav>
      </Show>
    </div>
  );
}
