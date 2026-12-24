import { createSignal } from 'solid-js';

/** The line of a step in its README, or the step being added. */
export type StepKey = number | 'new';

/** A step text being typed, until it is saved or dropped. */
export interface StepField {
  text: string;
  /** What the README held when the field opened, empty for a new step. Saving
   *  checks it, so that a line that changed meanwhile is not overwritten. */
  original: string;
  saving: boolean;
}

/** The open fields. Each step has its own, so one that failed to save keeps its
 *  text while another is edited. */
export type StepFields = ReadonlyMap<StepKey, StepField>;

export const NO_STEP_FIELDS: StepFields = new Map();

const withField = (fields: StepFields, key: StepKey, field: StepField): StepFields =>
  new Map(fields).set(key, field);

/** Open a field on the text of its step; one already open keeps what was typed. */
export function openField(fields: StepFields, key: StepKey, original: string): StepFields {
  return fields.has(key)
    ? fields
    : withField(fields, key, { text: original, original, saving: false });
}

/** Typing opens the field: the one for a first step shows without being asked for. */
export function typeInField(fields: StepFields, key: StepKey, text: string): StepFields {
  const field = fields.get(key);
  if (field?.saving) return fields;
  return withField(fields, key, { text, original: field?.original ?? '', saving: false });
}

/** Drop a field with its text. */
export function closeField(fields: StepFields, key: StepKey): StepFields {
  if (!fields.has(key)) return fields;
  const left = new Map(fields);
  left.delete(key);
  return left;
}

/**
 * Start saving a field, or close it when there is nothing to save.
 *
 * @returns The fields, and the field to write. None when there is nothing to
 *   write: unchanged, closed meanwhile, or already being saved.
 */
export function startSave(
  fields: StepFields,
  key: StepKey,
): { fields: StepFields; toWrite?: StepField } {
  const field = fields.get(key);
  if (!field || field.saving) return { fields };
  const text = field.text.trim();
  if (!text || text === field.original.trim()) return { fields: closeField(fields, key) };
  return {
    fields: withField(fields, key, { ...field, saving: true }),
    toWrite: { ...field, text },
  };
}

/** Close a saved field; give a failed one back with its text. */
export function endSave(fields: StepFields, key: StepKey, saved: boolean): StepFields {
  const field = fields.get(key);
  if (!field) return fields;
  return saved ? closeField(fields, key) : withField(fields, key, { ...field, saving: false });
}

/**
 * The step fields of one project.
 *
 * @param projectPath README path of the project.
 * @param drafts New steps being typed, by README path. They outlive the view.
 */
export function createStepEditing(projectPath: string, drafts: Map<string, string>) {
  const draft = drafts.get(projectPath);
  const [fields, setFields] = createSignal(
    draft ? typeInField(NO_STEP_FIELDS, 'new', draft) : NO_STEP_FIELDS,
  );

  const update = (next: StepFields): void => {
    const text = next.get('new')?.text;
    // Only on a change: a save may end after the closed tab dropped its draft.
    if (text !== fields().get('new')?.text) {
      if (text) drafts.set(projectPath, text);
      else drafts.delete(projectPath);
    }
    setFields(next);
  };

  return {
    field: (key: StepKey): StepField | undefined => fields().get(key),
    open: (key: StepKey, original: string): void => update(openField(fields(), key, original)),
    type: (key: StepKey, text: string): void => update(typeInField(fields(), key, text)),
    close: (key: StepKey): void => update(closeField(fields(), key)),
    /** Write a field through `write`, which resolves to whether it was saved. */
    save: async (
      key: StepKey,
      write: (text: string, original: string) => Promise<boolean>,
    ): Promise<void> => {
      const { fields: next, toWrite } = startSave(fields(), key);
      update(next);
      if (!toWrite) return;
      const saved = await write(toWrite.text, toWrite.original);
      update(endSave(fields(), key, saved));
    },
  };
}
