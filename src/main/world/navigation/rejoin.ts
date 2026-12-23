/**
 * Where a walk the player chose is joined again after something took the
 * character off it (issue 26): a lever, a shop, a fight, a lost connection,
 * a Stop. Of the rooms the rest of the chosen way passes, the one nearest
 * from here by the router's own price, a later one on a tie, so a character
 * a fight carried on down the way walks on from there. Adding the rest of
 * the way to that price would make the destination the nearest join, and the
 * walk would be a fresh plan. `mudengine-automation` › `parts/walking.md`.
 */
import type { RoomId, RouteStep } from '../../../shared/world';
import type { Traveller } from '../Router';

/** What a join reads of the realm. */
export interface RejoinRealm {
  /** The cheapest walk to each of these rooms, one search for all (`Router.sweepTo`). */
  sweep(
    from: RoomId,
    rooms: ReadonlySet<RoomId>,
    traveller: Traveller
  ): ReadonlyMap<RoomId, { cost: number }>;
}

/**
 * Each room the rest of `steps` from `next` is walked on from, with the step
 * that starts there, and the last room with the length. A room passed twice
 * keeps the earlier step, as progress along the way reads it: joined at the
 * later, a walk would skip the turn off between (a lever room and back).
 */
export function roomsAhead(steps: readonly RouteStep[], next: number): Map<RoomId, number> {
  const ahead = new Map<RoomId, number>();
  for (let at = Math.max(next, 0); at < steps.length; at += 1) {
    if (!ahead.has(steps[at]!.from)) ahead.set(steps[at]!.from, at);
  }
  const end = steps.at(-1);
  if (end !== undefined) ahead.set(end.to, steps.length);
  return ahead;
}

/** The room of `ahead` nearest from `from`, and its step; null where none is reached. */
export function nearestAhead(
  realm: RejoinRealm,
  from: RoomId,
  ahead: ReadonlyMap<RoomId, number>,
  traveller: Traveller
): { room: RoomId; at: number } | null {
  const standing = ahead.get(from);
  if (standing !== undefined) return { room: from, at: standing };
  const costs = realm.sweep(from, new Set(ahead.keys()), traveller);
  let best: { room: RoomId; at: number; cost: number } | null = null;
  for (const [room, at] of ahead) {
    const cost = costs.get(room)?.cost;
    if (cost === undefined || !Number.isFinite(cost)) continue;
    if (best === null || cost < best.cost || (cost === best.cost && at > best.at)) {
      best = { room, at, cost };
    }
  }
  return best === null ? null : { room: best.room, at: best.at };
}
