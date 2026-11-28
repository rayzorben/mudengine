/**
 * Every room a traveller can walk to from a room, with the fewest moves to
 * each (`Router.withinSteps`), for a reader that asks about a traveller other
 * than the character as it stands: the hunting planner sweeps at higher
 * levels to say which level opens a lair place (`session/HuntPlans.ts`). The
 * character as it stands is `Navigation.withinNow`'s, which keeps its sweeps.
 */
import type { RoomId } from '../../../shared/world';
import type { Traveller, WorldGraph } from '../WorldGraph';

export function reachOf(
  world: Pick<WorldGraph, 'withinSteps'>,
  from: RoomId,
  traveller: Traveller
): ReadonlyMap<RoomId, number> {
  return world.withinSteps(from, Number.POSITIVE_INFINITY, traveller);
}
