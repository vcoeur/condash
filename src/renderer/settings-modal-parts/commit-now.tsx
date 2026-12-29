import { createSignal, type JSX, onCleanup, Show } from 'solid-js';
import type { AutoSyncStatus } from '@shared/types';
import { Button } from '../actions';
import { relativeTime } from '../age';

function phaseLabel(status: AutoSyncStatus): string {
  switch (status.phase) {
    case 'disabled':
      return 'Off';
    case 'syncing':
      return 'Committing…';
    case 'error':
      return 'Last sweep failed';
    case 'integration-needed':
      return 'Integration needed';
    case 'idle':
      return status.lastRunAt ? 'Idle' : 'Waiting for first sweep';
  }
}

/** What the auto-commit did last, and a button that runs it now, even while it is off. */
export function CommitNow(): JSX.Element {
  const [status, setStatus] = createSignal<AutoSyncStatus | null>(null);
  const [busy, setBusy] = createSignal(false);
  void window.condash.autoSyncGetStatus().then(setStatus);
  onCleanup(window.condash.onAutoSyncStatus(setStatus));

  const commitNow = async (): Promise<void> => {
    setBusy(true);
    try {
      setStatus(await window.condash.autoSyncNow());
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="settings-sync-actions">
      <Button type="button" variant="default" disabled={busy()} onClick={() => void commitNow()}>
        {busy() ? 'Committing…' : 'Commit & push now'}
      </Button>
      <Show when={status()} keyed>
        {(current) => (
          <span class="settings-sync-status">
            {phaseLabel(current)}
            <Show when={current.enabled && current.nextRunAt}>
              {' · next '}
              {relativeTime(current.nextRunAt)}
            </Show>
            <Show when={current.lastResult} keyed>
              {(result) => (
                <>
                  {' · last: '}
                  {result.committed} commit{result.committed === 1 ? '' : 's'}
                  {result.pushed ? ', pushed' : ''} {relativeTime(current.lastRunAt)}
                </>
              )}
            </Show>
            <Show when={current.blockedEpisode} keyed>
              {(episode) => (
                <span class="settings-sync-error">
                  {' · Integration needed: '}
                  {episode.waitingCommits ?? 'unknown'} waiting commits
                  {' · first detected '}
                  {new Date(episode.since).toLocaleString()}
                  {
                    ' · settle work, reconcile upstream, then sync again. Preserve index prose/curated rows when regenerating.'
                  }
                </span>
              )}
            </Show>
            <Show when={current.lastResult?.diverged && !current.blockedEpisode}>
              <span class="settings-sync-error">
                {' · Integration needed — settle work, then reconcile upstream and sync again'}
              </span>
            </Show>
            <Show when={current.lastResult?.integrateError} keyed>
              {(error) => <span class="settings-sync-error"> · ✗ {error}</span>}
            </Show>
            <Show when={current.lastError} keyed>
              {(error) => <span class="settings-sync-error"> · ✗ {error}</span>}
            </Show>
          </span>
        )}
      </Show>
    </div>
  );
}
