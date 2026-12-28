/**
 * What the two quest runs (`QuestRunner`, `WeeklyRunner`) both ask before an
 * act: whether there is a way to its room, and how the room lists who is
 * asked. `mudengine-automation` › `parts/errands.md`.
 */
import { t } from '../app/i18n';
import type { CharacterState } from '../../shared/character';
import { mobKey, nameAnswersTo, type RoomId, type Route } from '../../shared/world';

/** The route to an act's room, or why it cannot be walked. */
export function legRoute(
  planner: { routeTo(room: RoomId): Route | string },
  to: RoomId
): Route | string {
  const route = planner.routeTo(to);
  if (typeof route === 'string') return route;
  return route.blocked ? (route.reason ?? t('automation.walk.refusalNoRoute')) : route;
}

/**
 * How the room lists somebody, or null while they are not in it. Answered
 * the way the server answers a typed name (`nameAnswersTo`): the plan says
 * `Tolgard` and the room lists `Master Trader Tolgard`, and what goes on
 * the wire is the room's own spelling.
 */
export function spelledHere(state: CharacterState, who: string): string | null {
  const wanted = mobKey(who);
  const found = state.room.occupants.find(
    (each) => each.kind !== 'player' && nameAnswersTo(mobKey(each.name), wanted)
  );
  return found?.name ?? null;
}
