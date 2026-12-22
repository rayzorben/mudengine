/*
 * The loop builder's way on the map, as thin strokes along the corridors it
 * walks, each oriented the way it is walked and tagged with its leg. A
 * corridor the way walks both ways is drawn as two lanes, one each side, so
 * a lap that comes home over the way out no longer reads as a route (Ray,
 * 2026-12-22). Pure, for `mapPicture.ts`'s reason: the suite has no DOM.
 * See `mudengine-ui` › `parts/map.md`.
 */
import { corridorBetween, corridorsOf, type MapDrawing } from '@shared/map';
import type { RoomId } from '@shared/world';

/** The builder's marks in map units, where a room is a 5-unit tile on a 10-unit grid. */
export const BUILDER_MARKS = {
  /** How far a lane sits from the corridor's middle. */
  lane: 0.8,
  /** The pin's radius, on the tile's top-right corner. */
  pin: 1.9,
  /** The "you" dot's radius, on the tile's bottom-left corner. */
  you: 0.9,
  /** How far a corner mark sits from the room's centre, each way. */
  corner: 2.5,
  /** How far outside the start's pin the ring of a closed loop sits. */
  ring: 0.7,
  /** The radius of a stop option's dot, in a row left of the pin. */
  flag: 0.75
} as const;

export interface WayStroke {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Which leg of the plan it belongs to, from 0. */
  leg: number;
  /** Which side of the corridor it is drawn on: 0 alone, 1 when the corridor is walked both ways. */
  lane: 0 | 1;
}

/**
 * The strokes for `legs` (each leg's rooms, its first included) on `drawing`.
 * A step the map draws no corridor for is left out rather than drawn as a
 * line through rooms that are not joined (`trailOf`'s rule).
 */
export function builderWay(
  drawing: MapDrawing,
  legs: readonly (readonly RoomId[])[],
  lane: number = BUILDER_MARKS.lane
): WayStroke[] {
  const corridors = corridorsOf(drawing);
  const walked = new Set<string>();
  for (const rooms of legs) {
    for (let at = 1; at < rooms.length; at += 1) walked.add(`${rooms[at - 1]}>${rooms[at]}`);
  }
  const strokes: WayStroke[] = [];
  legs.forEach((rooms, leg) => {
    for (let at = 1; at < rooms.length; at += 1) {
      const from = rooms[at - 1]!;
      const to = rooms[at]!;
      const link = corridorBetween(corridors, from, to);
      if (link === undefined) continue;
      const forward = link.from === from;
      const x1 = forward ? link.x1 : link.x2;
      const y1 = forward ? link.y1 : link.y2;
      const x2 = forward ? link.x2 : link.x1;
      const y2 = forward ? link.y2 : link.y1;
      const both = walked.has(`${to}>${from}`);
      const length = Math.hypot(x2 - x1, y2 - y1);
      // To the right of travel (y runs down), so the way out and the way home land on opposite sides.
      const shift = both && length > 0 ? lane / length : 0;
      const nx = -(y2 - y1) * shift;
      const ny = (x2 - x1) * shift;
      strokes.push({
        x1: x1 + nx,
        y1: y1 + ny,
        x2: x2 + nx,
        y2: y2 + ny,
        leg,
        lane: both ? 1 : 0
      });
    }
  });
  return strokes;
}
