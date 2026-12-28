import { Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { type BindTextFn, type FindProblem, memorySizeProblem, type TextField } from '../data';

/** What is wrong with a number, by the limits of its field. The step only counts for
 *  whole numbers: a card may be 305 px wide, although its arrows go by 10. */
function numberProblem(field: TextField): string | undefined {
  const { value, min, max, step, validity } = field as HTMLInputElement;
  if (validity.badInput) return 'Type a number.';
  if (validity.rangeUnderflow || validity.rangeOverflow) {
    return max ? `Type a number from ${min} to ${max}.` : `Type a number from ${min} up.`;
  }
  const isWhole = !step.includes('.');
  return isWhole && !Number.isInteger(Number(value)) ? 'Type a whole number.' : undefined;
}

interface BoundFieldProps<Value> {
  id: string;
  bindText: BindTextFn;
  value: () => Value | undefined;
  /** Stage a value; undefined for an empty field. */
  save: (value: Value | undefined) => void;
  placeholder?: string;
}

/** A bound field that shows what is wrong with its text. */
function CheckedInput(props: {
  id: string;
  bindText: BindTextFn;
  persisted: () => string | undefined;
  save: (text: string) => void;
  findProblem: FindProblem;
  attributes: JSX.InputHTMLAttributes<HTMLInputElement>;
}): JSX.Element {
  const problem = (): string | undefined => props.bindText.problemOf(props.id);
  return (
    <>
      <input
        {...props.attributes}
        classList={{ 'settings-input--invalid': problem() !== undefined }}
        aria-invalid={problem() !== undefined}
        {...props.bindText(
          props.id,
          props.persisted,
          async (text) => props.save(text),
          props.findProblem,
        )}
      />
      <Show when={problem()}>
        <small class="settings-field-error">{problem()}</small>
      </Show>
    </>
  );
}

export function NumberField(
  props: BoundFieldProps<number> & { min?: number; max?: number; step?: number },
): JSX.Element {
  return (
    <CheckedInput
      id={props.id}
      bindText={props.bindText}
      persisted={() => props.value()?.toString()}
      save={(text) => props.save(text === '' ? undefined : Number(text))}
      findProblem={numberProblem}
      attributes={{
        type: 'number',
        min: props.min,
        max: props.max,
        step: props.step,
        placeholder: props.placeholder,
      }}
    />
  );
}

export function MemorySizeField(
  props: BoundFieldProps<string> & { canBeZero?: boolean },
): JSX.Element {
  return (
    <CheckedInput
      id={props.id}
      bindText={props.bindText}
      persisted={props.value}
      save={(text) => props.save(text.trim() || undefined)}
      findProblem={(field) => memorySizeProblem(field.value, props.canBeZero)}
      attributes={{ type: 'text', placeholder: props.placeholder }}
    />
  );
}
