import { For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import type { CatalogSetting } from '@shared/settings-catalog';
import { type FindProblem, memorySizeProblem, type TextField } from '../data';
import { useSettings } from '../settings-context';
import { fieldIdOf } from '../unsaved-changes';

export interface SettingFieldProps {
  setting: CatalogSetting;
  /** The id of its element, for its label. */
  id?: string;
  isDisabled?: boolean;
}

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

/** What tells an empty field from one that has a default which is found elsewhere. */
const placeholderOf = ({ default: fallback }: CatalogSetting): string =>
  fallback === null ? 'Not set' : 'Default';

/** The typed field of a setting, which shows what is wrong with its text. */
export function SettingInput(
  props: SettingFieldProps & {
    findProblem?: FindProblem;
    /** The value to stage for a text; undefined or empty for none. */
    parse?: (text: string) => unknown;
    attributes?: JSX.InputHTMLAttributes<HTMLInputElement>;
  },
): JSX.Element {
  const { drafts, valueOf } = useSettings();
  const fieldId = fieldIdOf(props.setting);
  const errorId = `${fieldId}-error`;
  const problem = (): string | undefined => drafts.bindText.problemOf(fieldId);
  const persisted = (): string | undefined => valueOf(props.setting)?.toString();
  return (
    <>
      <input
        type="text"
        placeholder={placeholderOf(props.setting)}
        spellcheck={false}
        {...props.attributes}
        id={props.id}
        // A text typed before the setting was turned off can still be corrected.
        disabled={props.isDisabled && !drafts.bindText.isTyped(fieldId)}
        aria-label={props.id ? undefined : props.setting.name}
        aria-invalid={problem() !== undefined}
        aria-describedby={problem() ? errorId : undefined}
        {...drafts.bindText(
          fieldId,
          persisted,
          async (text) => drafts.changeValue(props.setting, props.parse?.(text) ?? text),
          (field) => props.findProblem?.(field),
        )}
      />
      <Show when={problem()}>
        <small id={errorId} class="settings-field-error" role="alert">
          {problem()}
        </small>
      </Show>
    </>
  );
}

export function NumberField(props: SettingFieldProps): JSX.Element {
  return (
    <div class="settings-number">
      <SettingInput
        {...props}
        findProblem={numberProblem}
        parse={(text) => (text === '' ? undefined : Number(text))}
        attributes={{
          type: 'number',
          min: props.setting.min,
          max: props.setting.max,
          step: props.setting.step,
        }}
      />
      <Show when={props.setting.unit}>
        <span class="settings-unit">{props.setting.unit}</span>
      </Show>
    </div>
  );
}

export function MemorySizeField(props: SettingFieldProps): JSX.Element {
  return (
    <SettingInput
      {...props}
      findProblem={(field) => memorySizeProblem(field.value, props.setting.canBeZero)}
      parse={(text) => text.trim()}
    />
  );
}

/** A list of texts, one per line. */
export function LinesField(props: SettingFieldProps): JSX.Element {
  const { drafts, valueOf } = useSettings();
  return (
    <textarea
      id={props.id}
      rows={3}
      spellcheck={false}
      disabled={props.isDisabled}
      {...drafts.bindText(
        fieldIdOf(props.setting),
        () => (valueOf(props.setting) as string[]).join('\n'),
        async (text) => {
          const lines = text.split('\n').map((line) => line.trim());
          drafts.changeValue(props.setting, lines.filter(Boolean));
        },
      )}
    />
  );
}

export function ChoiceField(
  props: SettingFieldProps & { styleOf?: (value: string) => JSX.CSSProperties },
): JSX.Element {
  const { drafts, valueOf } = useSettings();
  return (
    <select
      id={props.id}
      disabled={props.isDisabled}
      aria-label={props.id ? undefined : props.setting.name}
      value={valueOf(props.setting) as string}
      onChange={(event) => drafts.changeValue(props.setting, event.currentTarget.value)}
    >
      <For each={props.setting.choices}>
        {(choice) => (
          <option value={choice.value} style={props.styleOf?.(choice.value)}>
            {choice.label}
          </option>
        )}
      </For>
    </select>
  );
}

export function Switch(props: {
  id?: string;
  isOn: boolean;
  isDisabled?: boolean;
  onChange: (isOn: boolean) => void;
}): JSX.Element {
  return (
    <span class="settings-switch">
      <input
        type="checkbox"
        role="switch"
        id={props.id}
        disabled={props.isDisabled}
        checked={props.isOn}
        onChange={(event) => {
          const field = event.currentTarget;
          props.onChange(field.checked);
          // A change that is refused leaves the value, not the box, as it was.
          field.checked = props.isOn;
        }}
      />
      <span aria-hidden="true">{props.isOn ? 'On' : 'Off'}</span>
    </span>
  );
}
