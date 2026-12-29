import { createSignal, type JSX, Show } from 'solid-js';
import { SETTINGS_CATALOG, type SettingsLine } from '@shared/settings-catalog';
import { SCOPE_FILE, SCOPE_LABEL, SCOPE_MARK } from './data';
import { hasOneField, isWideLine, SettingControl } from './setting-control';
import { describeValue, isChangedFromDefault, scopeOf } from './setting-values';
import { Marked, useSettings } from './settings-context';

/** Focus the control of a line, or of an item of its list: the wrong field, else the first. */
export function focusControl(line: Element | null | undefined): void {
  const usable = ':is(button, input, select, textarea):not(:disabled, [tabindex="-1"])';
  const control = line?.querySelector('.settings-line-control') ?? line;
  const fields = [...(control?.querySelectorAll<HTMLElement>(usable) ?? [])].filter((field) =>
    field.checkVisibility(),
  );
  const wrong = fields.find((field) => field.getAttribute('aria-invalid') === 'true');
  (wrong ?? fields[0])?.focus({ preventScroll: true });
}

/** One setting, or those that share a line: its texts, its control, its default and its file. */
export function SettingLine(props: { line: SettingsLine; isFound: boolean }): JSX.Element {
  const { configOf, drafts, isFiltering, showPlace, valueOf } = useSettings();
  // A line is never drawn again for another setting.
  const { line } = props;
  const [setting] = line.settings;
  const scope = scopeOf(line);
  const controlId = `setting-${line.key}`;
  const nameId = `${controlId}-name`;
  let element!: HTMLDivElement;
  const [isDetailed, setDetailed] = createSignal(false);

  const change = () => drafts.unsavedChanges().find((candidate) => candidate.line === line);
  const hasProblem = (): boolean =>
    change()?.values.some(({ problem }) => problem !== undefined) ?? false;

  const neededSwitch = SETTINGS_CATALOG.find(({ key }) => key === setting.needs);
  const isOff = (): boolean => neededSwitch !== undefined && valueOf(neededSwitch) !== true;

  const { default: fallback } = setting;
  const computedDefault = Object.hasOwn(Object(fallback), 'computed')
    ? (fallback as { computed: string }).computed
    : undefined;
  /** A list of items has none: one click would remove them all. */
  const hasDefault = !(Array.isArray(fallback) && fallback.length === 0);
  const canUseDefault = (): boolean =>
    isChangedFromDefault(line, configOf(scope)) ||
    (change()?.values.some(({ after, problem }) => after !== undefined || problem) ?? false);
  /** Told from the first key typed, not once the field is left: what is below would move
   *  away from the click that leaves it. */
  const isDefaultTold = (): boolean => {
    if (computedDefault) return true;
    const file = drafts.fileOf(scope);
    const isSavedChanged = file.status === 'ready' && isChangedFromDefault(line, file.config);
    return hasDefault && (change() !== undefined || isSavedChanged);
  };
  const defaultText = (): string =>
    computedDefault ??
    [...new Set(line.settings.map((each) => describeValue(each, undefined)))]
      .map((text) => text.replace(/ \(default\)$/, ''))
      .join(' · ');

  /** Its button goes away with what it changed: the focus stays on the line. */
  const andFocus = (act: () => void): void => {
    act();
    focusControl(element);
  };

  return (
    <div
      ref={element}
      class="settings-line"
      classList={{
        'settings-line--wide': isWideLine(line),
        'settings-line--unsaved': change() !== undefined,
        'settings-line--wrong': hasProblem(),
      }}
      data-setting={line.key}
      role={hasOneField(line) ? undefined : 'group'}
      aria-labelledby={hasOneField(line) ? undefined : nameId}
      hidden={!props.isFound}
    >
      <div class="settings-line-texts">
        <Show when={isFiltering() && line.group}>
          <div class="settings-line-group">
            <Marked text={line.group!} />
          </div>
        </Show>
        <Show
          when={hasOneField(line)}
          fallback={
            <div id={nameId} class="settings-line-name">
              <Marked text={line.name} />
            </div>
          }
        >
          <label id={nameId} for={controlId} class="settings-line-name">
            <Marked text={line.name} />
          </label>
        </Show>
        <div class="settings-line-description">
          <Show when={line.description}>
            <Marked text={line.description!} />{' '}
          </Show>
          <Show when={line.details}>
            <button
              type="button"
              class="settings-link"
              aria-expanded={isDetailed()}
              aria-describedby={nameId}
              onClick={() => setDetailed(!isDetailed())}
            >
              {isDetailed() ? 'Less' : 'More'}
            </button>
          </Show>
        </div>
        <Show when={isDetailed()}>
          <div class="settings-line-details">
            <Marked text={line.details!} />
          </div>
        </Show>
        <code class="settings-line-key">
          <Marked text={line.key} />
        </code>
      </div>

      <div class="settings-line-control">
        <SettingControl line={line} id={controlId} isDisabled={isOff()} />
        <Show when={isOff()}>
          <div class="settings-line-note">
            Needs “{neededSwitch!.name}”.{' '}
            <button
              type="button"
              class="settings-link"
              onClick={() => andFocus(() => drafts.changeValue(neededSwitch!, true))}
            >
              Turn it on
            </button>
          </div>
        </Show>
        <Show when={isDefaultTold()}>
          <div class="settings-line-note">
            Default: {defaultText()}{' '}
            <Show when={canUseDefault()}>
              <button
                type="button"
                class="settings-link"
                aria-describedby={nameId}
                onClick={() => andFocus(() => drafts.useDefault(line))}
              >
                Use default
              </button>
            </Show>
          </div>
        </Show>
      </div>

      <button
        type="button"
        class={`settings-scope-chip settings-scope-chip--${scope}`}
        title={`Saved in ${SCOPE_FILE[scope]}`}
        aria-describedby={nameId}
        aria-haspopup="dialog"
        onClick={() => showPlace(line)}
      >
        <span aria-hidden="true">{SCOPE_MARK[scope]}</span>
        {SCOPE_LABEL[scope]}
      </button>
    </div>
  );
}
