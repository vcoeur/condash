import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  currentExportTokens,
  EXPORT_TOKENS_CSS,
  renderExportTokens,
} from '../scripts/generate-note-export-tokens.mjs';

const APP_CSS = readFileSync(resolve(__dirname, '../src/renderer/styles.css'), 'utf8');
const NOTE_TOKENS_CSS = readFileSync(
  resolve(__dirname, '../src/renderer/html-note-modal-parts/note-tokens.css'),
  'utf8',
);

describe('the colours of an exported note', () => {
  it('are those of the app: run scripts/generate-note-export-tokens.mjs when this fails', async () => {
    expect(readFileSync(EXPORT_TOKENS_CSS, 'utf8')).toBe(await currentExportTokens());
  });

  it('change when either theme does', async () => {
    const current = await currentExportTokens();
    const [, light] = /\n\s*--text: (#\w+);/.exec(APP_CSS)!;
    const [, dark] = /\n\s*--dark-text: (#\w+);/.exec(APP_CSS)!;
    expect(current).toContain(`--wf-ink: light-dark(${light}, ${dark});`);
    const otherLight = APP_CSS.replace(`--text: ${light};`, '--text: #123456;');
    expect(await renderExportTokens(otherLight, NOTE_TOKENS_CSS)).toContain(
      `--wf-ink: light-dark(#123456, ${dark});`,
    );
    const otherDark = APP_CSS.replace(`--dark-text: ${dark};`, '--dark-text: #123456;');
    expect(await renderExportTokens(otherDark, NOTE_TOKENS_CSS)).toContain(
      `--wf-ink: light-dark(${light}, #123456);`,
    );
  });

  it('must be plain colours where the themes differ', async () => {
    const mixed = APP_CSS.replace(/--dark-text: #\w+;/, '--dark-text: rgb(1 2 3);');
    await expect(renderExportTokens(mixed, NOTE_TOKENS_CSS)).rejects.toThrow('--wf-ink');
  });
});
