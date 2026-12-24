import { describe, expect, it } from 'vitest';

import { framesOf, wholeView } from '../routeFrames';
import { viewBoxFor } from '../mapView';
import type { WayPoint } from '../routeSheet';
import type { RouteStep } from '@shared/world';

const step = (from: number, over: Partial<RouteStep> = {}): RouteStep => ({
  from: `1/${from}`,
  to: `1/${from + 1}`,
  direction: 'e',
  command: 'e',
  name: `Room ${from + 1}`,
  requirement: null,
  dark: false,
  ...over
});

/** A way straight east, a cell a step. */
const steps = Array.from({ length: 50 }, (_, at) => step(at));
const way: WayPoint[] = Array.from({ length: 51 }, (_, at) => ({ x: at * 10, y: 0, step: at }));
const bounds = { least: 12, most: 40 };
/** 20 rooms wide at 12 px. */
const box = { width: 264, height: 120 };

describe('the pages of a whole way', () => {
  it('runs from the first room to the last, each page starting where the last one ended', () => {
    const frames = framesOf(way, steps, box, bounds);
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.flatMap((frame) => frame.steps)).toEqual(steps);
    expect(frames[0]?.rooms[0]).toBe('1/0');
    expect(frames.at(-1)?.rooms.at(-1)).toBe('1/50');
    for (const [at, frame] of frames.slice(1).entries()) {
      expect(frame.rooms[0]).toBe(frames[at]?.rooms.at(-1));
    }
  });

  it('keeps every room of a page in view, at the least size or larger', () => {
    for (const frame of framesOf(way, steps, box, bounds)) {
      expect(frame.view.perRoom).toBeGreaterThanOrEqual(bounds.least);
      const seen = viewBoxFor(frame.view, box, { x: 0, y: 0 });
      const first = way[frame.start]!;
      const last = way[frame.start + frame.steps.length]!;
      expect(first.x).toBeGreaterThan(seen.x);
      expect(last.x).toBeLessThan(seen.x + seen.width);
    }
  });

  it('takes fewer pages in a larger box, and one where all of it fits', () => {
    const wider = framesOf(way, steps, { width: 420, height: 120 }, bounds);
    expect(wider.length).toBeLessThan(framesOf(way, steps, box, bounds).length);
    expect(framesOf(way, steps, { width: 900, height: 300 }, bounds)).toHaveLength(1);
  });

  it('passes a step too long for any page, and names it between the two', () => {
    const portal = step(1, { direction: 'portal', command: 'go vortex' });
    const frames = framesOf(
      [
        { x: 0, y: 0, step: 0 },
        { x: 10, y: 0, step: 1 },
        { x: 5000, y: 0, step: 2 },
        { x: 5010, y: 0, step: 3 }
      ],
      [step(0), portal, step(2)],
      box,
      bounds
    );
    expect(frames.map((frame) => frame.jump)).toEqual([portal, null]);
    expect(frames.map((frame) => frame.entry)).toEqual([null, portal]);
    expect(frames.map((frame) => frame.start)).toEqual([0, 2]);
  });

  it('goes on past a line cut at the edge of a map without an empty page', () => {
    const cut = [
      { x: 0, y: 0, step: 0 },
      { x: 10, y: 0, step: 1 },
      { x: 20, y: 0, step: 2 },
      { x: 5000, y: 0, step: 2 },
      { x: 5010, y: 0, step: 3 }
    ];
    const frames = framesOf(cut, steps.slice(0, 3), box, bounds);
    expect(frames.map((frame) => [frame.start, frame.steps.length, frame.jump])).toEqual([
      [0, 2, null],
      [3, 1, null]
    ]);
  });

  it('answers nothing before the box is measured', () => {
    expect(framesOf(way, steps, { width: 0, height: 0 }, bounds)).toEqual([]);
    expect(wholeView(way, { width: 0, height: 0 }, bounds.most)).toBeNull();
  });

  it('shows the whole way at once, smaller than a page would', () => {
    const view = wholeView(way, box, bounds.most)!;
    expect(view.perRoom).toBeLessThan(bounds.least);
    const seen = viewBoxFor(view, box, { x: 0, y: 0 });
    expect(seen.x).toBeLessThan(0);
    expect(seen.x + seen.width).toBeGreaterThan(500);
  });
});
