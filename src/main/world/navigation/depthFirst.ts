/**
 * The engine's depth-first order: every room reached from one through the
 * ways a rule allows, the exits of a room tried in a fixed direction order.
 * Where the sweep (`sweep.ts`) answers how far, this answers in what order a
 * walk round them comes to each, each room listed as the walk first comes to
 * it: the ganghouse sort lays its categories out along it (`ganghouses.ts`).
 * Prices nothing. `mudengine-world` › *There is one navigation engine*.
 */
import { roomId, type RoomId, type WorldExit } from '../../../shared/world';
import type { SweepRooms } from './sweep';

export interface DepthFirstRules {
  /** The directions tried, in order; any other comes after them all. */
  readonly order: readonly string[];
  /** Whether to walk this way out. */
  readonly walks: (way: WorldExit) => boolean;
}

/** The rooms reached from `from`, the start first, in the order a depth-first walk comes to them. */
export function depthFirst(
  realm: Pick<SweepRooms, 'roomsById'>,
  from: RoomId,
  rules: DepthFirstRules
): RoomId[] {
  const rank = (direction: string): number => {
    const at = rules.order.indexOf(direction);
    return at === -1 ? rules.order.length : at;
  };
  const order: RoomId[] = [];
  const seen = new Set<RoomId>();
  const visit = (id: RoomId): void => {
    const room = realm.roomsById.get(id);
    if (room === undefined || seen.has(id)) return;
    seen.add(id);
    order.push(id);
    const ways = room.exits.filter(rules.walks);
    ways.sort((a, b) => rank(a.direction) - rank(b.direction));
    for (const way of ways) visit(roomId(way.map, way.room));
  };
  visit(from);
  return order;
}
