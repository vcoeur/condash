import { createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { ActionBar, Button } from '../actions';
import { Modal } from '../modal';
import type { PreparedExport } from './prepare';
import './dialog.css';

/**
 * Exports a project as one HTML file: the reader sees what the file holds, then
 * saves it or not. The file is the project as it was when the dialog opened.
 */
export function ProjectExportDialog(props: {
  readmePath: string;
  onSaved: (path: string) => void;
  onClose: () => void;
  /** The project is gone, and this dialog with it. */
  onLost: () => void;
}) {
  const [prepared, setPrepared] = createSignal<PreparedExport | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [isSaving, setIsSaving] = createSignal(false);
  const work = new AbortController();
  let isDone = false;
  onCleanup(() => {
    work.abort();
    if (!isDone) props.onLost();
  });

  const attempt = async (step: () => Promise<void>): Promise<void> => {
    setProblem(null);
    try {
      await step();
    } catch (error) {
      if (!work.signal.aborted) setProblem((error as Error).message);
    }
  };
  onMount(() =>
    attempt(async () => {
      const { prepareProjectExport } = await import('./prepare');
      const result = await prepareProjectExport(props.readmePath, work.signal);
      if (!work.signal.aborted) setPrepared(result);
    }),
  );
  const save = async (html: string): Promise<void> => {
    setIsSaving(true);
    await attempt(async () => {
      const path = await window.condash.exportProjectHtml(props.readmePath, html);
      if (path === null) return;
      isDone = true;
      props.onSaved(path);
    });
    setIsSaving(false);
  };
  const close = (): void => {
    if (isSaving()) return;
    isDone = true;
    props.onClose();
  };

  return (
    <Portal mount={document.body}>
      <Modal
        class="project-export"
        ariaLabel="Export as HTML"
        title="Export as HTML"
        onClose={close}
        managesFocus
      >
        <div class="project-export-body">
          <Show when={problem()}>
            <p class="project-export-problem" role="alert">
              {problem()}
            </p>
          </Show>
          <Show
            when={prepared()}
            fallback={
              <Show when={!problem()}>
                <p role="status">Preparing the file…</p>
              </Show>
            }
          >
            {(ready) => (
              <>
                <p role="status">
                  Nothing is saved yet. This is what the file holds: check it before you send it to
                  somebody. The list finds the usual paths of a computer, maybe not all of them.
                </p>
                <div class="project-export-list" tabindex={0} role="region" aria-label="The file">
                  <For each={ready().sections}>
                    {({ title, lines }) => (
                      <section>
                        <h3>{title}</h3>
                        <ul>
                          <For each={lines}>{(line) => <li>{line}</li>}</For>
                        </ul>
                      </section>
                    )}
                  </For>
                </div>
              </>
            )}
          </Show>
          <ActionBar>
            <Button variant="default" onClick={close} disabled={isSaving()}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => void save(prepared()!.html)}
              disabled={!prepared() || isSaving()}
            >
              Save
            </Button>
          </ActionBar>
        </div>
      </Modal>
    </Portal>
  );
}
