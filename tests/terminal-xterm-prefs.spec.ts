import { expect, test } from '@playwright/test';
import { bootTerminals } from './fixtures/terminal-tabs';

test('a terminal of the bottom bar follows the terminal.xterm settings', async () => {
  const { booted, ids } = await bootTerminals(1, {
    xterm: { font_family: 'monospace', font_size: 19, cursor_style: 'bar', ligatures: true },
  });
  const { window: page } = booted;
  try {
    const shown = await page.evaluate((id) => {
      const term = window.__condashXterms!.get(id)!;
      const { fontFamily, fontSize, cursorStyle } = term.options;
      return {
        fontFamily,
        fontSize,
        cursorStyle,
        ligatures: term.element!.style.fontFeatureSettings,
      };
    }, ids[0]);
    expect(shown).toEqual({
      fontFamily: 'monospace',
      fontSize: 19,
      cursorStyle: 'bar',
      ligatures: expect.stringContaining('calt'),
    });
  } finally {
    await booted.cleanup();
  }
});
