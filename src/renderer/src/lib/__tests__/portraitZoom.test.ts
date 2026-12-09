import { describe, expect, it } from 'vitest';

import { leanAt } from '../portraitLean';
import {
  WHOLE,
  canZoom,
  dragged,
  fitted,
  stepZoom,
  toggledAt,
  within,
  zoomedAt
} from '../portraitZoom';

/* A square portrait in a wide box: fitted, it is 400 by 400 with bands left and right. */
const BOX = { width: 800, height: 400 };
const PICTURE = fitted({ width: 1024, height: 1024 }, BOX);
const MOST = 8;

describe('the portrait zoom', () => {
  it('fits the whole picture in the box', () => {
    expect(PICTURE).toEqual({ width: 400, height: 400 });
  });

  it('keeps the point under the pointer still', () => {
    // Down is the axis a 2× picture (800 tall in 400) can move on; across it fills the box exactly.
    const at = { x: 0, y: -100 };
    const next = zoomedAt(WHOLE, at, 2, MOST, BOX, PICTURE);
    // The picture point under `at` was (0, -100) from its centre; at twice it is drawn at centre + 2 × that.
    expect(next.scale).toBe(2);
    expect(next.x).toBe(0);
    expect(next.y + 2 * -100).toBeCloseTo(at.y);
  });

  it('stops at whole and at its closest, handing back the same view', () => {
    expect(zoomedAt(WHOLE, { x: 0, y: 0 }, 0.5, MOST, BOX, PICTURE)).toBe(WHOLE);
    const closest = { scale: MOST, x: 0, y: 0 };
    expect(zoomedAt(closest, { x: 0, y: 0 }, 2, MOST, BOX, PICTURE)).toBe(closest);
    expect(canZoom(WHOLE, -1, MOST)).toBe(false);
    expect(canZoom(closest, 1, MOST)).toBe(false);
  });

  it('keeps the picture covering the box on an axis it fills, centred on one it does not', () => {
    // At 1.5 the picture is 600 by 600: narrower than the box across, taller than it down.
    expect(within({ scale: 1.5, x: 300, y: 300 }, BOX, PICTURE)).toEqual({
      scale: 1.5,
      x: 0,
      y: 100
    });
  });

  it('follows a drag from where it began', () => {
    const start = { scale: 4, x: 0, y: 0 };
    expect(dragged(start, 30, -20, BOX, PICTURE)).toEqual({ scale: 4, x: 30, y: -20 });
    // 1600 wide in 800 reaches 400 each way.
    expect(dragged(start, 900, 0, BOX, PICTURE).x).toBe(400);
  });

  it('goes to the face on a double click and back to whole on the next', () => {
    const near = toggledAt(WHOLE, { x: 0, y: -120 }, 3, BOX, PICTURE);
    expect(near.scale).toBe(3);
    expect(toggledAt(near, { x: 0, y: 0 }, 3, BOX, PICTURE)).toBe(WHOLE);
  });

  it('steps in and back out to the same scale', () => {
    const inOnce = zoomedAt(WHOLE, { x: 0, y: 0 }, stepZoom(1, 25), MOST, BOX, PICTURE);
    expect(inOnce.scale).toBeCloseTo(1.25);
    expect(
      zoomedAt(inOnce, { x: 0, y: 0 }, stepZoom(-1, 25), MOST, BOX, PICTURE).scale
    ).toBeCloseTo(1);
  });
});

describe('the portrait lean', () => {
  it('stays flat at the centre and tips the side under the pointer away at the edge', () => {
    expect(leanAt({ x: 0, y: 0 }, BOX, 7)).toEqual({ x: 0, y: 0, glare: { x: 50, y: 50 } });
    // Top right: rotateX positive tips the top away, rotateY positive the right side.
    expect(leanAt({ x: 400, y: -200 }, BOX, 7)).toEqual({ x: 7, y: 7, glare: { x: 100, y: 0 } });
    // Past the edge it leans no further.
    expect(leanAt({ x: -4000, y: 0 }, BOX, 7).y).toBe(-7);
  });
});
