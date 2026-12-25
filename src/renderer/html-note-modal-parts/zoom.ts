/** Geometry of the full-screen diagram: where it sits in its stage, and how large. */

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** The top left corner of the diagram, in stage pixels, and its scale. */
export interface Zoom extends Point {
  scale: number;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 20;
const FIT_MARGIN = 24;

/** The whole diagram, centred and as large as the stage allows. */
export function fitDiagram(diagram: Size, stage: Size): Zoom {
  const scale = clampScale(
    Math.min(
      (stage.width - 2 * FIT_MARGIN) / diagram.width,
      (stage.height - 2 * FIT_MARGIN) / diagram.height,
    ),
  );
  return {
    scale,
    x: (stage.width - diagram.width * scale) / 2,
    y: (stage.height - diagram.height * scale) / 2,
  };
}

/** Change the scale while the part of the diagram under `pointer` stays there. */
export function zoomAt(zoom: Zoom, factor: number, pointer: Point): Zoom {
  const scale = clampScale(zoom.scale * factor);
  const growth = scale / zoom.scale;
  return {
    scale,
    x: pointer.x - (pointer.x - zoom.x) * growth,
    y: pointer.y - (pointer.y - zoom.y) * growth,
  };
}

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}
