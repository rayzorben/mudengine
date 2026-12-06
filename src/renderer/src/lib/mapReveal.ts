/**
 * The exit compass zoomed out (user, 2026-12-06, the "landmarks first"
 * mockup): furthest out the map draws no room tiles, only each area's paths
 * as a ribbon in its hue, and zooming in brings the tiles back a few at a
 * time, the rooms a player looks for first, until every room has one. Pure;
 * the pictures read it. See `mudengine-ui` › `parts/map.md`, *The exit
 * compass*.
 */
import { textHash } from '@shared/hash';
import type { MapNode } from '@shared/map';

import { TILE } from './compass';

const share = (value: number): number => Math.max(0, Math.min(1, value));
const between = (from: number, to: number, at: number): number => from + (to - from) * at;

/**
 * How far in the tiles have come at this zoom: 0 at `shape` pixels a room and
 * below, where none is drawn, 1 from `every` pixels up, where each room has
 * one.
 */
export function revealAt(perRoom: number, shape: number, every: number): number {
  if (!Number.isFinite(perRoom) || perRoom >= every) return 1;
  if (perRoom <= shape) return 0;
  return (perRoom - shape) / (every - shape);
}

/**
 * The reveal at which each kind of room gets its tile (the tuning's
 * `mapReveal*`, handed in so this stays pure). A room between two others
 * comes in last, from `between` over `betweenSteps` equal steps up to 1, so a
 * corridor fills a few rooms at a time.
 */
export interface RevealTiers {
  fork: number;
  deadEnd: number;
  lair: number;
  between: number;
  betweenSteps: number;
}

/** The first rooms in: at any reveal above none. */
const FIRST = 0;

/** A room as the reveal reads it. */
export type RevealRoom = Pick<MapNode, 'id' | 'kind' | 'exits' | 'away' | 'boss'>;

/**
 * The reveal from which this room is drawn. A boss, a shop, a way off the
 * plane and a meeting of four ways or more are first, then a fork, a dead
 * end and a lair, then the rooms between, each by its own id so it does not
 * come and go as the map around it is fetched.
 */
export function comesInAt(node: RevealRoom, tiers: RevealTiers): number {
  if (node.boss !== undefined || (node.away?.length ?? 0) > 0) return FIRST;
  const ways = byWays(node.exits.length, tiers);
  switch (node.kind) {
    case 'here':
    case 'shop':
    case 'bank':
    case 'stairs':
      return FIRST;
    case 'lair':
      return Math.min(tiers.lair, ways);
    case 'room': {
      const steps = Math.max(1, Math.round(tiers.betweenSteps));
      const step = textHash(node.id) % steps;
      return Math.min(ways, between(tiers.between, 1, step / steps));
    }
    default: {
      const never: never = node.kind;
      return never;
    }
  }
}

/** What a room's ways out alone make it: a meeting, a fork, a dead end, or nothing yet. */
function byWays(ways: number, tiers: RevealTiers): number {
  if (ways >= 4) return FIRST;
  if (ways === 3) return tiers.fork;
  if (ways <= 1) return tiers.deadEnd;
  return 1;
}

/** Whether a room that nothing else keeps has its tile at this reveal. */
export function revealed(node: RevealRoom, reveal: number, tiers: RevealTiers): boolean {
  return reveal >= 1 || (reveal > 0 && comesInAt(node, tiers) <= reveal);
}

/**
 * Sizes in map units, rooms 10 apart: a tile among the first to come in is
 * nearly a cell across, since it stands for the rooms round it, and narrows
 * to the ordinary tile as the rest arrive. The ribbon is nearly a cell wide
 * with no tiles on it; under the first tiles it is `under`, narrower than
 * they are so each stands out of it, and it thins to `thin` as the rest
 * arrive.
 */
const FIRST_TILE = 9;
const RIBBON = { wide: 9.5, under: 5, thin: 2.6, bright: 0.8, dim: 0.4 } as const;

/** A room tile's side at this reveal. */
export function tileSideAt(reveal: number): number {
  return between(FIRST_TILE, TILE.side, share(reveal));
}

/** The area ribbon's width and opacity at this reveal. */
export function ribbonAt(reveal: number): { width: number; opacity: number } {
  const at = share(reveal);
  return {
    width: at === 0 ? RIBBON.wide : between(RIBBON.under, RIBBON.thin, at),
    opacity: between(RIBBON.bright, RIBBON.dim, at)
  };
}
