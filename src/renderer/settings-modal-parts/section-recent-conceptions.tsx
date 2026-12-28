import { createResource, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { SectionShell } from './section-shell';
import { Button } from '../actions';

/**
 * Per-machine list of recently-opened conception paths (Personal group). Each
 * row shows the path plus an inline "Remove" button; "Clear all" drops the
 * whole list. Re-fetched whenever `version` changes — bumped on every
 * successful mutation so the list refreshes without a full modal reload.
 */
export function RecentConceptionsSection(props: {
  /** Switches the whole app, unsaved text asked about first. */
  onOpen: (path: string) => void;
  onError: (err: unknown) => void;
}): JSX.Element {
  const [version, setVersion] = createSignal(0);
  const [recents] = createResource(version, () => window.condash.getRecentConceptionPaths());

  const readAfter = (change: Promise<void>): void =>
    void change.then(() => setVersion((v) => v + 1), props.onError);

  return (
    <SectionShell
      id="recents"
      title="Recent conceptions"
      scope="global"
      hint={
        <p class="settings-section-hint">
          Newest first. Drives the File → Open Recent submenu. Removing a path here also removes it
          from the menu — your active conception is unaffected.
        </p>
      }
    >
      <Show
        when={(recents() ?? []).length > 0}
        fallback={
          <div class="settings-empty">
            <p>No recent conceptions yet.</p>
            <p class="settings-empty-hint">
              Use <kbd>File → Open conception…</kbd> or drop a folder on the dock icon to add one.
            </p>
          </div>
        }
      >
        <ul class="settings-recents-list">
          <For each={recents()}>
            {(path) => (
              <li class="settings-recents-row">
                <button
                  type="button"
                  class="settings-recents-open"
                  onClick={() => props.onOpen(path)}
                  title="Switch to this conception"
                >
                  <code class="settings-recents-path">{path}</code>
                </button>
                <Button
                  type="button"
                  variant="default"
                  class="settings-recents-remove"
                  onClick={() => readAfter(window.condash.removeRecentConceptionPath(path))}
                  title="Remove from recents"
                  aria-label={`Remove ${path} from recents`}
                >
                  ×
                </Button>
              </li>
            )}
          </For>
        </ul>
        <div class="settings-recents-actions">
          <Button
            type="button"
            variant="default"
            onClick={() => readAfter(window.condash.clearRecentConceptionPaths())}
          >
            Clear all
          </Button>
        </div>
      </Show>
    </SectionShell>
  );
}
