/**
 * Where a walk turns off for a lever before it reaches the way the lever
 * opens (todo 20261221-1838-01). The walk otherwise tries the way, is refused
 * and walks out from it to the lever and back (`Levers.fetchLever`). Pulling
 * first saves that round where the way is shut and wastes the turn off where
 * it is already open, so a turn is kept only where `pullFirstPays` says so at
 * `walk.leverOpenChance`. `mudengine-world` › `parts/routing.md`.
 */
import { tuning } from '../../app/tuning';
import { pullFirstPays, type LeverTurn } from '../../../shared/walk';
import {
  edgeKey,
  leverRooms,
  leverSetChain,
  type Direction,
  type RemoteLever,
  type RoomId,
  type RouteStep
} from '../../../shared/world';
import type { Traveller } from '../Router';
import { standingRequirement, type Standing } from './exitFamily';

/** What the turn reads of the realm. */
export interface LeverTurnRealm {
  leversFor(room: RoomId, direction: string): readonly RemoteLever[];
  /** The cheapest walk to each of these rooms, one search for all (`Router.sweepTo`). */
  sweep(
    from: RoomId,
    rooms: ReadonlySet<RoomId>,
    traveller: Traveller
  ): ReadonlyMap<RoomId, { cost: number; moves: number }>;
}

/** The turn's reading of a world that answers both (`WorldGraph`). */
export function leverTurnRealmOf(
  world: Pick<LeverTurnRealm, 'leversFor'> & { sweepTo: LeverTurnRealm['sweep'] }
): LeverTurnRealm {
  return {
    leversFor: (room, direction) => world.leversFor(room, direction),
    sweep: (from, rooms, traveller) => world.sweepTo(from, rooms, traveller)
  };
}

/** The lever rooms a way's levers are pulled in: a set in the realm's order, or alternatives. */
interface LeverPlan {
  /** A set's rooms in order, or each alternative room alone. */
  rooms: RoomId[];
  set: boolean;
}

/**
 * The turns worth making on `steps`, one per way a lever elsewhere opens, for
 * a traveller as it stands. A way this traveller has opened (`opened`) or one
 * a lever in its own room opens has none.
 */
export function leverTurns(
  realm: LeverTurnRealm,
  steps: readonly RouteStep[],
  traveller: Traveller & Standing
): LeverTurn[] {
  const turns: LeverTurn[] = [];
  steps.forEach((step, door) => {
    const plan = leverPlan(realm, step, traveller);
    if (plan === null || door === 0) return;
    const at = turnFor(realm, steps, door, plan, traveller);
    if (at !== null) turns.push({ at, door });
  });
  return turns;
}

/** The levers that open this step from another room, or null where none does. */
function leverPlan(realm: LeverTurnRealm, step: RouteStep, traveller: Standing): LeverPlan | null {
  if (step.direction === 'portal') return null;
  const need = standingRequirement(step.requirement, step.from, step.direction, traveller);
  if (need === null) return null;
  const levers = realm.leversFor(step.from, step.direction);
  if (levers.length === 0) return null;
  const { rooms, everyRoom } = leverRooms(levers, need.actionsNeeded);
  if (!everyRoom) {
    // Pulled where the way is: nothing to turn off for.
    if (rooms.has(step.from)) return null;
    return { rooms: [...rooms.keys()], set: false };
  }
  // A set is walked in the realm's order, as `Levers.runLeverSet` walks it.
  const chain = leverSetChain(need.actions);
  return chain === null ? null : { rooms: chain.map(({ at }) => at), set: true };
}

/**
 * The step to turn off at for `plan`'s levers before `door`, or null where
 * trying the way first costs less on the odds. Counted in moves, since the
 * router's price carries what neither order changes (an unread pack's
 * surcharge on a tomb's way was 200,000 a crossing), along the router's
 * cheapest walks, which keep out of the shut way itself.
 */
function turnFor(
  realm: LeverTurnRealm,
  steps: readonly RouteStep[],
  door: number,
  plan: LeverPlan,
  traveller: Traveller
): number | null {
  const shut = steps[door]!;
  const gate = shut.from;
  const avoidEdges = new Set([
    ...(traveller.avoidEdges ?? []),
    edgeKey(shut.from, shut.direction as Direction)
  ]);
  const around: Traveller = { ...traveller, avoidEdges };
  const moves = (from: RoomId, to: ReadonlySet<RoomId>): ReadonlyMap<RoomId, number> =>
    new Map([...realm.sweep(from, to, around)].map(([room, { moves }]) => [room, moves]));
  const leg = (from: RoomId, to: RoomId): number =>
    from === to ? 0 : (moves(from, new Set([to])).get(to) ?? Infinity);
  // What the walk does today: to the way, refused, out to the levers and back.
  const first = plan.set ? [plan.rooms[0]!] : plan.rooms;
  const reached = realm.sweep(gate, new Set(first), around);
  /*
   * A lever behind a door this character cannot force is priced at the wall
   * and walked to by no errand; asked from every step before the way, each
   * sweep would cross the realm to price it (Mausoleum, 100ms a route).
   */
  const wall = tuning().world.wallCost;
  if (![...reached.values()].some(({ cost }) => cost < wall)) return null;
  const fromGate = new Map([...reached].map(([room, { moves }]) => [room, moves]));
  // From each first lever room to the way: a set's round, or each alternative's way back.
  const after = new Map<RoomId, number>();
  if (plan.set) {
    let round = leg(plan.rooms.at(-1)!, gate);
    for (let at = 1; at < plan.rooms.length; at += 1) {
      round += leg(plan.rooms[at - 1]!, plan.rooms[at]!);
    }
    after.set(plan.rooms[0]!, round);
  } else {
    for (const room of plan.rooms) after.set(room, leg(room, gate));
  }
  const viaLevers = (reach: ReadonlyMap<RoomId, number>): number =>
    Math.min(...first.map((room) => (reach.get(room) ?? Infinity) + after.get(room)!));
  const round = viaLevers(fromGate) + tuning().walk.leverRefusedCost;
  if (!Number.isFinite(round)) return null;

  // Each step before the way is one move along it, so the walk from step `at` to the way is `door - at`.
  let best: { at: number; extra: number } | null = null;
  for (let at = Math.max(0, door - tuning().walk.leverTurnSteps); at < door; at += 1) {
    const extra = viaLevers(moves(steps[at]!.from, new Set(first))) - (door - at);
    if (Number.isFinite(extra) && (best === null || extra < best.extra)) best = { at, extra };
  }
  if (best === null) return null;
  return pullFirstPays(best.extra, round, tuning().walk.leverOpenChance) ? best.at : null;
}
