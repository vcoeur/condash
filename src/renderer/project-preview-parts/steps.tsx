import { createSignal, For, Show } from 'solid-js';
import type { Project, Step, StepMarker } from '@shared/types';
import { StepIcon } from '../panes/projects';
import { Button } from '../actions';

const MARKER_LABEL: Record<StepMarker, string> = {
  ' ': 'todo',
  '~': 'doing',
  x: 'done',
  '!': 'blocked',
  '-': 'dropped',
};

function markerClass(m: StepMarker): string {
  if (m === ' ') return 'todo';
  if (m === '~') return 'doing';
  if (m === 'x') return 'done';
  if (m === '!') return 'blocked';
  return 'dropped';
}

/** The step list: click a marker to advance it, a text to edit it. */
export function ProjectSteps(props: {
  project: Project;
  /** New steps being typed, by README path: they outlive this view, which goes
   *  when a fifth project takes its tab. */
  drafts: Map<string, string>;
  onToggleStep: (project: Project, step: Step) => void;
  /** Both resolve to whether the text was saved. */
  onEditStepText: (project: Project, step: Step, newText: string) => Promise<boolean>;
  onAddStep: (project: Project, text: string) => Promise<boolean>;
}) {
  const [editingLineIndex, setEditingLineIndex] = createSignal<number | null>(null);
  const [editingText, setEditingText] = createSignal('');
  const draft = props.drafts.get(props.project.path);
  const [adding, setAdding] = createSignal(draft !== undefined);
  const [addText, setAddText] = createSignal(draft ?? '');
  let addField: HTMLInputElement | undefined;
  let addButton: HTMLButtonElement | undefined;
  const [busy, setBusy] = createSignal(false);

  // When a project has no steps yet, expose the new-step input row directly
  // instead of hiding it behind a "+ Add step" button — the empty section
  // is a strong signal the user wants to add one (#88).
  const showAddForm = () => adding() || props.project.steps.length === 0;

  // A field that is disabled while it saves, or removed, drops the focus.
  const takeLostFocus = (control: HTMLElement | null | undefined) => {
    if (document.activeElement === document.body) control?.focus();
  };

  const beginEdit = (step: Step) => {
    setEditingLineIndex(step.lineIndex);
    setEditingText(step.text);
  };

  const cancelEdit = () => {
    // Emptied first: removing the field blurs it, and a blur saves its text.
    setEditingText('');
    setEditingLineIndex(null);
  };

  const commitEdit = async (project: Project, step: Step) => {
    const next = editingText().trim();
    if (!next || next === step.text.trim()) {
      cancelEdit();
      return;
    }
    setBusy(true);
    const saved = await props.onEditStepText(project, step, next);
    setBusy(false);
    if (saved) cancelEdit();
  };

  /** After a key in the field of a step: to that field while it is there, else to
   *  the marker of the step. */
  const focusStep = (field: HTMLInputElement, marker: HTMLElement | null) =>
    takeLostFocus(field.isConnected ? field : marker);

  const typeStep = (text: string) => {
    setAddText(text);
    if (text) props.drafts.set(props.project.path, text);
    else props.drafts.delete(props.project.path);
  };

  const beginAdd = () => {
    setAdding(true);
    addField?.focus();
  };

  const endAdd = () => {
    setAdding(false);
    typeStep('');
    takeLostFocus(showAddForm() ? addField : addButton);
  };

  // The first step of a project removes the field once the list has it, after the
  // save: the button that replaces it takes over its focus.
  const replaceField = (button: HTMLButtonElement) => {
    addButton = button;
    if (addField && document.activeElement === addField) queueMicrotask(() => button.focus());
  };

  const commitAdd = async (project: Project) => {
    const text = addText().trim();
    if (!text) {
      endAdd();
      return;
    }
    setBusy(true);
    const saved = await props.onAddStep(project, text);
    setBusy(false);
    if (saved) endAdd();
    else takeLostFocus(addField);
  };

  return (
    <>
      <Show
        when={props.project.steps.length > 0}
        fallback={<p class="preview-empty">No steps yet.</p>}
      >
        <ul class="steps-list preview-steps">
          <For each={props.project.steps}>
            {(step) => (
              <li class={`step step-marker-${markerClass(step.marker)}`}>
                <button
                  class="step-toggle"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onToggleStep(props.project, step);
                  }}
                  title={MARKER_LABEL[step.marker]}
                >
                  <StepIcon marker={step.marker} />
                </button>
                <Show
                  when={editingLineIndex() === step.lineIndex}
                  fallback={
                    <span
                      class="step-text step-text-editable"
                      title="Click to edit step text"
                      onClick={() => beginEdit(step)}
                    >
                      {step.text}
                    </span>
                  }
                >
                  <input
                    class="step-edit-input"
                    type="text"
                    value={editingText()}
                    ref={(el) => queueMicrotask(() => el?.focus())}
                    onInput={(e) => setEditingText(e.currentTarget.value)}
                    onBlur={() => void commitEdit(props.project, step)}
                    onKeyDown={(e) => {
                      const field = e.currentTarget;
                      const marker = field
                        .closest('.step')!
                        .querySelector<HTMLElement>('.step-toggle');
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void commitEdit(props.project, step).then(() => focusStep(field, marker));
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                        focusStep(field, marker);
                      }
                    }}
                    disabled={busy()}
                  />
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show
        when={showAddForm()}
        fallback={
          <Button
            ref={replaceField}
            variant="ghost"
            size="sm"
            tone="add"
            class="add-step-button"
            onClick={beginAdd}
            disabled={busy()}
            title="Append a new step to ## Steps"
          >
            + Add step
          </Button>
        }
      >
        <div class="add-step-form">
          <span class="step-toggle-placeholder" aria-hidden="true">
            <StepIcon marker={' '} />
          </span>
          <input
            class="step-edit-input"
            type="text"
            placeholder="New step…"
            value={addText()}
            ref={addField}
            onInput={(e) => typeStep(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void commitAdd(props.project);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                endAdd();
              }
            }}
            disabled={busy()}
          />
          <Button
            variant="primary"
            size="sm"
            onClick={() => void commitAdd(props.project)}
            disabled={busy() || addText().trim().length === 0}
          >
            Add
          </Button>
          <Show when={props.project.steps.length > 0}>
            <Button variant="default" size="sm" onClick={endAdd} disabled={busy()}>
              Cancel
            </Button>
          </Show>
        </div>
      </Show>
    </>
  );
}
