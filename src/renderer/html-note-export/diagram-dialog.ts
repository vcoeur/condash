import {
  copyDiagram,
  diagramAt,
  makeDiagramsFocusable,
} from '../html-note-modal-parts/diagram-copy';
import {
  fitDiagram,
  zoomAt,
  type Point,
  type Size,
  type Zoom,
} from '../html-note-modal-parts/zoom';
import { make } from './elements';

const WHEEL_SPEED = 0.0015;
const WHEEL_LINE_PIXELS = 33;
const BUTTON_FACTOR = 1.25;
const KEY_STEP = 60;

/**
 * Open a diagram of `page` over the whole window on a click or a key press. The
 * wheel, the buttons and two fingers zoom; dragging and the arrow keys move.
 *
 * @param root where the dialog goes
 */
export function openDiagramsFrom(page: HTMLElement, root: ShadowRoot): void {
  let zoom: Zoom = { scale: 1, x: 0, y: 0 };
  let size: Size = { width: 1, height: 1 };

  const title = make('h2');
  const host = make('div');
  const canvas = make('div', { className: 'canvas' }, host);
  const stage = make('div', { className: 'stage' }, canvas);
  const button = (label: string, text: string, onclick: () => void) =>
    make('button', { type: 'button', title: label, ariaLabel: label, onclick }, text);
  const dialog = make(
    'dialog',
    { className: 'diagram' },
    make(
      'div',
      { className: 'head' },
      title,
      button('Zoom out', '\u2212', () => zoomFromCentre(1 / BUTTON_FACTOR)),
      button('Zoom in', '+', () => zoomFromCentre(BUTTON_FACTOR)),
      button('Fit the window', 'Fit', () => fit()),
      button('Close', '\u00d7', () => dialog.close()),
    ),
    stage,
  );
  root.append(dialog);
  const drawing = host.attachShadow({ mode: 'open' });

  const show = (next: Zoom): void => {
    zoom = next;
    canvas.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
  };
  const stageSize = (): Size => ({ width: stage.clientWidth, height: stage.clientHeight });
  const fit = (): void => show(fitDiagram(size, stageSize()));
  const zoomFromCentre = (factor: number): void => {
    const { width, height } = stageSize();
    show(zoomAt(zoom, factor, { x: width / 2, y: height / 2 }));
  };
  const moveBy = (x: number, y: number): void => show({ ...zoom, x: zoom.x + x, y: zoom.y + y });
  const pointIn = ({ clientX, clientY }: MouseEvent): Point => {
    const box = stage.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  };

  const open = (diagram: SVGSVGElement): void => {
    const { width, height } = diagram.getBoundingClientRect();
    const caption = diagram.closest('figure')?.querySelector('figcaption')?.textContent?.trim();
    title.textContent = caption || diagram.getAttribute('aria-label') || document.title;
    dialog.ariaLabel = `Diagram: ${title.textContent}`;
    // The rules of the page do not reach into the dialog.
    const styles = [...document.head.querySelectorAll('style')].map((style) =>
      style.cloneNode(true),
    );
    drawing.replaceChildren(...styles, copyDiagram(diagram, page));
    size = { width, height };
    dialog.showModal();
    fit();
  };

  makeDiagramsFocusable(page);
  page.addEventListener('click', ({ target }) => {
    if (!(target instanceof Element) || target.closest('a')) return;
    const diagram = diagramAt(target);
    if (diagram) open(diagram);
  });
  page.addEventListener('keydown', (event) => {
    const { target, key } = event;
    if (!(target instanceof Element) || (key !== 'Enter' && key !== ' ')) return;
    const diagram = diagramAt(target);
    if (diagram !== target) return;
    event.preventDefault();
    open(diagram as SVGSVGElement);
  });

  // A link in the drawing would leave the page behind the dialog.
  drawing.addEventListener('click', (event) => event.preventDefault());
  dialog.addEventListener('close', () => drawing.replaceChildren());
  dialog.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const actions: Record<string, () => void> = {
      '+': () => zoomFromCentre(BUTTON_FACTOR),
      '=': () => zoomFromCentre(BUTTON_FACTOR),
      '-': () => zoomFromCentre(1 / BUTTON_FACTOR),
      '0': fit,
      ArrowLeft: () => moveBy(KEY_STEP, 0),
      ArrowRight: () => moveBy(-KEY_STEP, 0),
      ArrowUp: () => moveBy(0, KEY_STEP),
      ArrowDown: () => moveBy(0, -KEY_STEP),
    };
    if (!Object.hasOwn(actions, event.key)) return;
    event.preventDefault();
    actions[event.key]();
  });
  stage.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PIXELS : 1;
      show(zoomAt(zoom, Math.exp(-event.deltaY * pixels * WHEEL_SPEED), pointIn(event)));
    },
    { passive: false },
  );
  dragWith(stage, pointIn, (from, to) => {
    const moved = {
      ...zoom,
      x: zoom.x + to.centre.x - from.centre.x,
      y: zoom.y + to.centre.y - from.centre.y,
    };
    show(zoomAt(moved, to.spread / from.spread, to.centre));
  });
  window.addEventListener('resize', () => {
    if (dialog.open) fit();
  });
  // The other drawing of a Mermaid diagram takes over in the page.
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => dialog.close());
}

/** Where the fingers are: their middle, and how far apart the first two are. */
interface Grip {
  centre: Point;
  spread: number;
}

/** Follow a mouse button, a pen, or one or two fingers. */
function dragWith(
  stage: HTMLElement,
  pointIn: (event: PointerEvent) => Point,
  onMove: (from: Grip, to: Grip) => void,
): void {
  const pointers = new Map<number, Point>();
  const grip = (): Grip => {
    const [first, second = first] = pointers.values();
    return {
      centre: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
      spread: Math.hypot(first.x - second.x, first.y - second.y) || 1,
    };
  };
  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointers.size === 2) return;
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, pointIn(event));
  });
  stage.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId)) return;
    const from = grip();
    pointers.set(event.pointerId, pointIn(event));
    onMove(from, grip());
  });
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    stage.addEventListener(end, ({ pointerId }) => pointers.delete(pointerId));
  }
}
