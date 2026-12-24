import { For, Show } from 'solid-js';
import type { Project, Step, StepMarker } from '@shared/types';
import { StepIcon } from '../panes/projects';
import { Button } from '../actions';
import { createStepEditing } from './step-editing';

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
  const editing = createStepEditing(props.project.path, props.drafts);
  let addField: HTMLInputElement | undefined;
  let addButton: HTMLButtonElement | undefined;

  // When a project has no steps yet, expose the new-step input row directly
  // instead of hiding it behind a "+ Add step" button — the empty section
  // is a strong signal the user wants to add one (#88).
  const showAddForm = () => !!editing.field('new') || props.project.steps.length === 0;
  const addText = () => editing.field('new')?.text ?? '';
  const addSaving = () => editing.field('new')?.saving ?? false;

  // A field that is disabled while it saves, or removed, drops the focus.
  const takeLostFocus = (control: HTMLElement | null | undefined) => {
    if (document.activeElement === document.body) control?.focus();
  };

  const beginEdit = (step: Step, row: HTMLElement) => {
    editing.open(step.lineIndex, step.text);
    row.querySelector<HTMLElement>('.step-edit-input')?.focus();
  };

  const saveEdit = (step: Step): Promise<void> =>
    editing.save(step.lineIndex, (text, original) =>
      props.onEditStepText(props.project, { ...step, text: original }, text),
    );

  /** After a key in the field of a step: to that field while it is there, else to
   *  the marker of the step. */
  const focusStep = (field: HTMLInputElement, marker: HTMLElement | null) =>
    takeLostFocus(field.isConnected ? field : marker);

  const beginAdd = () => {
    editing.open('new', '');
    addField?.focus();
  };

  const focusAdd = () => takeLostFocus(showAddForm() ? addField : addButton);

  const cancelAdd = () => {
    editing.close('new');
    focusAdd();
  };

  const saveAdd = async (): Promise<void> => {
    await editing.save('new', (text) => props.onAddStep(props.project, text));
    focusAdd();
  };

  // The first step of a project removes the field once the list has it, after the
  // save: the button that replaces it takes over its focus.
  const replaceField = (button: HTMLButtonElement) => {
    addButton = button;
    if (addField && document.activeElement === addField) queueMicrotask(() => button.focus());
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
                  when={editing.field(step.lineIndex)}
                  fallback={
                    <span
                      class="step-text step-text-editable"
                      title="Click to edit step text"
                      onClick={(e) => beginEdit(step, e.currentTarget.closest('li')!)}
                    >
                      {step.text}
                    </span>
                  }
                >
                  <input
                    class="step-edit-input"
                    type="text"
                    value={editing.field(step.lineIndex)?.text ?? ''}
                    onInput={(e) => editing.type(step.lineIndex, e.currentTarget.value)}
                    onBlur={() => void saveEdit(step)}
                    onKeyDown={(e) => {
                      const field = e.currentTarget;
                      const marker = field
                        .closest('.step')!
                        .querySelector<HTMLElement>('.step-toggle');
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void saveEdit(step).then(() => focusStep(field, marker));
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        editing.close(step.lineIndex);
                        focusStep(field, marker);
                      }
                    }}
                    disabled={editing.field(step.lineIndex)?.saving}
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
            onInput={(e) => editing.type('new', e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void saveAdd();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelAdd();
              }
            }}
            disabled={addSaving()}
          />
          <Button
            variant="primary"
            size="sm"
            onClick={() => void saveAdd()}
            disabled={addSaving() || addText().trim().length === 0}
          >
            Add
          </Button>
          <Show when={props.project.steps.length > 0}>
            <Button variant="default" size="sm" onClick={cancelAdd} disabled={addSaving()}>
              Cancel
            </Button>
          </Show>
        </div>
      </Show>
    </>
  );
}
