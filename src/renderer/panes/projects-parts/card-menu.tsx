import { createEffect, For, on, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { ActionTemplate, Project } from '@shared/types';
import { ActionMenuLabel } from '../../action-dropdown-button';
import { createDropdownMenu } from '../../dropdown-menu';
import { activeSession, linkedTabsOf, linkProject, unlinkProjectFromTab } from '../../link-store';
import { PROJECT_SECTION_ORDER } from './data';

export const NO_TAB_TO_LINK = 'Open a terminal tab first, then link this project';

/** Which card asked for the menu, and where. */
export interface CardMenuRequest {
  path: string;
  /** Gets the focus back when the menu closes. */
  card: HTMLElement;
  x: number;
  y: number;
  fromKeyboard: boolean;
}

/** The right-click menu of the cards, one for the whole pane. */
export function CardMenu(props: {
  request: CardMenuRequest | null;
  projectAt: (path: string) => Project | undefined;
  /** False while the pane is hidden. */
  onScreen: boolean;
  projectActions: ActionTemplate[];
  onWorkOn: (project: Project) => void;
  onProjectAction: (project: Project, action: ActionTemplate) => void;
  onChangeStatus: (path: string, status: string) => void;
  flashToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const menu = createDropdownMenu({ align: 'left', onScreen: () => props.onScreen });
  createEffect(
    on(
      () => props.request,
      (request) => {
        if (request) menu.openAt(request.x, request.y, request.card, request.fromKeyboard);
      },
    ),
  );
  const project = (): Project | undefined =>
    props.request ? props.projectAt(props.request.path) : undefined;
  createEffect(() => {
    if (menu.isOpen() && !project()) menu.close();
  });

  const copy = (what: string, text: string): void => {
    navigator.clipboard
      .writeText(text)
      .then(() => props.flashToast(`${what} copied`, 'success'))
      .catch((error: Error) => props.flashToast(`Copy failed: ${error.message}`, 'error'));
  };

  return (
    <Show when={menu.isOpen() && menu.anchor() && project()}>
      {(shown) => {
        /** Closes first: an action may move the focus on, to a terminal for example. */
        const choose = (action: (chosen: Project) => void) => (): void => {
          const chosen = shown();
          menu.close();
          action(chosen);
        };
        const linkedTabs = () => linkedTabsOf(shown().slug);
        const linkable = (): boolean =>
          !linkedTabs().some((tab) => tab.sid === activeSession()?.sid);
        return (
          <Portal>
            <div
              ref={menu.setMenu}
              class="action-dropdown-menu card-menu"
              role="menu"
              aria-label={shown().title}
              style={{ top: `${menu.anchor()?.top}px`, left: `${menu.anchor()?.left}px` }}
            >
              <button
                type="button"
                role="menuitem"
                class="action-dropdown-menu-item"
                title={`Paste 'work on ${shown().slug}' into the terminal — opening a shell if none is live — and link that tab`}
                onClick={choose((chosen) => props.onWorkOn(chosen))}
              >
                Work on
              </button>
              <For each={props.projectActions}>
                {(action) => (
                  <button
                    type="button"
                    role="menuitem"
                    class="action-dropdown-menu-item"
                    onClick={choose((chosen) => props.onProjectAction(chosen, action))}
                  >
                    <ActionMenuLabel item={action} />
                  </button>
                )}
              </For>
              <div class="action-dropdown-menu-divider" role="separator" />
              <div class="card-menu-status" role="group" aria-labelledby="card-menu-status">
                <span id="card-menu-status" class="card-menu-heading">
                  Status
                </span>
                <For each={PROJECT_SECTION_ORDER}>
                  {(status) => (
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={shown().status === status}
                      onClick={choose((chosen) => {
                        if (chosen.status !== status) props.onChangeStatus(chosen.path, status);
                      })}
                    >
                      {status}
                    </button>
                  )}
                </For>
              </div>
              <div class="action-dropdown-menu-divider" role="separator" />
              <Show when={linkable()}>
                <button
                  type="button"
                  role="menuitem"
                  class="action-dropdown-menu-item"
                  disabled={!activeSession()}
                  title={activeSession() ? activeSession()!.label : NO_TAB_TO_LINK}
                  onClick={choose((chosen) => {
                    const active = activeSession();
                    if (active) linkProject(chosen.slug, active.sid, active.label);
                  })}
                >
                  Link to the focused tab
                </button>
              </Show>
              <For each={linkedTabs()}>
                {(tab) => (
                  <button
                    type="button"
                    role="menuitem"
                    class="action-dropdown-menu-item"
                    onClick={choose((chosen) => unlinkProjectFromTab(chosen.slug, tab.sid))}
                  >
                    <span class="action-dropdown-menu-label">Unlink “{tab.label}”</span>
                  </button>
                )}
              </For>
              <div class="action-dropdown-menu-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                class="action-dropdown-menu-item"
                onClick={choose((chosen) => copy('Slug', chosen.slug))}
              >
                Copy slug
              </button>
              <button
                type="button"
                role="menuitem"
                class="action-dropdown-menu-item"
                onClick={choose((chosen) => copy('Path', chosen.path))}
              >
                Copy path
              </button>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}
