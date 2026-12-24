/**
 * The pages of a way drawn whole on one sheet (`wholeSheet`), for the route
 * panel. A page is a window on that one picture: it holds as much of the way
 * as its box shows with a room at `least` pixels, so a larger window gives
 * fewer pages, and the next page starts in the room the last one ended in.
 * See `mudengine-ui` › `parts/map.md` › *The route panel's map*.
 */
import { MAP_CELL } from '@shared/map';
import { isJump, type RouteLeg } from '@shared/routeLegs';
import type { RouteStep } from '@shared/world';
import { measured, type Box, type MapView } from './mapView';
import type { Area, WayPoint } from './routeSheet';

/** One page: the part of the way it holds, as the pager reads it, and the view that shows it. */
export interface RouteFrame extends RouteLeg {
  /** The point of the way it starts on: its own for every page, where a step count is not. */
  start: number;
  view: MapView;
}

interface Bounds {
  /** The fewest pixels a room is drawn at before the way goes on to another page. */
  least: number;
  /** The most, so a page of a few rooms is not blown up. */
  most: number;
}

/** Room kept round the way on every side, in cells: a tile is drawn whole and its neighbour shows. */
const MARGIN = 1;

const NOWHERE: Area = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

const around = (area: Area, { x, y }: WayPoint): Area => ({
  left: Math.min(area.left, x),
  top: Math.min(area.top, y),
  right: Math.max(area.right, x),
  bottom: Math.max(area.bottom, y)
});

/** The pixels a room gets when `area` and its margin fill the box. */
const roomPixels = (area: Area, box: Box): number =>
  Math.min(
    box.width / ((area.right - area.left) / MAP_CELL + 2 * MARGIN),
    box.height / ((area.bottom - area.top) / MAP_CELL + 2 * MARGIN)
  );

function viewOf(area: Area, box: Box, most: number): MapView {
  return {
    perRoom: Math.min(most, roomPixels(area, box)),
    pan: { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 }
  };
}

/** The view that holds the whole way, however small its rooms; null before the box is measured. */
export function wholeView(way: readonly WayPoint[], box: Box, most: number): MapView | null {
  if (way.length === 0 || !measured(box)) return null;
  return viewOf(way.reduce(around, NOWHERE), box, most);
}

/** The way cut into pages, first to last; empty before the box is measured. */
export function framesOf(
  way: readonly WayPoint[],
  steps: readonly RouteStep[],
  box: Box,
  { least, most }: Bounds
): RouteFrame[] {
  if (way.length === 0 || !measured(box)) return [];
  const frames: RouteFrame[] = [];
  let start = 0;
  let entry: RouteStep | null = null;
  for (;;) {
    let end = start;
    let area = around(NOWHERE, way[start]!);
    while (end + 1 < way.length) {
      const wider = around(area, way[end + 1]!);
      if (roomPixels(wider, box) < least) break;
      area = wider;
      end += 1;
    }
    const last = end === way.length - 1;
    const from = way[start]!.step;
    const to = way[end]!.step;
    const next = steps[to];
    // A line cut at a map's edge has its room twice, at one step: no step is taken between them.
    const carried = !last && way[end + 1]!.step === to;
    // A jump is named between the pages. So is a step too long for any page, or it would never be passed.
    const jump =
      !last && !carried && next !== undefined && (end === start || isJump(next)) ? next : null;
    const walked = steps.slice(from, to);
    frames.push({
      start,
      rooms: [...walked.slice(0, 1).map((step) => step.from), ...walked.map((step) => step.to)],
      steps: walked,
      jump,
      entry,
      view: viewOf(area, box, most)
    });
    if (last) return frames;
    entry = jump;
    start = jump === null && !carried ? end : end + 1;
  }
}
