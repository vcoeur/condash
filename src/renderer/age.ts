import { createSignal } from 'solid-js';

/**
 * How far a time is, in the words of the app: "3 min ago", "in 4 min", "just now".
 *
 * @param epochMs The time; none gives a dash.
 * @param now What it is compared with.
 */
export function relativeTime(epochMs: number | null, now = Date.now()): string {
  if (!epochMs) return '—';
  const deltaSec = Math.round((epochMs - now) / 1000);
  const ahead = deltaSec > 0;
  const abs = Math.abs(deltaSec);
  if (abs < 45) return ahead ? 'in <1 min' : 'just now';
  const mins = Math.round(abs / 60);
  return ahead ? `in ${mins} min` : `${mins} min ago`;
}

/**
 * The age of an information, for a tooltip. It is computed when the tooltip shows, so that
 * no clock runs for it.
 *
 * @returns `checked` words the age; `events` go on the element that has the tooltip.
 */
export function createTooltipAge(): {
  checked: (at: number) => string;
  events: { onPointerEnter: () => void; onFocus: () => void };
} {
  const [shownAt, setShownAt] = createSignal(Date.now());
  const show = (): void => void setShownAt(Date.now());
  return {
    // What arrives while the tooltip shows is newer than it, and is no future time.
    checked: (at) => `checked ${relativeTime(Math.min(at, shownAt()), shownAt())}`,
    events: { onPointerEnter: show, onFocus: show },
  };
}
