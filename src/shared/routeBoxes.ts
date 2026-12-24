/**
 * A route cut into the boxes the route panel's map reads left to right (Ray,
 * 2026-12-24). A box is a part of the way the map draws together: one region,
 * or several floors joined by ways up and down. A portal, a typed exit or a
 * step onto a map that cannot be joined starts the next box, even back into a
 * region an earlier box holds, so the boxes stay in the order walked. How
 * large they are drawn, and which are cut to fit, is the renderer's
 * (`lib/routeBoxes.ts`). See `mudengine-ui` › `parts/map.md` › *The route
 * panel's map*.
 */
import type { LocalMap, MapWindow } from './map';
import { drawnBy, drawsStep, piecesOf, type PageMaps } from './routeLegs';
import type { RoomId, Route, RouteStep } from './world';

/** A flat run of the way on one floor. */
export interface BoxRun {
  /** How many steps into the route its first room is. */
  from: number;
  rooms: RoomId[];
}

/** One plane of a box. */
export interface BoxFloor {
  /** The rooms the way walks, and up to `margin` cells past them. */
  map: LocalMap;
  /** The cells the way itself spans, inside the map. */
  walked: MapWindow;
  /** Floors above (+) or below (−) the box's first. */
  level: number;
  /** In walking order. */
  runs: BoxRun[];
}

export interface RouteBox {
  /** The step that came into this box; null on the first, and where the line carries straight on. */
  entry: RouteStep | null;
  /** In the order first walked. */
  floors: BoxFloor[];
}

/** The cells `rooms` span on a map; null where it places none of them. */
export function spanOf(map: LocalMap, rooms: ReadonlySet<RoomId>): MapWindow | null {
  let span: MapWindow | null = null;
  for (const { id, gx, gy } of map.cells) {
    if (!rooms.has(id)) continue;
    span =
      span === null
        ? { minX: gx, maxX: gx, minY: gy, maxY: gy }
        : {
            minX: Math.min(span.minX, gx),
            maxX: Math.max(span.maxX, gx),
            minY: Math.min(span.minY, gy),
            maxY: Math.max(span.maxY, gy)
          };
  }
  return span;
}

interface Floor {
  centre: RoomId;
  level: number;
  runs: BoxRun[];
}

/**
 * The boxes of a way, in walking order, its first room to its last. A way a
 * gate keeps the character off (`Route.closed`, blocked with its steps) is
 * cut too; none for a refusal, which has no steps.
 */
export function routeBoxes(route: Route, from: RoomId, maps: PageMaps, margin: number): RouteBox[] {
  if (route.steps.length === 0) return [];
  const drawn = drawnBy((centre) => maps.placed(centre));
  const pieces = piecesOf({ ...route, blocked: false }, from, drawn, true);
  const boxes: Array<{ entry: RouteStep | null; floors: Floor[] }> = [];
  let step = 0;
  /** The floor the way is on. */
  let on: Floor | undefined;
  for (const [index, piece] of pieces.entries()) {
    const entry = index === 0 ? null : pieces[index - 1]!.jump;
    if (entry !== null) step += 1;
    const box = boxes.at(-1);
    const climb = entry?.direction === 'u' ? 1 : entry?.direction === 'd' ? -1 : 0;
    // Stairs may come back to any floor of the box; anything else stays on the floor it is on or leaves.
    const near = climb === 0 ? (on === undefined ? [] : [on]) : (box?.floors ?? []);
    let floor = near.find(({ centre }) => {
      const map = drawn(centre);
      return map.placed.has(piece.rooms[0]!) && piece.steps.every((each) => drawsStep(map, each));
    });
    if (floor === undefined) {
      const stairs = box !== undefined && climb !== 0;
      floor = { centre: piece.centre, level: stairs ? on!.level + climb : 0, runs: [] };
      if (stairs) box.floors.push(floor);
      else boxes.push({ entry, floors: [floor] });
    }
    on = floor;
    floor.runs.push({ from: step, rooms: piece.rooms });
    step += piece.steps.length;
  }
  return boxes.map(({ entry, floors }) => ({
    entry,
    floors: floors.map((floor) => around(floor, maps, drawn(floor.centre).map, margin))
  }));
}

/** A floor with its map: the cells the way spans and `margin` more each way, decorated. */
function around(floor: Floor, maps: PageMaps, placed: LocalMap, margin: number): BoxFloor {
  const rooms = new Set(floor.runs.flatMap((run) => run.rooms));
  const walked = spanOf(placed, rooms) ?? { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  const window = {
    minX: walked.minX - margin,
    maxX: walked.maxX + margin,
    minY: walked.minY - margin,
    maxY: walked.maxY + margin
  };
  const { cells } = maps.window(floor.centre, window);
  return {
    map: { centre: null, cells, dropped: 0, placed: cells.length, extent: window },
    walked,
    level: floor.level,
    runs: floor.runs
  };
}
