#!/usr/bin/env node
// Writes src/shared/html-note/export/tokens.css: the --wf-* colours and fonts of
// an exported note. They come from the app's two themes, as light-dark() pairs,
// because the exported file follows the reader's mode and not a theme of condash.
//
// Run it after a change of the light or dark palette in styles.css, or of
// note-tokens.css. tests/note-export-tokens.test.ts fails until then.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP_CSS = resolve(root, 'src/renderer/styles.css');
const NOTE_TOKENS_CSS = resolve(root, 'src/renderer/html-note-modal-parts/note-tokens.css');
export const EXPORT_TOKENS_CSS = resolve(root, 'src/shared/html-note/export/tokens.css');

const HEX_COLOUR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** The custom properties that every rule with exactly this selector sets, together. */
function customProperties(css, selector) {
  const properties = {};
  for (const [, ruleSelector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (ruleSelector.trim() !== selector) continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      properties[name] = value.replace(/\s+/g, ' ').trim();
    }
  }
  if (Object.keys(properties).length === 0) throw new Error(`no rule for ${selector}`);
  return properties;
}

/** A value with every var() replaced, from the innermost out. */
export function resolveValue(value, properties) {
  const innermostVar = /var\((--[\w-]+)(?:,\s*([^()]*))?\)/;
  let resolved = value;
  for (let match = innermostVar.exec(resolved); match; match = innermostVar.exec(resolved)) {
    const [text, name, fallback] = match;
    const replacement = properties[name] ?? fallback;
    if (replacement === undefined) throw new Error(`${name} is not defined`);
    resolved = resolved.replace(text, () => replacement);
  }
  return resolved;
}

/**
 * @param {string} appCss styles.css
 * @param {string} noteTokensCss note-tokens.css
 * @returns {Promise<string>} the content of tokens.css
 */
export async function renderExportTokens(appCss, noteTokensCss) {
  const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const app = withoutComments(appCss);
  const note = withoutComments(noteTokensCss);
  const light = {
    ...customProperties(app, ':root'),
    ...customProperties(note, '.html-note-tokens'),
  };
  const dark = {
    ...light,
    ...customProperties(app, "[data-theme='dark']"),
    ...customProperties(note, "[data-theme-kind='dark'] .html-note-tokens"),
  };
  const declarations = Object.keys(dark)
    .filter((name) => name.startsWith('--wf-'))
    .map((name) => {
      const [inLight, inDark] = [light, dark].map((theme) =>
        resolveValue(theme[name] ?? '', theme),
      );
      if (inLight === inDark) return `${name}: ${inLight};`;
      if (!HEX_COLOUR.test(inLight) || !HEX_COLOUR.test(inDark)) {
        throw new Error(`${name} differs between the themes and is not a plain colour`);
      }
      return `${name}: light-dark(${inLight}, ${inDark});`;
    });
  const css = `/* Written by scripts/generate-note-export-tokens.mjs: do not edit. */
    :root { color-scheme: light dark; ${declarations.join('\n')} }
    @media print { :root { color-scheme: light; } }`;
  return format(css, { ...(await resolveConfig(EXPORT_TOKENS_CSS)), parser: 'css' });
}

/** @returns {Promise<string>} what tokens.css must hold for the current themes */
export function currentExportTokens() {
  return renderExportTokens(readFileSync(APP_CSS, 'utf8'), readFileSync(NOTE_TOKENS_CSS, 'utf8'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(EXPORT_TOKENS_CSS, await currentExportTokens());
  console.log(`written: ${EXPORT_TOKENS_CSS}`);
}
