import { createSignal } from 'solid-js';

/**
 * How far a time is, in the words of the app: "3 min ago", "in 2 h", "1 day ago",
 * "just now".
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
  const distance = wordMinutes(Math.round(abs / 60));
  return ahead ? `in ${distance}` : `${distance} ago`;
}

function wordMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(minutes / (24 * 60));
  return days === 1 ? '1 day' : `${days} days`;
}

/** A clock that is corrected moves by less. */
const CLOCK_TOLERANCE_MS = 60_000;

/**
 * The age of an information, for a tooltip. It is computed when the tooltip shows, so that
 * no clock runs for it.
 *
 * @returns `checked` words the age, to put after a text. It is empty when the clock was set
 *   back since, which leaves the age unknown. `events` go on the element that has the tooltip.
 */
export function createTooltipAge(): {
  checked: (at: number) => string;
  events: { onPointerEnter: () => void; onFocus: () => void };
} {
  const [shownAt, setShownAt] = createSignal(Date.now());
  const show = (): void => void setShownAt(Date.now());
  return {
    checked: (at) => {
      const shown = shownAt();
      if (at > Date.now() + CLOCK_TOLERANCE_MS) return '';
      // What arrives while the tooltip shows is newer than it, and is no future time.
      return ` — checked ${relativeTime(Math.min(at, shown), shown)}`;
    },
    events: { onPointerEnter: show, onFocus: show },
  };
}
