/**
 * The route panel's two reads of the way to a room. `Invoke.routeTo` answers
 * the ways the panel opens on, the way itself and the most direct way
 * (`RouteOptions.first`). `Invoke.routeWays` answers those with every other
 * way beside them, a turn of the event loop later, so the first answer has
 * gone out and whatever waits on main is served before the longer plan. Over
 * five routes from Town Square across Paradigm the first read took 1 to 12 ms
 * and the whole one 1 to 119 ms (orohost, 2026-12-11).
 */
import type { CharacterState } from '../../shared/character';
import { Invoke, type SessionId } from '../../shared/ipc';
import type { RoomNickname } from '../../shared/roomNicknames';
import { roomId, unrouted, type RoomId, type Route } from '../../shared/world';
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';
import type { Transport } from '../host/Host';
import type { RouteOptions } from '../world/WorldGraph';

/** A character's session as a route is read from it. */
interface ReadSession {
  readonly character: Pick<CharacterState, 'room'>;
  /** The walk between two rooms as this character is priced, or why there is none. */
  leg(from: RoomId, to: RoomId, options: RouteOptions): Route | string;
}

export interface RouteReadHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  /** Whether the character's realm has rooms to route over. */
  hasRooms(id: SessionId): boolean;
  /**
   * The character's session once its room is placed where its realm can say
   * (`Locating`), looked up after the wait; undefined where it is not loaded.
   */
  placed(id: SessionId): Promise<ReadSession | undefined>;
  /** The player's or MegaMUD's name for a room of the character's realm, or null. */
  nameOf(id: SessionId, room: RoomId): RoomNickname | null;
}

export function handleRouteReads(deps: RouteReadHandlerDeps): void {
  const readTo = async (
    session: SessionId,
    map: number,
    room: number,
    first: boolean
  ): Promise<Route> => {
    // The window's word for a room, and a peer's: whole numbers or no route.
    if (!Number.isInteger(map) || !Number.isInteger(room)) {
      return unrouted(t('app.route.invalidPayload'));
    }
    // This character's realm, not the client's: routing against the wrong one
    // sends somebody to a room that does not exist.
    if (!deps.hasRooms(session)) return unrouted(t('app.route.noRealmData'));
    const manager = await deps.placed(session);
    const here = manager?.character.room;
    if (!manager || !here || here.map === null || here.number === null) {
      // Routing from an unknown position would be a guess dressed as a plan.
      return unrouted(t('app.route.unknownRoom'));
    }
    // With the alternatives a reader chooses between: this is the one route
    // planned to be read rather than walked. The session's own statement of
    // what its character costs to move, so a door graded one way on the panel
    // and another way in a loop's leg cannot happen.
    const to = roomId(map, room);
    const route = manager.leg(roomId(here.map, here.number), to, { alternatives: true, first });
    if (typeof route === 'string') return unrouted(route);
    const arrival = deps.nameOf(session, to);
    return arrival === null ? route : { ...route, arrival };
  };

  deps.transport.handle(Invoke.routeTo, (_caller, session: SessionId, map: number, room: number) =>
    readTo(session, map, room, true)
  );
  deps.transport.handle(
    Invoke.routeWays,
    async (_caller, session: SessionId, map: number, room: number) => {
      await nextTurn();
      return readTo(session, map, room, false);
    }
  );
}
