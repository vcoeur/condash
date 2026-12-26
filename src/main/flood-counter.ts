const WINDOW_MS = 1000;

/**
 * Count the events of one page and report, once, when they come too fast.
 *
 * @param limit How many events one second may hold.
 * @param onFlood Called on the first event over the limit, and never again.
 * @returns Call it on each event.
 */
export function createFloodCounter(limit: number, onFlood: () => void): () => void {
  let windowStart = 0;
  let count = 0;
  let reported = false;
  return () => {
    if (reported) return;
    const now = performance.now();
    if (now - windowStart >= WINDOW_MS) {
      windowStart = now;
      count = 0;
    }
    count += 1;
    if (count <= limit) return;
    reported = true;
    onFlood();
  };
}
