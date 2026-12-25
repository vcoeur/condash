import { test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootApp, sendMenu } from './fixtures/electron-app';
import { expectHarmlessDiagrams, HOSTILE_DIAGRAMS, watchDrawing } from './fixtures/mermaid-hostile';

/** A Mermaid diagram of a Markdown or MDX note can do nothing to the app. HTML
 *  notes are covered in `html-note-isolation.spec.ts`. */

const FENCES = HOSTILE_DIAGRAMS.map((source) => `\`\`\`mermaid\n${source}\n\`\`\`\n`).join('\n');

for (const { name, content } of [
  { name: 'diagrams.md', content: `# Diagrams\n\n${FENCES}` },
  { name: 'diagrams.mdx', content: `---\ntitle: Diagrams\n---\n\n${FENCES}` },
]) {
  test(`hostile diagrams in ${name} are drawn harmless`, async () => {
    const booted = await bootApp({
      prepare: async (conceptionDir) => {
        await mkdir(join(conceptionDir, 'resources'), { recursive: true });
        await writeFile(join(conceptionDir, 'resources', name), content);
      },
    });
    const { app, window } = booted;
    try {
      await watchDrawing(window);
      await sendMenu(app, 'show-resources');
      await window
        .locator('.resources-card', { hasText: name })
        .locator('.resources-card-body')
        .click();
      await expectHarmlessDiagrams(window, window.locator('.modal pre.mermaid'));
    } finally {
      await booted.cleanup();
    }
  });
}
