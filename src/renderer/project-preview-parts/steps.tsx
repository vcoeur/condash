import { createComputed, createMemo, For, Show } from 'solid-js';
import type { Project, Step, StepMarker } from '@shared/types';
import { StepIcon } from '../panes/projects';
import { Button } from '../actions';
import { createStepEditing, type StepEditing } from './step-editing';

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
  /** The step fields of every project, by README path: they outlive this view,
   *  which goes when a fifth project takes its tab. */
  edits: Map<string, StepEditing>;
  onToggleStep: (project: Project, step: Step) => void;
  /** Both resolve to whether the text was saved. */
  onEditStepText: (project: Project, step: Step, newText: string) => Promise<boolean>;
  onAddStep: (project: Project, text: string) => Promise<boolean>;
}) {
  const editing = props.edits.get(props.project.path) ?? createStepEditing();
  props.edits.set(props.project.path, editing);
  // A computed: the rows must know the new steps before any of them renders.
  createComputed(() => editing.follow(props.project.steps));
  const rows = createMemo(editing.rows);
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

  const stepAt = (line: number | null | undefined): Step | undefined =>
    props.project.steps.find((step) => step.lineIndex === line);

  const beginEdit = (id: number, row: HTMLElement) => {
    editing.open(id);
    row.querySelector<HTMLElement>('.step-edit-input')?.focus();
  };

  const saveEdit = (id: number, deliberate = false): Promise<void> =>
    editing.save(
      id,
      ({ line, text, original }) =>
        line === null
          ? props.onAddStep(props.project, text)
          : props.onEditStepText(props.project, { ...stepAt(line)!, text: original }, text),
      deliberate,
    );

  /** After an action in the row of a step: to its field while it is there, else to
   *  its text, else to what adds a step. */
  const focusRow = (row: HTMLElement) => {
    if (!row.isConnected) return focusAdd();
    takeLostFocus(row.querySelector<HTMLElement>('.step-edit-input, .step-text'));
  };

  const beginAdd = () => {
    editing.open('new');
    addField?.focus();
  };

  const focusAdd = () => takeLostFocus(showAddForm() ? addField : addButton);

  const cancelAdd = () => {
    editing.close('new');
    focusAdd();
  };

  const saveAdd = async (): Promise<void> => {
    await editing.save('new', ({ text }) => props.onAddStep(props.project, text));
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
      <Show when={rows().length > 0} fallback={<p class="preview-empty">No steps yet.</p>}>
        <ul class="steps-list preview-steps">
          {/* By id: a field keeps its element, and the focus, when its step moves. */}
          <For each={rows().map((row) => row.id)}>
            {(id) => {
              const row = createMemo(() => rows().find((other) => other.id === id));
              const marker = (): StepMarker => stepAt(row()?.line)?.marker ?? ' ';
              let element!: HTMLLIElement;
              const save = (deliberate = false) =>
                void saveEdit(id, deliberate).then(() => focusRow(element));
              const cancel = () => {
                editing.close(id);
                focusRow(element);
              };
              return (
                <li ref={element} class={`step step-marker-${markerClass(marker())}`}>
                  <Show
                    when={row()?.line !== null}
                    fallback={
                      <span class="step-toggle-placeholder" aria-hidden="true">
                        <StepIcon marker={' '} />
                      </span>
                    }
                  >
                    <button
                      class="step-toggle"
                      onClick={(e) => {
                        e.stopPropagation();
                        const step = stepAt(row()?.line);
                        if (step) props.onToggleStep(props.project, step);
                      }}
                      title={MARKER_LABEL[marker()]}
                      aria-label={`${row()?.text}: ${MARKER_LABEL[marker()]}`}
                    >
                      <StepIcon marker={marker()} />
                    </button>
                  </Show>
                  <Show
                    when={editing.field(id)}
                    fallback={
                      // Not a <button>: a drag selects no text from inside one.
                      <span
                        class="step-text step-text-editable"
                        role="button"
                        tabIndex={0}
                        title="Click to edit step text"
                        onClick={() => beginEdit(id, element)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            beginEdit(id, element);
                          }
                        }}
                      >
                        {row()?.text}
                      </span>
                    }
                  >
                    <input
                      class="step-edit-input"
                      type="text"
                      value={editing.field(id)?.text ?? ''}
                      onInput={(e) => editing.type(id, e.currentTarget.value)}
                      onBlur={() => void saveEdit(id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          save();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancel();
                        }
                      }}
                      disabled={editing.field(id)?.saving}
                    />
                  </Show>
                  <Show when={editing.problem(id)}>
                    {(problem) => (
                      <div class="step-edit-note" role="status">
                        <span>
                          {problem() === 'gone'
                            ? 'This step is no longer in the README, or several have the same text. Your text is not saved.'
                            : `This step now reads “${row()?.text}” in the README. Your text is not saved.`}
                        </span>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={!editing.field(id)?.text.trim()}
                          onClick={() => save(true)}
                        >
                          {problem() === 'gone' ? 'Add as a new step' : 'Replace with mine'}
                        </Button>
                        <Button variant="default" size="sm" onClick={cancel}>
                          Cancel
                        </Button>
                      </div>
                    )}
                  </Show>
                </li>
              );
            }}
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
