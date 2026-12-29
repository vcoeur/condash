import { createSignal, For } from 'solid-js';
import type { JSX } from 'solid-js';
import type { CatalogSetting, SettingsLine } from '@shared/settings-catalog';
import type { TerminalXtermColors } from '@shared/types';
import { useSettings } from '../settings-context';
import { SettingInput } from './bound';

/** Best-effort CSS colour validation. Accepts hex (`#rgb` / `#rrggbb` /
 *  `#rrggbbaa`), `color-mix(`/`rgb(`/`hsl(` functional notations, and any
 *  string that the browser confirms as a valid colour by round-tripping
 *  through `CSS.supports`. Empty strings are valid (inherit). */
function isValidCssColor(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return true;
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    return CSS.supports('color', trimmed);
  }
  // Fallback for non-browser test environments — accept named colours.
  return /^[a-z][a-z0-9-]*$/i.test(trimmed);
}

/** A colour as a text, with a swatch that opens the colour picker of the system. */
function ColorField(props: { setting: CatalogSetting }): JSX.Element {
  const { valueOf } = useSettings();
  let cell!: HTMLDivElement;
  let picker!: HTMLInputElement;
  const color = (): string => ((valueOf(props.setting) as string | undefined) ?? '').trim();
  /** As if it were typed and the field left: it replaces a text that is wrong. */
  const type = (value: string): void => {
    const field = cell.querySelector<HTMLInputElement>('input[type="text"]')!;
    field.value = value;
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    field.dispatchEvent(new FocusEvent('blur'));
  };
  return (
    <div ref={cell} class="settings-color">
      <span aria-hidden="true">{props.setting.name}</span>
      <span class="settings-color-input">
        <button
          type="button"
          class="settings-color-swatch"
          style={{ background: color() && isValidCssColor(color()) ? color() : 'transparent' }}
          title={`Pick ${props.setting.name.toLowerCase()}`}
          aria-label={`Open colour picker for ${props.setting.name}`}
          onClick={() => picker.click()}
        />
        <SettingInput
          setting={props.setting}
          findProblem={(field) =>
            isValidCssColor(field.value) ? undefined : 'Not a recognised CSS colour.'
          }
          parse={(text) => text.trim()}
          attributes={{ placeholder: 'From the theme' }}
        />
        <input
          ref={picker}
          type="color"
          class="settings-color-picker"
          aria-hidden="true"
          tabIndex={-1}
          value={/^#[0-9a-f]{6}$/i.test(color()) ? color() : '#000000'}
          onInput={(event) => type(event.currentTarget.value)}
        />
      </span>
    </div>
  );
}

/** The 21 colours of the terminal, folded behind a button. */
export function TerminalColors(props: { line: SettingsLine }): JSX.Element {
  const { configOf, drafts } = useSettings();
  const [isOpen, setOpen] = createSignal(false);
  const hasProblem = (): boolean =>
    drafts
      .unsavedChanges()
      .some(({ line, values }) => line === props.line && values.some(({ problem }) => problem));
  const isShown = (): boolean => isOpen() || hasProblem();
  return (
    <>
      <button
        type="button"
        class="btn btn--default btn--sm"
        aria-expanded={isShown()}
        onClick={() => setOpen(!isShown())}
      >
        Edit colours…
      </button>
      {/* Hidden, never unmounted: a text being typed stays in its field. */}
      <div class="settings-colors" hidden={!isShown()}>
        <div class="settings-color-grid">
          <For each={props.line.settings}>{(setting) => <ColorField setting={setting} />}</For>
        </div>
        <TerminalColorPreview colors={configOf('global').terminal?.xterm?.colors ?? {}} />
      </div>
    </>
  );
}

/** Tiny fake terminal that picks up whatever CSS colour vars are set by
 *  the live xterm.colors values. Updates as the user types — no IPC needed
 *  because the draft tree is reactive. Useful sanity check before saving. */
function TerminalColorPreview(props: { colors: TerminalXtermColors }): JSX.Element {
  const styleVars = (): Record<string, string> => {
    const { colors } = props;
    const vars: Record<string, string> = {};
    if (colors.background) vars['--preview-bg'] = colors.background;
    if (colors.foreground) vars['--preview-fg'] = colors.foreground;
    if (colors.cursor) vars['--preview-cursor'] = colors.cursor;
    if (colors.selection_background) vars['--preview-selection'] = colors.selection_background;
    if (colors.green) vars['--preview-green'] = colors.green;
    if (colors.red) vars['--preview-red'] = colors.red;
    if (colors.yellow) vars['--preview-yellow'] = colors.yellow;
    if (colors.blue) vars['--preview-blue'] = colors.blue;
    if (colors.magenta) vars['--preview-magenta'] = colors.magenta;
    if (colors.cyan) vars['--preview-cyan'] = colors.cyan;
    if (colors.bright_black) vars['--preview-muted'] = colors.bright_black;
    return vars;
  };
  return (
    <pre class="settings-terminal-preview" style={styleVars()} aria-hidden="true">
      <span class="preview-muted">$ </span>
      <span class="preview-green">ls</span> -la
      {'\n'}
      <span class="preview-blue">drwxr-xr-x</span>
      {'  '}
      <span class="preview-muted">20 alice staff</span>
      {'  640 May 19 10:23 '}
      <span class="preview-cyan">.</span>
      {'\n'}
      <span class="preview-yellow">warning:</span> 1 deprecated import (
      <span class="preview-magenta">legacy</span>){'\n'}
      <span class="preview-red">error:</span> connection refused
      {'\n'}
      <span class="preview-muted">$ </span>
      <span class="preview-cursor">█</span>
    </pre>
  );
}
