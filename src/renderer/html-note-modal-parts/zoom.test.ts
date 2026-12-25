import { describe, expect, it } from 'vitest';
import { fitDiagram, zoomAt } from './zoom';

describe('fitDiagram', () => {
  it('centres the diagram on the side that has room left', () => {
    expect(fitDiagram({ width: 1000, height: 200 }, { width: 548, height: 448 })).toEqual({
      scale: 0.5,
      x: 24,
      y: 174,
    });
  });

  it('enlarges a small diagram', () => {
    expect(fitDiagram({ width: 100, height: 100 }, { width: 448, height: 448 }).scale).toBe(4);
  });

  it('keeps a usable scale in a stage without room', () => {
    expect(fitDiagram({ width: 100, height: 100 }, { width: 0, height: 0 }).scale).toBe(0.1);
  });
});

describe('zoomAt', () => {
  const zoom = { scale: 1, x: 40, y: 20 };

  it('keeps the point under the pointer in place', () => {
    const pointer = { x: 140, y: 70 };
    const zoomed = zoomAt(zoom, 2, pointer);
    expect((pointer.x - zoomed.x) / zoomed.scale).toBe((pointer.x - zoom.x) / zoom.scale);
    expect((pointer.y - zoomed.y) / zoomed.scale).toBe((pointer.y - zoom.y) / zoom.scale);
  });

  it('stops at the largest scale without drifting', () => {
    const largest = zoomAt(zoom, 1000, { x: 0, y: 0 });
    expect(largest.scale).toBe(20);
    expect(zoomAt(largest, 2, { x: 300, y: 300 })).toEqual(largest);
  });
});
