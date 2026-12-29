import type { CardMinWidthPrefs } from '@shared/types';
import { DEFAULT_CARD_MIN_WIDTH } from '@shared/types';
import { getBootstrap } from '../bootstrap';

/** Push the user-configured card grid min-widths onto `:root` as CSS
 *  pixels. The pane stylesheets read
 *  `--card-min-{code,knowledge,resources,skills,deliverables}`
 *  with a literal fallback that matches DEFAULT_CARD_MIN_WIDTH, so a
 *  partial prefs object falls back per-key automatically. */
function applyCardMinWidth(prefs: Required<CardMinWidthPrefs>): void {
  const root = document.documentElement;
  // Clamp to the documented [120, 2400] range — guards against a hand-edited
  // settings.json with out-of-range values reaching the CSS variables and
  // breaking the grid (e.g. `{ code: 10 }` → unreadable).
  const clamp = (n: number, fallback: number): number => {
    if (!Number.isFinite(n)) return fallback;
    if (n < 120) return 120;
    if (n > 2400) return 2400;
    return n;
  };
  root.style.setProperty('--card-min-code', `${clamp(prefs.code, 650)}px`);
  root.style.setProperty('--card-min-knowledge', `${clamp(prefs.knowledge, 520)}px`);
  root.style.setProperty('--card-min-resources', `${clamp(prefs.resources, 280)}px`);
  root.style.setProperty('--card-min-skills', `${clamp(prefs.skills, 280)}px`);
  root.style.setProperty('--card-min-deliverables', `${clamp(prefs.deliverables, 340)}px`);
}

export interface UseCardMinWidth {
  /** Show other widths, which the caller saves. */
  handleCardMinWidthChange: (widths: Required<CardMinWidthPrefs>) => void;
}

export function useCardMinWidth(): UseCardMinWidth {
  applyCardMinWidth(DEFAULT_CARD_MIN_WIDTH);
  void getBootstrap()
    .then((boot) => applyCardMinWidth(boot.cardMinWidth))
    // A failed bootstrap must not leave an unhandled rejection: the
    // DEFAULT_CARD_MIN_WIDTH variables applied above stay in effect (B2). This
    // hook has no toast channel, so log for the console like use-welcome.
    .catch((err) => console.error('hydration: card min-width bootstrap failed', err));

  return { handleCardMinWidthChange: applyCardMinWidth };
}
