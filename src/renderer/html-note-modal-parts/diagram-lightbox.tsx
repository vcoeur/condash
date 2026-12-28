import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Button } from '../actions';
import { Modal } from '../modal';
import { OutsideBanner } from '../outside-banner';
import { fitDiagram, zoomAt, type Point } from './zoom';

const WHEEL_SPEED = 0.0015;
const WHEEL_LINE_PIXELS = 33;
const BUTTON_FACTOR = 1.25;

export interface LightboxDiagram {
  title: string;
  /** The drawing with what its rules need around it; see `copyDiagram`. */
  content: Element;
  styles: HTMLStyleElement[];
  width: number;
  height: number;
}

/**
 * A diagram of a note over the whole window: the wheel zooms at the pointer,
 * dragging moves it. Portalled to `document.body`, since the animation of the
 * note's window would otherwise hold it inside that window.
 */
export function DiagramLightbox(props: {
  diagram: LightboxDiagram;
  /** The note is outside the conception: say so here too, over its window. */
  isOutside: boolean;
  onClose: () => void;
}) {
  let stage!: HTMLDivElement;
  let host!: HTMLDivElement;
  let dragFrom: Point | null = null;
  const [zoom, setZoom] = createSignal({ scale: 1, x: 0, y: 0 });

  const fit = (): void => {
    setZoom(fitDiagram(props.diagram, { width: stage.clientWidth, height: stage.clientHeight }));
  };
  const zoomFromCentre = (factor: number): void => {
    setZoom(zoomAt(zoom(), factor, { x: stage.clientWidth / 2, y: stage.clientHeight / 2 }));
  };

  const handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const box = stage.getBoundingClientRect();
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PIXELS : 1;
    const factor = Math.exp(-event.deltaY * pixels * WHEEL_SPEED);
    setZoom(zoomAt(zoom(), factor, { x: event.clientX - box.left, y: event.clientY - box.top }));
  };

  const startDrag = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    stage.setPointerCapture(event.pointerId);
    dragFrom = { x: event.clientX - zoom().x, y: event.clientY - zoom().y };
  };
  const drag = (event: PointerEvent): void => {
    if (!dragFrom) return;
    setZoom({ ...zoom(), x: event.clientX - dragFrom.x, y: event.clientY - dragFrom.y });
  };
  const endDrag = (): void => {
    dragFrom = null;
  };

  onMount(() => {
    const root = host.attachShadow({ mode: 'open' });
    createEffect(() => {
      const { styles, content } = props.diagram;
      root.replaceChildren(...styles.map((style) => style.cloneNode(true)), content);
    });
    // A link in the drawing must not take the app away.
    root.addEventListener('click', (event) => event.preventDefault());
    fit();
    // Not through JSX: the browser ignores preventDefault in a passive listener.
    stage.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('resize', fit);
  });
  onCleanup(() => window.removeEventListener('resize', fit));

  return (
    <Portal mount={document.body}>
      <Modal
        class="html-note-lightbox"
        backdropClass="html-note-lightbox-backdrop"
        ariaLabel={`Diagram: ${props.diagram.title}`}
        title={props.diagram.title}
        onClose={() => props.onClose()}
        headExtra={
          <>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => zoomFromCentre(1 / BUTTON_FACTOR)}
              title="Zoom out"
              aria-label="Zoom out"
            >
              −
            </Button>
            <Button
              variant="default"
              class="btn--modal-head"
              onClick={() => zoomFromCentre(BUTTON_FACTOR)}
              title="Zoom in"
              aria-label="Zoom in"
            >
              +
            </Button>
            <Button variant="default" onClick={fit} title="Fit the window">
              Fit
            </Button>
          </>
        }
      >
        <Show when={props.isOutside}>
          <OutsideBanner />
        </Show>
        <div
          ref={stage}
          class="html-note-tokens html-note-stage"
          onPointerDown={startDrag}
          onPointerMove={drag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <div
            class="html-note-canvas"
            style={{
              transform: `translate(${zoom().x}px, ${zoom().y}px) scale(${zoom().scale})`,
            }}
          >
            <div ref={host} />
          </div>
        </div>
      </Modal>
    </Portal>
  );
}
