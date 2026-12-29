import { createMemo, For, Show } from 'solid-js';
import type { Project } from '@shared/types';
import { KNOWN_STATUSES } from '@shared/types';
import { appColorClass, appHandle } from '@shared/app-color';
import { createTooltipAge } from '../../age';
import { IconExternal } from '../../icons';
import { prsForProject } from '../../pr-index-store';
import { isStarred } from '../../star-store';
import { activeSession, isLinkedToActiveTab, linkProject, linkedTabsOf } from '../../link-store';
import { createCardDrag } from './card-drag';
import { type CardMenuRequest, NO_TAB_TO_LINK } from './card-menu';
import { CardTabs } from './card-tabs';
import { cardTooltip, nextIndicator } from './data';
import { KindGlyph, NextIcon, StarIcon, StepProgress, WarnIcon } from './icons';
import type { FamilyIndex } from './tree';

/** The project of the right side: on screen there, or the last one behind a pane. */
export interface OpenProject {
  path: string;
  onScreen: boolean;
}

/** `reveal` scrolls the list to what has the focus after the change. */
export type ChangeStatus = (path: string, status: string, options: { reveal: boolean }) => void;

/** What keeps its own click: a press there neither opens nor drags the card. */
const CARD_CLICK_EXCLUDE = 'button, .title-actions';

/** Focus the card drawn before or after this one, whatever its section or parent. */
function focusNeighbour(card: HTMLElement, step: 1 | -1): boolean {
  const cards = [...document.querySelectorAll<HTMLElement>('.projects-stack .row')];
  const neighbour = cards[cards.indexOf(card) + step];
  neighbour?.focus();
  return neighbour !== undefined;
}

export function Card(props: {
  item: Project;
  /** Every project, to name those that block this one. */
  bySlug: FamilyIndex['bySlug'];
  openProject: OpenProject | null;
  onOpen: (project: Project) => void;
  onToggleStar: (project: Project) => void;
  /** Bring a linked terminal tab to the front. */
  onFocusTab: (sid: string) => void;
  onChangeStatus: ChangeStatus;
  onMenu: (request: CardMenuRequest) => void;
}) {
  let cardEl!: HTMLElement;
  const isOpenProject = (): boolean => props.openProject?.path === props.item.path;
  const isOnScreen = (): boolean => isOpenProject() && props.openProject!.onScreen;
  const starred = (): boolean => isStarred(props.item.slug);
  const next = createMemo(() => nextIndicator(props.item, props.bySlug));
  const statusUnknown = (): boolean =>
    !(KNOWN_STATUSES as readonly string[]).includes(props.item.status);
  const linkedTabs = (): { sid: string; label: string }[] => linkedTabsOf(props.item.slug);
  const linkedToActive = (): boolean => isLinkedToActiveTab(props.item.slug);
  // The focused tab's recent output names this project. Only the Link button says
  // so: a suggestion is never a link.
  const isSuggested = (): boolean =>
    !linkedToActive() && activeSession()?.suggestedProject === props.item.slug;

  const handleCardClick = (event: MouseEvent) => {
    if ((event.target as HTMLElement).closest(CARD_CLICK_EXCLUDE)) return;
    props.onOpen(props.item);
  };

  const handlePointerDown = createCardDrag({
    card: () => cardEl,
    exclude: CARD_CLICK_EXCLUDE,
    onDrop: (status) => {
      if (status === props.item.status) return;
      // The list stays where the drag left it.
      props.onChangeStatus(props.item.path, status, { reveal: false });
    },
  });

  const openMenuFromKeyboard = (): void => {
    const { left, top } = cardEl.getBoundingClientRect();
    props.onMenu({
      path: props.item.path,
      x: left + 20,
      y: top + 30,
      fromKeyboard: true,
    });
  };

  const handleContextMenu = (event: PointerEvent) => {
    event.preventDefault();
    // The menu key and Shift+F10 come here too, with no mouse button.
    if (event.button === -1) {
      openMenuFromKeyboard();
      return;
    }
    const { clientX: x, clientY: y } = event;
    props.onMenu({ path: props.item.path, x, y, fromKeyboard: false });
  };

  /** Cmd/Ctrl+1..N gives the card the status of that rank. */
  const changeStatusByDigit = (event: KeyboardEvent): void => {
    const status = KNOWN_STATUSES[Number(event.key) - 1];
    if (!status) return;
    event.preventDefault();
    event.stopPropagation();
    // Held down, the key would go on with the card that took the focus.
    if (event.repeat || status === props.item.status) return;
    props.onChangeStatus(props.item.path, status, { reveal: true });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      changeStatusByDigit(event);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      openMenuFromKeyboard();
      return;
    }
    // A button inside the card keeps its own keys.
    if (event.target !== cardEl || event.shiftKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) props.onOpen(props.item);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (focusNeighbour(cardEl, event.key === 'ArrowDown' ? 1 : -1)) event.preventDefault();
    }
  };

  const pullRequestAge = createTooltipAge();

  const linkToFocusedTab = (): void => {
    const active = activeSession();
    if (!active) return;
    linkProject(props.item.slug, active.sid, active.label);
    // The button is gone now: the focus goes to what it added.
    queueMicrotask(() => cardEl.querySelector<HTMLElement>('.card-tab.focused')?.focus());
  };

  return (
    <article
      ref={cardEl}
      class="row"
      classList={{
        'linked-active': linkedToActive(),
        // On screen in the right side, the card joins it; behind a pane, it
        // keeps an outline.
        'on-screen': isOnScreen(),
        'behind-pane': isOpenProject() && !isOnScreen(),
      }}
      title={cardTooltip(props.item)}
      aria-current={isOnScreen() ? 'true' : undefined}
      aria-label={`${props.item.title}, ${props.item.status}`}
      data-path={props.item.path}
      data-status-card={props.item.status}
      tabIndex={0}
      onClick={handleCardClick}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onContextMenu={handleContextMenu}
    >
      <div class="title-line">
        <h3 class="title">
          <span class="title-text">{props.item.title}</span>
        </h3>
        <div class="title-actions">
          {/* A suggested Link and a starred star stay visible at rest. The star is
              last, so that a hidden Link leaves no hole. */}
          <Show when={!linkedToActive()}>
            <button
              type="button"
              class="link-button"
              classList={{ suggested: isSuggested() }}
              // Linking never spawns a tab the user did not ask for.
              disabled={!activeSession()}
              title={
                !activeSession()
                  ? NO_TAB_TO_LINK
                  : isSuggested()
                    ? `The focused tab (${activeSession()!.label}) mentions ${props.item.slug} — link it to ${props.item.title}`
                    : `Link ${props.item.title} to the focused tab (${activeSession()!.label})`
              }
              aria-label={
                isSuggested()
                  ? 'Link this project to the focused terminal tab, which mentions it'
                  : 'Link this project to the focused terminal tab'
              }
              onClick={linkToFocusedTab}
            >
              {isSuggested() ? 'Link (suggested)' : 'Link'}
            </button>
          </Show>
          {/* A done project cannot be starred. */}
          <Show when={props.item.status !== 'done'}>
            <button
              type="button"
              class="star-toggle"
              classList={{ starred: starred() }}
              title={
                starred() ? 'Unstar — stop pinning to the top' : 'Star — pin to top of section'
              }
              aria-label={starred() ? `Unstar ${props.item.title}` : `Star ${props.item.title}`}
              aria-pressed={starred()}
              onClick={() => props.onToggleStar(props.item)}
            >
              <StarIcon filled={starred()} />
            </button>
          </Show>
        </div>
        {/* After the actions, so that they do not push it away from the pointer
            that comes to read its tooltip. */}
        <Show when={next()}>
          {(indicator) => (
            <NextIcon
              state={indicator().state}
              label={indicator().label}
              tooltip={indicator().tooltip}
            />
          )}
        </Show>
      </div>

      <div class="meta">
        <KindGlyph kind={props.item.kind} />
        <Show when={props.item.apps.length > 0}>
          <span class="card-apps">
            <For each={props.item.apps}>
              {(app) => <span class={`card-app ${appColorClass(app)}`}>{appHandle(app)}</span>}
            </For>
          </span>
        </Show>
        <For each={prsForProject(props.item)}>
          {(pr) => (
            <button
              type="button"
              class="meta-icon pr-badge"
              classList={{ draft: pr.isDraft }}
              title={`${pr.isDraft ? 'Draft PR' : 'Open PR'} #${pr.number}: ${pr.title} — ${pullRequestAge.checked(pr.checkedAt)}`}
              {...pullRequestAge.events}
              onClick={() => void window.condash.openExternal(pr.url)}
            >
              <IconExternal />
              <span>PR {pr.number}</span>
            </button>
          )}
        </For>
        <Show when={statusUnknown()}>
          <span class="meta-icon warn" title={`Unknown status: ${props.item.status}`}>
            <WarnIcon />
            {props.item.status}
          </span>
        </Show>
        <span class="meta-spacer" />
        <StepProgress counts={props.item.stepCounts} />
      </div>
      <Show when={linkedTabs().length > 0}>
        <CardTabs tabs={linkedTabs()} onFocusTab={props.onFocusTab} />
      </Show>
    </article>
  );
}
