/**
 * A room walked to in one click, from a row that names it: the palette's
 * *Goto* and *Nearest* rows (todo 70) and the console's right-click menu
 * (todo 28), and the room quick view's *Walk* and *Run*. Planned and walked through `routeTo` and `walkRoute`, the one
 * navigation engine; what cannot be walked unread opens the route panel on the
 * room instead, so a click never does nothing. See `mudengine-ui` › `parts/input.md`.
 */
import type { GameCell } from '@shared/gameMap';
import type { IpcApi, SessionId } from '@shared/ipc';
import { asRoomReference, type WorldRoom } from '@shared/world';

export interface WalkToDeps {
  api: Pick<IpcApi, 'routeTo' | 'walkRoute'>;
  /** The character that walks. */
  session: SessionId;
  /** The route panel, on a room. */
  openRouteOn(room: WorldRoom, search: null): void;
}

/** `run` is *Run it*: auto-combat off before the first step, as the route panel's button does. */
export function walkTo(
  room: WorldRoom,
  { api, session, openRouteOn }: WalkToDeps,
  run?: boolean
): void {
  void api
    .routeTo(session, room.map, room.room)
    .then(async (route) => {
      // Nothing to walk, or nothing that *can* be walked: the panel is
      // where a blocked route states its conditions and where a room
      // already stood in says so, and it is the surface every other
      // room click reaches.
      if (route.blocked || route.steps.length === 0) return route;
      // And a way through what the player keeps out of: the panel is
      // where the way through and the way round are chosen between.
      if (route.keptOut !== undefined) return route;
      // The plan was drawn from here a moment ago. If the character moved
      // since, main answers with a new plan, and the route panel shows it.
      // A plain walk makes the one-argument call every caller's test expects.
      const answer = await (run === true
        ? api.walkRoute(session, route, true)
        : api.walkRoute(session, route));
      return 'started' in answer ? null : route;
    })
    .then((unwalked) => {
      if (unwalked === null) return;
      openRouteOn(room, null);
    })
    .catch(() => {
      // A route that could not be planned at all: the panel says why,
      // rather than a click that does nothing.
      openRouteOn(room, null);
    });
}

/** A room clicked on the game map, walked to; a cell whose id is no `map/room` walks nowhere. */
export function walkToCell(cell: GameCell, deps: WalkToDeps): void {
  const at = asRoomReference(cell.id);
  if (at !== null) walkTo({ map: at.map, room: at.room, name: cell.name, exits: [] }, deps);
}
