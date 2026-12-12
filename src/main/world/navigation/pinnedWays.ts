/**
 * The ways walked one fixed way (`WorldRoom.pinnedWays`, format 96), as the
 * router's edges: the Great Pyramid's fourth floor, whose way in (12/2058 w,
 * spell 735) lets through only a character carrying the spell its way out
 * (12/2072 s, spell 733) casts and sends anybody else to a random room, so no
 * reading of its exits finds the way the server lets through (the user,
 * 2026-12-12). See `mudengine-world` › parts/routing.md › *A way walked one
 * fixed way*.
 *
 * Each way is one edge from its first room to its last, priced as its moves
 * and expanded back into them on the route. Every exit on it that carries a
 * requirement is taken only as part of it (`only`): those are the exits whose
 * order matters, and one taken alone is a shortcut to a random room. The
 * plain exits stay ways for anybody. A walk stopped inside the guarded stretch
 * plans the rest of the way from where it stands: an edge from each room the
 * way enters by a guarded exit and has not stood in before. A way whose moves
 * the realm's exits do not make is left out whole, and walls nothing.
 */
import type { RoomId, WorldExit, WorldRoom } from '../../../shared/world';
import type { PortalExit } from '../RoomIndex';

/** One move of a pinned way: the room it leaves, the exit taken and the room it reaches. */
export interface PinnedStep {
  readonly from: RoomId;
  readonly exit: WorldExit;
  readonly to: RoomId;
}

/** The rest of a pinned way from one of its rooms, as one edge. */
export interface PinnedEdge {
  /** The way's last room. */
  readonly to: RoomId;
  readonly steps: readonly PinnedStep[];
}

export interface PinnedRealm {
  /** The edges by the room they leave. */
  readonly from: ReadonlyMap<RoomId, readonly PinnedEdge[]>;
  /** The exits taken only as part of a pinned way. */
  readonly only: ReadonlySet<WorldExit>;
}

export const NO_PINNED_REALM: PinnedRealm = { from: new Map(), only: new Set() };

/** Whether an edge the router relaxed is a pinned way rather than one exit or portal. */
export function isPinned(edge: object): edge is PinnedEdge {
  return 'steps' in edge;
}

/** Every pinned way the realm's rooms name, where their exits make it. */
export function pinnedRealmOf(
  rooms: ReadonlyMap<RoomId, WorldRoom>,
  beyond: (exit: WorldExit) => RoomId
): PinnedRealm {
  const from = new Map<RoomId, PinnedEdge[]>();
  const only = new Set<WorldExit>();
  for (const [start, room] of rooms) {
    for (const moves of room.pinnedWays ?? []) {
      const steps = stepsOf(rooms, start, moves, beyond);
      if (steps === null) continue;
      const to = steps[steps.length - 1]!.to;
      const add = (at: number): void => {
        const edges = from.get(steps[at]!.from) ?? [];
        from.set(steps[at]!.from, [...edges, { to, steps: steps.slice(at) }]);
      };
      add(0);
      const stood = new Set<RoomId>([start]);
      steps.forEach((step, at) => {
        if (step.exit.requirement !== null) only.add(step.exit);
        const guarded = at > 0 && steps[at - 1]!.exit.requirement !== null;
        if (guarded && !stood.has(step.from)) add(at);
        stood.add(step.from);
      });
    }
  }
  return from.size === 0 ? NO_PINNED_REALM : { from, only };
}

/** The moves from `start` through the realm's exits, or null where one is not there. */
function stepsOf(
  rooms: ReadonlyMap<RoomId, WorldRoom>,
  start: RoomId,
  moves: readonly string[],
  beyond: (exit: WorldExit) => RoomId
): PinnedStep[] | null {
  const steps: PinnedStep[] = [];
  let at = start;
  for (const move of moves) {
    const exit = rooms.get(at)?.exits.find((each) => each.direction === move);
    if (exit === undefined) return null;
    const to = beyond(exit);
    if (!rooms.has(to)) return null;
    steps.push({ from: at, exit, to });
    at = to;
  }
  return steps.length === 0 ? null : steps;
}

/** What a search relaxes: an exit, a scripted way, or a pinned way. */
export type Edge = WorldExit | PortalExit | PinnedEdge;

/** One move of a found way as the route holds it, a pinned way's moves each their own. */
export interface Link {
  prev: RoomId;
  at: RoomId;
  exit: WorldExit | PortalExit;
}

/**
 * A found way's moves from the start, each pinned way's moves in its place:
 * the route, its blocks and its cost read these, since a pinned way's moves
 * come back through rooms and the search's tree is keyed by room.
 */
export function linksOf(
  cameFrom: ReadonlyMap<RoomId, { prev: RoomId; exit: Edge }>,
  to: RoomId
): Link[] {
  const links: Link[] = [];
  for (let at = to, by = cameFrom.get(at); by !== undefined; at = by.prev, by = cameFrom.get(at)) {
    const { prev, exit } = by;
    if (!isPinned(exit)) links.push({ prev, at, exit });
    else
      for (const step of [...exit.steps].reverse())
        links.push({ prev: step.from, at: step.to, exit: step.exit });
  }
  return links.reverse();
}

/**
 * A pinned way's price from where it starts: its moves, each as `price`
 * prices it with the guard on the way's own exits lifted. Null where any move
 * is no way, or crosses a room or edge the search is avoiding.
 *
 * **What spells are up is not judged along it** (the router's
 * `spellsUnjudged`): its own moves put up the spells its later moves ask after,
 * which no move's script lines say. The pyramid's way out casts `out archway
 * temp` and its way in sends anybody without it to a random room; judged on
 * what was up when the walk was planned, that way in was a wall on every
 * pinned walk.
 */
export function pinnedPrice(
  edge: PinnedEdge,
  avoiding: { avoid?: ReadonlySet<RoomId>; avoidEdges?: ReadonlySet<string> },
  price: (step: PinnedStep) => number | null
): number | null {
  let cost = 0;
  for (const step of edge.steps) {
    if (avoiding.avoid?.has(step.to) === true) return null;
    if (avoiding.avoidEdges?.has(`${step.from}|${step.exit.direction}`) === true) return null;
    const one = price(step);
    if (one === null) return null;
    cost += one;
  }
  return cost;
}

/** A search's pricing with nothing said about what spells are up (`pinnedPrice`), kept per pricing. */
export function spellsUnjudged<P extends { traveller: { spellsUp?: readonly number[] } }>(
  pricing: P,
  kept: WeakMap<P, P>
): P {
  if (pricing.traveller.spellsUp === undefined) return pricing;
  const held = kept.get(pricing);
  if (held !== undefined) return held;
  const { spellsUp: _up, ...traveller } = pricing.traveller;
  const along = { ...pricing, traveller };
  kept.set(pricing, along);
  return along;
}
