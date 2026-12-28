import { createSignal } from 'solid-js';

/** The id of a step row, or the step being added. */
export type StepKey = number | 'new';

/** A step as the README lists it. */
export interface ListedStep {
  lineIndex: number;
  text: string;
}

/** A step on screen. Its id follows it when its line or its text changes. */
export interface StepRow {
  id: number;
  /** Null once the step left the README: only its open field keeps the row. */
  line: number | null;
  /** The text in the README as last known, saves made here included. */
  text: string;
}

/** A step text being typed, until it is saved or dropped. */
export interface StepField {
  text: string;
  /** What the README held when the typing started, empty for a new step. */
  original: string;
  saving: boolean;
}

/** Why a field cannot be saved without asking. */
export type StepProblem = 'gone' | 'changed';

/** The steps of one project and their open fields. Each step has its own field,
 *  so one that failed to save keeps its text while another is edited. */
export interface StepsState {
  rows: readonly StepRow[];
  /** The README's list as last seen: it learns of a save made here later. */
  steps: readonly ListedStep[];
  fields: ReadonlyMap<StepKey, StepField>;
  nextId: number;
}

/** What to write. Without a line the text becomes a new step. */
export interface StepWrite {
  line: number | null;
  text: string;
  original: string;
}

export const NO_STEPS: StepsState = { rows: [], steps: [], fields: new Map(), nextId: 1 };

const rowOf = (state: StepsState, key: StepKey): StepRow | undefined =>
  state.rows.find((row) => row.id === key);

const withField = (state: StepsState, key: StepKey, field: StepField): StepsState => ({
  ...state,
  fields: new Map(state.fields).set(key, field),
});

/** Where a text occurs in a list. */
const placesOf = (texts: readonly string[], text: string): number[] =>
  texts.flatMap((other, place) => (other === text ? [place] : []));

/** `[i][j]`: the most texts that the first `i` and the first `j` share, in order. */
function sharedCounts(left: readonly string[], right: readonly string[]): number[][] {
  const counts = [new Array<number>(right.length + 1).fill(0)];
  left.forEach((text, i) => {
    const row = [0];
    right.forEach((other, j) => {
      row.push(text === other ? counts[i][j] + 1 : Math.max(counts[i][j + 1], row[j]));
    });
    counts.push(row);
  });
  return counts;
}

/**
 * Find each step again after the list changed.
 *
 * @returns For each old step its place in the new list, or null when it is gone
 *   or cannot be told from another step with the same text.
 */
export function matchSteps(before: readonly string[], after: readonly string[]): (number | null)[] {
  const heads = sharedCounts(before, after);
  const reversed = sharedCounts([...before].reverse(), [...after].reverse());
  const tails = (i: number, j: number): number => reversed[before.length - i][after.length - j];
  const most = tails(0, 0);

  const same = before.map((text, index) => {
    const places = placesOf(after, text);
    if (places.length === 1 && placesOf(before, text).length === 1) return places[0];
    // Several steps have this text: only a place that every best alignment of
    // the two lists agrees on is certain.
    const possible = places.filter(
      (place) => heads[index][place] + 1 + tails(index + 1, place + 1) === most,
    );
    const mayBeGone = heads[index].some((count, place) => count + tails(index + 1, place) === most);
    return possible.length === 1 && !mayBeGone ? possible[0] : null;
  });

  // Between two steps found again, as many steps as before: they were rewritten.
  // Not for a text with a twin in either list: its place would be a guess.
  const both = [...before, ...after];
  return same.map((found, index) => {
    if (found !== null || placesOf(both, before[index]).length > 1) return found;
    let previous = index - 1;
    while (previous >= 0 && same[previous] === null) previous -= 1;
    let next = index + 1;
    while (next < same.length && same[next] === null) next += 1;
    const start = same[previous] ?? -1;
    const end = same[next] ?? after.length;
    const place = start + index - previous;
    return end - start === next - previous && !same.includes(place) ? place : null;
  });
}

/** Take the steps the README now lists. Every open field stays on its own step. */
export function followSteps(state: StepsState, steps: readonly ListedStep[]): StepsState {
  const texts = steps.map((step) => step.text);
  const listed = state.rows.filter((row) => row.line !== null);
  const rowAt = new Map<number, StepRow>();
  matchSteps(
    listed.map((row) => row.text),
    texts,
  ).forEach((place, index) => {
    if (place !== null && !rowAt.has(place)) rowAt.set(place, listed[index]);
  });
  // A step that is back takes its field again, unless a twin could be the one there.
  const known = state.rows.map((row) => row.text);
  for (const row of state.rows.filter((other) => other.line === null)) {
    const places = placesOf(texts, row.text);
    const isAlone = places.length === 1 && placesOf(known, row.text).length === 1;
    if (isAlone && !rowAt.has(places[0])) rowAt.set(places[0], row);
  }

  let { nextId } = state;
  const rows: StepRow[] = steps.map(({ lineIndex, text }, place) => ({
    id: rowAt.get(place)?.id ?? nextId++,
    line: lineIndex,
    text,
  }));
  const fields = new Map(state.fields);
  let above: number | null = null;
  for (const old of state.rows) {
    const field = fields.get(old.id);
    const row = rows.find((other) => other.id === old.id);
    if (!row && !field) continue;
    if (!row) {
      const place = rows.findIndex((other) => other.id === above) + 1;
      rows.splice(place, 0, { ...old, line: null });
    } else if (field && !field.saving && field.text === field.original) {
      // Nothing typed yet: the field simply shows the new text.
      fields.set(old.id, { ...field, text: row.text, original: row.text });
    }
    above = old.id;
  }
  return { rows, steps, fields, nextId };
}

/** What stands between a field and its step, if anything. */
export function problemOf(state: StepsState, key: StepKey): StepProblem | undefined {
  const field = state.fields.get(key);
  const row = rowOf(state, key);
  if (!field || !row || field.saving) return undefined;
  if (row.line === null) return 'gone';
  return field.original !== row.text && field.text.trim() !== row.text ? 'changed' : undefined;
}

/** Open a field on the text of its step; one already open keeps what was typed. */
export function openField(state: StepsState, key: StepKey): StepsState {
  if (state.fields.has(key)) return state;
  const text = rowOf(state, key)?.text ?? '';
  return withField(state, key, { text, original: text, saving: false });
}

/** Typing opens the field: the one for a first step shows without being asked for. */
export function typeInField(state: StepsState, key: StepKey, text: string): StepsState {
  const field = state.fields.get(key);
  if (field?.saving) return state;
  return withField(state, key, { text, original: field?.original ?? '', saving: false });
}

/** Drop a field with its text, and its row when the step is gone. */
export function closeField(state: StepsState, key: StepKey): StepsState {
  if (!state.fields.has(key)) return state;
  const fields = new Map(state.fields);
  fields.delete(key);
  return {
    ...state,
    fields,
    rows: state.rows.filter((row) => row.id !== key || row.line !== null),
  };
}

/**
 * Start saving a field, or close it when there is nothing to save.
 *
 * @param deliberate The user asked to save in spite of {@link problemOf}: over
 *   the new text, or as a new step.
 * @returns The state, and what to write. Nothing when the text is unchanged, the
 *   field is closed or already being saved, or a problem needs an answer.
 */
export function startSave(
  state: StepsState,
  key: StepKey,
  deliberate = false,
): { state: StepsState; toWrite?: StepWrite } {
  const field = state.fields.get(key);
  if (!field || field.saving) return { state };
  const row = rowOf(state, key);
  const text = field.text.trim();
  const original = row?.text ?? '';
  // An unchanged text of a step that is gone is not in the README any more.
  if (!text || (text === original && row?.line !== null)) return { state: closeField(state, key) };
  if (problemOf(state, key) && !deliberate) return { state };
  return {
    state: withField(state, key, { ...field, original, saving: true }),
    toWrite: { line: row?.line ?? null, text, original },
  };
}

/** Close a saved field; give a failed one back with its text, over what the
 *  README holds: another program may have undone an earlier save. */
export function endSave(state: StepsState, key: StepKey, saved: boolean): StepsState {
  const field = state.fields.get(key);
  if (!field) return state;
  if (!saved) {
    const rows = state.rows.map((row) => {
      const step = row.id === key && state.steps.find((other) => other.lineIndex === row.line);
      return step ? { ...row, text: step.text } : row;
    });
    return withField({ ...state, rows }, key, { ...field, saving: false });
  }
  // The list learns of the save later; until then the row already shows it.
  const rows = state.rows.map((row) =>
    row.id === key && row.text === field.original ? { ...row, text: field.text.trim() } : row,
  );
  return closeField({ ...state, rows }, key);
}

/** The step fields of one project. They live outside its view, which goes when a
 *  fifth project takes its tab. */
export type StepEditing = ReturnType<typeof createStepEditing>;

export function createStepEditing() {
  const [state, setState] = createSignal(NO_STEPS);
  let saves: Promise<unknown> = Promise.resolve();

  return {
    rows: () => state().rows,
    field: (key: StepKey): StepField | undefined => state().fields.get(key),
    problem: (key: StepKey): StepProblem | undefined => problemOf(state(), key),
    /** Take the steps of the list. The same list again changes nothing: it may
     *  not know of a save yet. */
    follow: (steps: readonly ListedStep[]): void => {
      const next = steps.map(({ lineIndex, text }) => ({ lineIndex, text }));
      setState((current) =>
        JSON.stringify(next) === JSON.stringify(current.steps)
          ? current
          : followSteps(current, next),
      );
    },
    open: (key: StepKey): void => void setState((current) => openField(current, key)),
    type: (key: StepKey, text: string): void =>
      void setState((current) => typeInField(current, key, text)),
    close: (key: StepKey): void => void setState((current) => closeField(current, key)),
    hasUnsavedText: (): boolean =>
      [...state().fields.values()].some(
        ({ text, original }) => text.trim() !== '' && text.trim() !== original.trim(),
      ),
    /** Resolves once the saves already started have ended. */
    saved: (): Promise<unknown> => saves,
    /** Write a field through `write`, which resolves to whether it was saved. */
    save: async (
      key: StepKey,
      write: (step: StepWrite) => Promise<boolean>,
      deliberate = false,
    ): Promise<void> => {
      const { state: next, toWrite } = startSave(state(), key, deliberate);
      setState(next);
      if (!toWrite) return;
      const save = write(toWrite).then((saved) =>
        setState((current) => endSave(current, key, saved)),
      );
      saves = Promise.allSettled([saves, save]);
      await save;
    },
  };
}
