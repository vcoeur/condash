/**
 * Contrast of every theme in the registry, computed from the stylesheets: 4.5 for
 * text, for accent text and for code, 3 for status colours, kind colours and the
 * faint text.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveValue } from '../scripts/generate-note-export-tokens.mjs';
import { THEME_PRESETS } from '../src/shared/themes';

function stylesheet(path: string): string {
  const css = readFileSync(resolve(__dirname, '../src/renderer', path), 'utf8');
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** The custom properties of every rule whose selector list holds `selector`. */
function declarations(css: string, selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(',').some((one) => one.trim() === selector)) continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      found[name] = value.trim();
    }
  }
  return found;
}

const APP_CSS = stylesheet('styles.css');
const CODE_CSS = stylesheet('code-theme.css');
const PILL_CSS = stylesheet('panes/app-pill.css');

type Preset = (typeof THEME_PRESETS)[number];

/** The custom properties in force under a preset, in the order of the cascade. */
function tokensOf(preset: Preset): Record<string, string> {
  return {
    ...declarations(CODE_CSS, ':where(:root)'),
    ...declarations(CODE_CSS, `:where([data-theme-kind='${preset.kind}'])`),
    ...declarations(APP_CSS, ':root'),
    ...declarations(APP_CSS, `[data-theme='${preset.id}']`),
  };
}

function luminance(colour: string): number {
  const hex = colour.length === 4 ? colour.replace(/[^#]/g, '$&$&') : colour;
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`not a plain colour: ${colour}`);
  const [red, green, blue] = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** `share` of a colour over a surface, as `color-mix(in srgb, …)` paints it. */
function wash(colour: string, share: number, surface: string): string {
  const mixed = [1, 3, 5].map((start) => {
    const [over, under] = [colour, surface].map((hex) => parseInt(hex.slice(start, start + 2), 16));
    return Math.round(over * share + under * (1 - share));
  });
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

function contrast(one: string, other: string): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const PANES = ['bg', 'bg-panel', 'bg-elevated', 'bg-subtle', 'bg-hover', 'bg-card-ground'];
const CARDS = ['bg-card', 'bg-card-hover', 'bg-card-open'];
const SURFACES = [...PANES, ...CARDS];
const STATUSES = ['now', 'review', 'soon', 'later', 'backlog', 'done', 'unknown'].map(
  (status) => `col-${status}`,
);
const CODE = [
  ...['text', 'keyword', 'name', 'value', 'string', 'symbol', 'comment', 'tag', 'section'],
  'bullet',
].map((part) => `code-${part}`);
const ANSI_HUES = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'];

/** What is drawn on what, and the contrast it needs. */
const RULES: { colours: string[]; surfaces: string[]; minimum: number }[] = [
  { colours: ['text', 'text-body', 'text-muted', 'accent'], surfaces: SURFACES, minimum: 4.5 },
  { colours: ['accent', 'text'], surfaces: ['accent-soft'], minimum: 4.5 },
  { colours: ['accent-ink', 'bg', 'bg-elevated'], surfaces: ['accent'], minimum: 4.5 },
  { colours: ['bg-elevated'], surfaces: ['warn'], minimum: 4.5 },
  { colours: CODE, surfaces: ['bg-hover', 'bg-subtle', 'bg-elevated'], minimum: 4.5 },
  { colours: ['code-added'], surfaces: ['code-added-bg'], minimum: 4.5 },
  { colours: ['code-removed'], surfaces: ['code-removed-bg'], minimum: 4.5 },
  { colours: ['text-faint'], surfaces: PANES.filter((name) => name !== 'bg-hover'), minimum: 3 },
  { colours: ['text-faint-on-card'], surfaces: ['bg-card', 'bg-card-hover'], minimum: 3 },
  {
    colours: [
      ...[...STATUSES, 'col-running', 'col-dirty', 'col-added', 'col-removed'],
      ...['warn', 'success', 'kind-project', 'accent-hover'],
    ],
    surfaces: SURFACES,
    minimum: 3,
  },
  {
    colours: ['fill-ink'],
    surfaces: [...STATUSES, 'col-removed', 'kind-project', 'text-muted', 'accent'],
    minimum: 3,
  },
];

/** A colour printed on a wash of itself: the chips of the panes. */
const WASHES: { colours: string[]; share: number; surfaces: string[]; minimum: number }[] = [
  {
    colours: [...STATUSES, 'col-running', 'col-dirty', 'warn'],
    share: 0.14,
    surfaces: ['bg-elevated', 'bg-card'],
    minimum: 3,
  },
  { colours: ['accent'], share: 0.1, surfaces: ['bg-elevated', 'bg-card-ground'], minimum: 4.5 },
];

/** The terminal, for a theme that colours it. Black and white are left out: they
 *  are the two ends of the scale, and programs use them as grounds. */
const TERMINAL_RULES: typeof RULES = [
  {
    colours: [...ANSI_HUES, ...ANSI_HUES.map((hue) => `bright-${hue}`)].map(
      (name) => `term-${name}`,
    ),
    surfaces: ['bg-elevated'],
    minimum: 4.5,
  },
  { colours: ['term-bright-black', 'term-cursor'], surfaces: ['bg-elevated'], minimum: 3 },
  { colours: ['term-cursor-ink'], surfaces: ['term-cursor'], minimum: 3 },
];

function failuresOf(preset: Preset): string[] {
  const tokens = tokensOf(preset);
  const failures: string[] = [];
  for (const rule of '--term-red' in tokens ? [...RULES, ...TERMINAL_RULES] : RULES) {
    for (const colour of rule.colours) {
      for (const surface of rule.surfaces) {
        const [ink, ground] = [colour, surface].map((name) =>
          resolveValue(`var(--${name})`, tokens),
        );
        const ratio = contrast(ink, ground);
        if (ratio < rule.minimum) failures.push(`${colour} on ${surface}: ${ratio.toFixed(2)}`);
      }
    }
  }
  for (const rule of WASHES) {
    for (const colour of rule.colours) {
      for (const surface of rule.surfaces) {
        const [ink, ground] = [colour, surface].map((name) =>
          resolveValue(`var(--${name})`, tokens),
        );
        const ratio = contrast(ink, wash(ink, rule.share, ground));
        if (ratio < rule.minimum) {
          failures.push(`${colour} on its wash over ${surface}: ${ratio.toFixed(2)}`);
        }
      }
    }
  }
  return failures;
}

/** What the two oldest themes do not reach. Kept as they are until their colours
 *  are reviewed; a new entry here is a regression. */
const KNOWN_FAILURES: Record<string, string[]> = {
  light: [
    'text-muted on bg-card-open: 4.36',
    'code-keyword on bg-hover: 3.74',
    'code-keyword on bg-subtle: 4.01',
    'code-symbol on bg-hover: 2.85',
    'code-symbol on bg-subtle: 3.06',
    'code-symbol on bg-elevated: 3.49',
    'code-comment on bg-hover: 3.93',
    'code-comment on bg-subtle: 4.23',
    'code-tag on bg-hover: 3.78',
    'code-tag on bg-subtle: 4.06',
    'code-added on code-added-bg: 4.48',
    'col-soon on bg-card-open: 2.98',
    'col-dirty on bg-card-open: 2.98',
    'accent on its wash over bg-card-ground: 4.47',
  ],
  dark: [
    'code-section on bg-hover: 3.34',
    'code-section on bg-subtle: 3.55',
    'code-section on bg-elevated: 3.68',
    'col-done on bg-card-hover: 2.96',
    'col-done on bg-card-open: 2.96',
    'fill-ink on col-now: 2.38',
    'fill-ink on col-review: 2.00',
    'fill-ink on col-soon: 2.47',
    'fill-ink on col-later: 2.66',
    'fill-ink on col-unknown: 2.80',
    'fill-ink on col-removed: 2.86',
    'fill-ink on kind-project: 2.58',
    'fill-ink on text-muted: 2.79',
    'fill-ink on accent: 2.25',
    'col-done on its wash over bg-card: 2.91',
  ],
};

describe('the contrast of every theme', () => {
  it.each(THEME_PRESETS.map((preset) => [preset.id, preset] as const))('%s', (id, preset) => {
    expect(failuresOf(preset)).toEqual(KNOWN_FAILURES[id] ?? []);
  });

  it('holds for every app label, light and dark', () => {
    for (const prefix of ['', "[data-theme-kind='dark'] "]) {
      for (let slot = 0; slot < 20; slot += 1) {
        const pill = declarations(PILL_CSS, `${prefix}.app-pill-${slot}`);
        const ratio = contrast(pill['--app-pill-bg'], pill['--app-pill-fg']);
        expect(ratio, `${prefix}.app-pill-${slot}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('the swatch of every theme', () => {
  it.each(THEME_PRESETS.map((preset) => [preset.id, preset] as const))('%s', (_id, preset) => {
    const tokens = tokensOf(preset);
    const token = (name: string): string => resolveValue(`var(--${name})`, tokens);
    const [ground, panel, accent] = preset.swatch;
    expect(ground).toBe(token('bg'));
    expect([token('bg-panel'), token('bg-elevated')]).toContain(panel);
    expect(accent).toBe(token('accent'));
  });
});
