import { createSignal, onCleanup } from 'solid-js';

// Status lane the pointer currently hovers during a card drag (null = none).
// Module scope so every GroupBlock highlights its lane reactively while the
// dragged Card drives the gesture, without threading a signal through props.
const [overStatus, setOverStatus] = createSignal<string | null>(null);
export { overStatus };

// Movement past this many pixels turns a press into a drag — below it the
// press stays a click so cards still open on a plain click.
const DRAG_THRESHOLD_PX = 4;

/**
 * Pointer-based status drag. Native HTML5 drag-and-drop is silently broken
 * under Chromium's Wayland Ozone backend (electron#49907 / #42252), which
 * condash forces on Wayland sessions for crisp fractional-scaling text — so
 * the card drag is built on pointer events instead. A change on disk can move
 * the card's node during the gesture, and a node that moves loses its pointer
 * capture: the gesture is followed on `window` and captured on `<body>`. A
 * translucent clone follows the cursor and the drop lane is hit-tested from
 * the pointer on release.
 *
 * @returns the `pointerdown` handler of the card
 */
export function createCardDrag(options: {
  /** The card's element, cloned under the cursor. */
  card: () => HTMLElement | undefined;
  isDraggable: () => boolean;
  /** What keeps its own click behaviour, so a press on it starts no drag. */
  exclude: string;
  /** Called with the status of the section the card is released on. */
  onDrop: (status: string) => void;
}): (event: PointerEvent) => void {
  let gesture: AbortController | null = null;
  // The clone under the cursor; it exists exactly while a drag is in progress.
  let ghost: HTMLElement | null = null;
  let ghostOffsetX = 0;
  let ghostOffsetY = 0;

  // Status lane under the pointer. The ghost is `pointer-events: none`, so
  // elementFromPoint sees the lane beneath it.
  const statusUnderPointer = (clientX: number, clientY: number): string | null => {
    const el = document.elementFromPoint(clientX, clientY);
    const block = el?.closest('.group-block[data-status]') as HTMLElement | null;
    return block?.dataset.status ?? null;
  };

  const positionGhost = (clientX: number, clientY: number) => {
    if (!ghost) return;
    ghost.style.transform = `translate(${clientX - ghostOffsetX}px, ${clientY - ghostOffsetY}px)`;
  };

  const beginDrag = (card: HTMLElement, clientX: number, clientY: number) => {
    const sourceWidth = card.offsetWidth;
    ghostOffsetX = sourceWidth / 2;
    ghostOffsetY = 24;
    // A plain fixed-position clone we own renders exactly as styled (unlike a
    // setDragImage clone, whose opacity Chromium ignores).
    ghost = card.cloneNode(true) as HTMLElement;
    ghost.querySelectorAll('.title-actions, .row-relations').forEach((el) => el.remove());
    // Pure visual feedback — keep the clone (and its cloned buttons) out of
    // the accessibility tree.
    ghost.setAttribute('aria-hidden', 'true');
    // The clone inherits `.row`'s transitions; cancel them so the ghost
    // tracks the pointer exactly instead of easing after it.
    ghost.style.animation = 'none';
    ghost.style.transition = 'none';
    ghost.style.position = 'fixed';
    ghost.style.top = '0';
    ghost.style.left = '0';
    ghost.style.margin = '0';
    ghost.style.width = `${sourceWidth}px`;
    ghost.style.opacity = '0.55';
    ghost.style.pointerEvents = 'none';
    ghost.style.zIndex = '99999';
    document.body.appendChild(ghost);
    positionGhost(clientX, clientY);
    // body flag lets every empty .group-block inflate its drop zone via CSS.
    document.body.dataset.dragging = 'project';
  };

  const endGesture = () => {
    gesture?.abort();
    gesture = null;
    // The marks on the page belong to the card being dragged: another card that
    // unmounts leaves them alone.
    if (!ghost) return;
    ghost.remove();
    ghost = null;
    delete document.body.dataset.dragging;
    setOverStatus(null);
  };

  onCleanup(endGesture);

  const handlePointerDown = (event: PointerEvent) => {
    if (!options.isDraggable() || event.button !== 0) return;
    // Let interactive children (work-on dropdown, PR badge)
    // keep their own click behaviour — same exclusion set as the card open.
    if ((event.target as HTMLElement).closest(options.exclude)) {
      return;
    }
    endGesture();
    gesture = new AbortController();
    const { signal } = gesture;
    const { pointerId, clientX: startX, clientY: startY } = event;

    const handleMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      // The release can be lost, to a native menu for example.
      if (move.buttons === 0) return endGesture();
      if (!ghost) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < DRAG_THRESHOLD_PX) return;
        // Captured only now, so that a press under the threshold stays a plain
        // click. The click that ends a drag goes to `<body>` and opens nothing.
        document.body.setPointerCapture(pointerId);
        beginDrag(options.card()!, move.clientX, move.clientY);
      }
      positionGhost(move.clientX, move.clientY);
      setOverStatus(statusUnderPointer(move.clientX, move.clientY));
    };
    const handleUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      const targetStatus = ghost ? statusUnderPointer(up.clientX, up.clientY) : null;
      endGesture();
      if (targetStatus) options.onDrop(targetStatus);
    };
    const handleCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === pointerId) endGesture();
    };
    window.addEventListener('pointermove', handleMove, { signal });
    window.addEventListener('pointerup', handleUp, { signal });
    window.addEventListener('pointercancel', handleCancel, { signal });
  };

  return handlePointerDown;
}
