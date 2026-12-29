import { createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { Button } from '../actions';
import { errorMessage } from '../error-message';
import { Marked, useSettings } from './settings-context';

/** The conceptions opened last. What is removed here is removed at once. */
export function RecentConceptions(): JSX.Element {
  const { drafts, openConception } = useSettings();
  const [version, setVersion] = createSignal(0);
  const [recents] = createResource(version, () => window.condash.getRecentConceptionPaths());
  const readAfter = (change: Promise<void>): void =>
    void change.then(
      () => setVersion((current) => current + 1),
      (err) => drafts.setError(errorMessage(err)),
    );
  return (
    <Show
      when={(recents() ?? []).length > 0}
      fallback={
        <p class="settings-empty">
          No recent conceptions yet. Use File → Open conception… to add one.
        </p>
      }
    >
      <ul class="settings-items settings-recents-list">
        <For each={recents()}>
          {(path) => (
            <li class="settings-recents-row">
              <button
                type="button"
                class="settings-recents-open"
                onClick={() => openConception(path)}
                title="Switch to this conception"
              >
                <code class="settings-recents-path">
                  <Marked text={path} />
                </code>
              </button>
              <Button
                type="button"
                size="sm"
                class="settings-recents-remove"
                onClick={() => readAfter(window.condash.removeRecentConceptionPath(path))}
                title="Remove from the menu"
                aria-label={`Remove ${path} from recents`}
              >
                ×
              </Button>
            </li>
          )}
        </For>
      </ul>
      <div class="settings-item-additions">
        <Button
          type="button"
          size="sm"
          onClick={() => readAfter(window.condash.clearRecentConceptionPaths())}
        >
          Clear all
        </Button>
      </div>
    </Show>
  );
}
