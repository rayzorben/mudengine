/**
 * The exit compass's geometry, pure (`mudengine-ui` › `parts/map.md`, *The
 * exit compass*): each room a tile with a ray for every way out, and what
 * stands on a room — its place, its ways up, down and through a teleport —
 * set in a corner with no exit, so nothing drawn covers a way out (user,
 * 2026-12-06). Map units: rooms are `MAP_CELL` (10) apart.
 */
import { MAP_CELL, STEP, type MapAway, type MapDrawing, type MapNode } from '@shared/map';
import type { Direction, RequirementKind, ShopKind } from '@shared/world';
import { round } from './mapPicture';

/** The plane's eight directions round the compass, each the layout's own step (`STEP`). */
const ROUND: readonly Direction[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
export const COMPASS: ReadonlyArray<{ dir: Direction; dx: number; dy: number }> = ROUND.flatMap(
  (dir) => {
    const step = STEP[dir];
    return step === null ? [] : [{ dir, dx: step.dx, dy: step.dy }];
  }
);

export type Corner = 'ne' | 'nw' | 'se' | 'sw';
const CORNERS: readonly Corner[] = ['ne', 'nw', 'se', 'sw'];

/**
 * Sizes in map units: a room's tile, the one stood in, a corner's badge and
 * how far out it sits. Two rooms side by side are 10 apart, so one's `ne`
 * badge and the other's `nw` sit 3.1 apart, past the 3.0 a badge is across.
 */
export const TILE = { side: 5, here: 6.2, badge: 3, out: 3.45 } as const;

/** Which way one room lies from another on the grid, or null when they are not neighbours. */
export function directionTo(from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = Math.sign(Math.round((to.x - from.x) / MAP_CELL));
  const dy = Math.sign(Math.round((to.y - from.y) / MAP_CELL));
  return COMPASS.find((step) => step.dx === dx && step.dy === dy)?.dir ?? null;
}

/**
 * Per room, what stands in each of its drawn corridors: the ray for that way
 * out wears the obstacle's hue, the same door the chip on the corridor names.
 */
export function blockedWays(drawing: MapDrawing): Map<string, Map<Direction, RequirementKind>> {
  const at = new Map(drawing.nodes.map((node) => [node.id, node]));
  const ways = new Map<string, Map<Direction, RequirementKind>>();
  const note = (from: MapNode | undefined, to: MapNode | undefined, kind: RequirementKind) => {
    if (from === undefined || to === undefined) return;
    const dir = directionTo(from, to);
    if (dir === null) return;
    const own = ways.get(from.id) ?? new Map<Direction, RequirementKind>();
    own.set(dir, kind);
    ways.set(from.id, own);
  };
  for (const link of drawing.links) {
    if (link.obstacle === undefined) continue;
    note(at.get(link.from), at.get(link.to), link.obstacle.kind);
    note(at.get(link.to), at.get(link.from), link.obstacle.kind);
  }
  return ways;
}

/** One thing set in a corner of a room, and the corner it was given. */
export interface Placed<T> {
  item: T;
  corner: Corner;
}

/**
 * Gives each item a corner of the room, preferring corners with no exit: a
 * way up takes a top corner, a way down a bottom one, anything else the first
 * free. With every corner taken by an exit, the preferred corner is shared,
 * which is the one case a badge sits on a diagonal ray.
 */
export function cornersFor<T>(
  exits: readonly Direction[],
  items: readonly T[],
  prefer: (item: T) => readonly Corner[]
): Placed<T>[] {
  const free = CORNERS.filter((corner) => !exits.includes(corner));
  return items.map((item) => {
    const wanted = prefer(item);
    const pick = free.find((corner) => wanted.includes(corner)) ?? free[0] ?? wanted[0] ?? 'ne';
    const index = free.indexOf(pick);
    if (index !== -1) free.splice(index, 1);
    return { item, corner: pick };
  });
}

/** The corners a way off the plane would rather sit in. */
export function awayCorners(away: MapAway): readonly Corner[] {
  switch (away.kind) {
    case 'up':
      return ['ne', 'nw'];
    case 'down':
      return ['se', 'sw'];
    case 'teleport':
      return ['nw', 'sw', 'ne', 'se'];
    default: {
      const never: never = away.kind;
      return never;
    }
  }
}

/** Where a corner's badge sits, from the room's centre. */
export function cornerAt(node: { x: number; y: number }, corner: Corner, out: number = TILE.out) {
  const step = COMPASS.find((entry) => entry.dir === corner)!;
  return { x: node.x + step.dx * out, y: node.y + step.dy * out };
}

/** The glyph a room's corner badge wears for what kind of place it is. */
export type PlaceGlyph = 'lair' | 'shop' | 'bank' | 'temple' | 'tavern' | 'trainer' | 'inn';

/** What a room is, as a corner badge, or null for a room with nothing to badge. */
export function placeOf(node: Pick<MapNode, 'kind' | 'place'>): PlaceGlyph | null {
  switch (node.kind) {
    case 'lair':
      return 'lair';
    case 'bank':
      return 'bank';
    case 'shop':
      return node.place === undefined ? 'shop' : shopGlyph(node.place);
    case 'here':
    case 'stairs':
    case 'room':
      return null;
    default: {
      const never: never = node.kind;
      return never;
    }
  }
}

/**
 * An arrowhead centred on a point, pointing along `angle` (radians): the way
 * the character last moved, in its tile, and the edge mark's pointer.
 */
export function headingPoints(at: { x: number; y: number }, angle: number, size: number): string {
  const point = (along: number, across: number): string => {
    const x = at.x + Math.cos(angle) * along - Math.sin(angle) * across;
    const y = at.y + Math.sin(angle) * along + Math.cos(angle) * across;
    return `${round(x)},${round(y)}`;
  };
  return [
    point(size, 0),
    point(-size * 0.7, size * 0.65),
    point(-size * 0.35, 0),
    point(-size * 0.7, -size * 0.65)
  ].join(' ');
}

function shopGlyph(place: ShopKind): PlaceGlyph {
  switch (place) {
    case 'shop':
    case 'bank':
    case 'temple':
    case 'tavern':
    case 'trainer':
    case 'inn':
      return place;
    default: {
      const never: never = place;
      return never;
    }
  }
}
