import { For } from 'solid-js';
import type { JSX } from 'solid-js';
import type { SettingsLine } from '@shared/settings-catalog';
import {
  DEFAULT_UI_FONT_CATEGORY,
  type UiFont,
  type UiFontCategory,
  type UiFontCategoryPrefs,
} from '@shared/types';
import {
  UI_FONT_SIZE_SCALES,
  UI_FONT_STACKS,
  UI_FONT_WEIGHT_VALUES,
} from '../../hooks/use-ui-fonts';
import { useSettings } from '../settings-context';
import { ChoiceField } from './bound';

/** The base face each category falls back to when its family is `default` — the
 *  same per-surface base the stylesheets use, so the preview matches the app. */
const CATEGORY_BASE: Record<UiFontCategory, string> = {
  cardTitle: 'var(--font-sans-base)',
  heading: 'var(--font-serif-base)',
  body: 'var(--font-sans-base)',
  code: 'var(--font-mono-base)',
  terminal: 'var(--font-mono-base)',
};

/** A nominal base size (px) for each category's preview line, scaled by the
 *  chosen relative size so the preview reflects the size variant too. */
const PREVIEW_BASE_PX: Record<UiFontCategory, number> = {
  cardTitle: 17,
  heading: 18,
  body: 13,
  code: 12,
  terminal: 12,
};

/** Resolve a (category, family) pair to a concrete font-family for preview. */
function faceOf(category: UiFontCategory, family: UiFont): string {
  return UI_FONT_STACKS[family] ?? CATEGORY_BASE[category];
}

/** Build the inline style that previews a category's family + weight + size. */
function previewStyle(
  category: UiFontCategory,
  prefs: Required<UiFontCategoryPrefs>,
): JSX.CSSProperties {
  // ui-fonts.css gives the serif a bold default on card titles.
  const serifTitle = category === 'cardTitle' && prefs.family === 'serif';
  const weight = UI_FONT_WEIGHT_VALUES[prefs.weight] ?? (serifTitle ? '700' : null);
  const scale = UI_FONT_SIZE_SCALES[prefs.size];
  const base = PREVIEW_BASE_PX[category];
  return {
    'font-family': faceOf(category, prefs.family),
    ...(weight ? { 'font-weight': weight } : {}),
    'font-size': scale ? `calc(${base}px * ${scale})` : `${base}px`,
  };
}

/** The three menus of a font category. */
export function UiFontFields(props: { line: SettingsLine; isDisabled?: boolean }): JSX.Element {
  const category = props.line.key.split('.')[1] as UiFontCategory;
  return (
    <div class="settings-font-row">
      <For each={props.line.settings}>
        {(setting) => (
          <ChoiceField
            setting={setting}
            isDisabled={props.isDisabled}
            // Each family is written in its own face.
            styleOf={
              setting.key.endsWith('.family')
                ? (family) => ({ 'font-family': faceOf(category, family as UiFont) })
                : undefined
            }
          />
        )}
      </For>
    </div>
  );
}

/** A representative mini-UI — a section heading, a sample card (title, body,
 *  id line), and a terminal line — each drawn in its category's draft family,
 *  weight, and size so the whole set of choices previews together before Save. */
export function UiFontsPreview(): JSX.Element {
  const { configOf } = useSettings();
  const style = (category: UiFontCategory): JSX.CSSProperties =>
    previewStyle(category, {
      ...DEFAULT_UI_FONT_CATEGORY,
      ...configOf('global').uiFonts?.[category],
    });
  return (
    <div class="settings-fonts-preview" aria-hidden="true">
      <div class="settings-fonts-preview-heading" style={style('heading')}>
        Pane &amp; modal heading
      </div>
      <div class="settings-fonts-preview-card">
        <div class="settings-fonts-preview-title" style={style('cardTitle')}>
          Sample card title
        </div>
        <div class="settings-fonts-preview-body" style={style('body')}>
          A line of body &amp; UI text in the interface.
        </div>
        <div class="settings-fonts-preview-code" style={style('code')}>
          repo-name · main
        </div>
      </div>
      <div class="settings-fonts-preview-terminal" style={style('terminal')}>
        $ condash sync run — terminal
      </div>
    </div>
  );
}
