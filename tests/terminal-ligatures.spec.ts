import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openCodeRun, seedCodeRun } from './fixtures/code-run';
import { bootApp } from './fixtures/electron-app';

/** A font without ligatures: once the addon has read it, `->` is no longer joined. */
const FONT = resolve(__dirname, '../node_modules/katex/dist/fonts/KaTeX_Typewriter-Regular.ttf');

// `mountXterm` keeps a terminal without ligatures when the addon fails.
test('with ligatures on, the addon loads and reads the font', async () => {
  const font = (await readFile(FONT)).toString('base64');
  const booted = await bootApp({
    globalConfig: {
      layout: { working: 'code', projects: true },
      terminal: {
        shell: '/bin/bash',
        memory: { enabled: false, appScope: { enabled: false } },
        xterm: { ligatures: true, font_family: 'Fixture Font' },
      },
    },
    prepare: (root) => seedCodeRun(root, 'sleep 60\n'),
  });
  const { window } = booted;
  try {
    await window.evaluate((data) => {
      document.body.setAttribute('data-test-xterm-registry', '');
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      (window as any).queryLocalFonts = async () => [
        { family: 'Fixture Font', blob: async () => new Blob([bytes]) },
      ];
    }, font);
    const id = await openCodeRun(window);
    await expect
      .poll(() =>
        window.evaluate(
          (sid) => window.__condashXterms?.get(sid)?.element?.style.fontFeatureSettings,
          id,
        ),
      )
      .toContain('calt');
    // No public API lists the joined ranges, and WebGL draws them on a canvas.
    await expect
      .poll(() =>
        window.evaluate((sid) => {
          const core = (window.__condashXterms!.get(sid) as any)._core;
          return core._characterJoinerService._characterJoiners.map((joiner: any) =>
            joiner.handler('a -> b'),
          );
        }, id),
      )
      .toEqual([[]]);
  } finally {
    await booted.cleanup();
  }
});
