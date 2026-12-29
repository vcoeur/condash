/**
 * Every theme in the registry, read from the stylesheets: its block forgets no
 * colour, and its contrast is at least 4.5 for text, for accent text and for code,
 * 3 for status colours, kind colours and the faint text.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveValue } from '../scripts/generate-note-export-tokens.mjs';
import { THEME_PRESETS } from '../src/shared/themes';

function rendererFile(path: string): string {
  return readFileSync(resolve(__dirname, '../src/renderer', path), 'utf8');
}

function stylesheet(path: string): string {
  return rendererFile(path).replace(/\/\*[\s\S]*?\*\//g, '');
}

/** The declarations of every rule whose selector list holds `selector`. */
function rulesOf(css: string, selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(',').some((one) => one.trim() === selector)) continue;
    for (const [, name, value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
      found[name] = value.replace(/\s+/g, ' ').trim();
    }
  }
  return found;
}

/** The custom properties among them. */
function declarations(css: string, selector: string): Record<string, string> {
  const all = Object.entries(rulesOf(css, selector));
  return Object.fromEntries(all.filter(([name]) => name.startsWith('--')));
}

const APP_CSS = stylesheet('styles.css');
const CODE_CSS = stylesheet('code-theme.css');
const PILL_CSS = stylesheet('panes/app-pill.css');
const NOTE_CSS = stylesheet('note-modal.css');
const SEARCH_CSS = stylesheet('search-modal.css');
const PLAN_CSS = stylesheet('mdx-modal-parts/plan-blocks.css');
const SETTINGS_CSS = stylesheet('settings-modal.css');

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

/** Text on a ground that a stylesheet paints from the colours of the theme. */
interface Painted {
  name: string;
  background: string;
  inks: string[];
  /** What the rule reads besides the theme. */
  own?: Record<string, string>;
}

/** The background a rule gives, with the one of its light variant when it has one. */
function backgroundOf(css: string, selector: string, kind: string): string {
  const variant = rulesOf(css, `[data-theme-kind='${kind}'] ${selector}`);
  return variant.background ?? rulesOf(css, selector).background;
}

function paintedIn(kind: string): Painted[] {
  const code = CODE.map((name) => `var(--${name})`);
  const matches = ['.find-hit', '.find-current'].map((selector) => ({
    name: selector,
    background: backgroundOf(NOTE_CSS, selector, kind),
    inks: [rulesOf(NOTE_CSS, selector).color],
  }));
  const searchMarks = [0, 1, 2, 3].map((slot) => ({
    name: `.search-mark-${slot}`,
    background: backgroundOf(SEARCH_CSS, `.search-mark-${slot}`, kind),
    inks: [rulesOf(SEARCH_CSS, '.search-mark').color],
  }));
  const codeLines = ['.plan-diff-added', '.plan-diff-removed', '.plan-line-marked'].map(
    (selector) => ({
      name: selector,
      background: backgroundOf(PLAN_CSS, selector, kind),
      inks: code,
    }),
  );
  const methods = ['', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => ({
    name: `.plan-method ${method}`,
    background: backgroundOf(PLAN_CSS, '.plan-method', kind),
    inks: [rulesOf(PLAN_CSS, '.plan-method').color],
    own: {
      ...declarations(PLAN_CSS, '.plan-method'),
      ...declarations(PLAN_CSS, `.plan-method[data-method='${method}']`),
    },
  }));
  const sources = ['kind-project', 'col-later', 'col-soon', 'col-review', 'text-muted', 'accent'];
  const filters = sources.map((source) => ({
    name: `.search-filter-btn.active ${source}`,
    background: backgroundOf(SEARCH_CSS, '.search-filter-btn.active', kind),
    inks: [rulesOf(SEARCH_CSS, '.search-filter-btn.active').color],
    own: { '--source-color': `var(--${source})` },
  }));
  const settingsMark = {
    name: '.settings-modal mark',
    background: rulesOf(SETTINGS_CSS, '.settings-modal mark').background,
    inks: [rulesOf(SETTINGS_CSS, '.settings-modal mark').color],
  };
  return [...matches, ...searchMarks, ...codeLines, ...methods, ...filters, settingsMark];
}

/** The labels that tell the file of a setting, on their own ground and in the left list. */
function scopeLabelFailures(preset: Preset): string[] {
  const own = {
    ...declarations(SETTINGS_CSS, '.settings-modal'),
    ...declarations(SETTINGS_CSS, `[data-theme-kind='${preset.kind}'] .settings-modal`),
  };
  const tokens = tokensOf(preset);
  const surface = (name: string): string => resolveValue(`var(--${name})`, tokens);
  return ['global', 'conception'].flatMap((scope) => {
    const ink = flatten(resolveValue(own[`--scope-${scope}`], tokens), surface('bg'));
    const chip = rulesOf(SETTINGS_CSS, `.settings-scope-chip--${scope}`).background;
    const inForce = { ...tokens, [`--scope-${scope}`]: ink };
    const grounds = [flatten(resolveValue(chip, inForce), surface('bg')), surface('bg-elevated')];
    return grounds
      .map((ground) => contrast(ink, ground))
      .filter((ratio) => ratio < 4.5)
      .map((ratio) => `${scope}: ${ratio.toFixed(2)}`);
  });
}

/** A resolved background as a plain colour, over `surface` where it lets it through. */
function flatten(background: string, surface: string): string {
  const mix = /^color-mix\(in srgb, (#\w+) (\d+)%, (#\w+|transparent|black)\)$/.exec(background);
  if (!mix) return background;
  const [, colour, share, other] = mix;
  const under = { transparent: surface, black: '#000000' }[other] ?? other;
  return wash(colour, Number(share) / 100, under);
}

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
  for (const { name, background, inks, own } of paintedIn(preset.kind)) {
    const inForce = { ...tokens, ...own };
    const surface = resolveValue('var(--bg-elevated)', inForce);
    const ground = flatten(resolveValue(background, inForce), surface);
    for (const ink of inks) {
      const ratio = contrast(resolveValue(ink, inForce), ground);
      if (ratio < 4.5) failures.push(`${ink} on ${name}: ${ratio.toFixed(2)}`);
    }
  }
  return failures;
}

/** A colour that a block leaves out comes from Paper, without any error. */
describe('the block of every theme', () => {
  const blockOf = (preset: Preset): Record<string, string> =>
    declarations(APP_CSS, `[data-theme='${preset.id}']`);
  const newer = THEME_PRESETS.filter((preset) => !['light', 'dark'].includes(preset.id));

  it.each(newer.map((preset) => [preset.id, preset] as const))('%s: complete', (_id, preset) => {
    const required = [
      ...Object.keys(declarations(APP_CSS, "[data-theme='dark']")),
      ...Object.keys(declarations(CODE_CSS, ':where(:root)')),
    ];
    const block = blockOf(preset);
    expect(required.filter((name) => !(name in block))).toEqual([]);
  });

  it.each(THEME_PRESETS.map((preset) => [preset.id, preset] as const))(
    '%s: all the terminal colours, or none',
    (_id, preset) => {
      const read = new Set(rendererFile('xterm-mount.ts').match(/--term-[a-z-]+[a-z]/g));
      expect(read.size).toBe(19);
      const block = blockOf(preset);
      const missing = [...read].filter((name) => !(name in block));
      expect(missing.length === read.size ? [] : missing).toEqual([]);
    },
  );
});

describe('the contrast of every theme', () => {
  it.each(THEME_PRESETS.map((preset) => [preset.id, preset] as const))('%s', (_id, preset) => {
    expect(failuresOf(preset)).toEqual([]);
  });

  it.each(THEME_PRESETS.map((preset) => [preset.id, preset] as const))(
    '%s: the file of a setting',
    (_id, preset) => {
      expect(scopeLabelFailures(preset)).toEqual([]);
    },
  );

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
