/**
 * The route panel's two reads of the way to a room. `Invoke.routeTo` answers
 * the ways the panel opens on, the way itself and the most direct way
 * (`RouteOptions.first`). `Invoke.routeWays` answers those with every other
 * way beside them, a turn of the event loop later, so the first answer has
 * gone out and whatever waits on main is served before the longer plan. Over
 * five routes from Town Square across Paradigm the first read took 1 to 12 ms
 * and the whole one 1 to 119 ms (orohost, 2026-12-11).
 *
 * Either read holds this thread for at most `world.routeReadMainMs`. One that
 * takes longer is planned again on the route worker from plain data
 * (`world/routeRead.ts`), and the panel waits for it while the sockets are
 * read: three reads held the hosted client 8.2 s, 3.1 s and 2.8 s in three
 * hours (2026-12-16 UTC).
 */
import type { CharacterState } from '../../shared/character';
import { Invoke, type SessionId } from '../../shared/ipc';
import type { RoomNickname } from '../../shared/roomNicknames';
import { roomId, unrouted, type RoomId, type Route } from '../../shared/world';
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';
import { tuning } from '../app/tuning';
import type { Transport } from '../host/Host';
import type { ReadPlannedOn, RouteReadPlanned } from '../world/LapPlanner';
import type { RouteReadAnswer, RouteReadAsk } from '../world/routeRead';
import type { RouteOptions } from '../world/WorldGraph';

/** A character's session as a route is read from it. */
interface ReadSession {
  readonly character: Pick<CharacterState, 'room'>;
  /** The walk between two rooms as this character is priced, or why there is none. */
  leg(from: RoomId, to: RoomId, options: RouteOptions): Route | string;
  readonly routeReads: {
    /** `leg` held to `ms` of this thread; null where it took longer. */
    routeWithin(from: RoomId, to: RoomId, options: RouteOptions, ms: number): Route | string | null;
    /** What the same walk is planned with off this thread; null while worldless. */
    routeReadAsk(from: RoomId, to: RoomId, options: RouteOptions): RouteReadAsk | null;
    /** A walk planned off this thread, as `leg` answers one. */
    routeReadDone(answer: RouteReadAnswer, options: RouteOptions): Route;
  };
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
  /**
   * One read handed to the route planner over the character's realm, which
   * says where it planned it (the route worker, or this thread and why); null
   * where there is no planner.
   */
  plan(id: SessionId, ask: RouteReadAsk): Promise<RouteReadPlanned> | null;
  /** Into the character's activity record. */
  record(id: SessionId, text: string): void;
}

/** Where a read handed over was planned, for the activity record. */
function plannedWhere(on: ReadPlannedOn): string {
  switch (on) {
    case 'worker':
      return 'planned on the route worker';
    case 'no-file':
      return 'planned on this thread, the realm having no file for the route worker to read';
    case 'worker-failed':
      return 'planned on this thread, the route worker having failed';
    case 'closing':
      return 'not planned, the client closing';
    default: {
      const unreached: never = on;
      return unreached;
    }
  }
}

export function handleRouteReads(deps: RouteReadHandlerDeps): void {
  /** The walk as `leg` answers it, off this thread once it has held it `world.routeReadMainMs`. */
  const planned = async (
    session: SessionId,
    manager: ReadSession,
    from: RoomId,
    to: RoomId,
    options: RouteOptions
  ): Promise<Route | string> => {
    const reads = manager.routeReads;
    const ms = tuning().world.routeReadMainMs;
    const quick = reads.routeWithin(from, to, options, ms);
    if (quick !== null) return quick;
    const slow = `the way to ${to} took over ${ms} ms to read`;
    const ask = reads.routeReadAsk(from, to, options);
    const out = ask === null ? null : deps.plan(session, ask);
    if (out === null) {
      const why = ask === null ? 'the character has no realm' : 'there is no route planner';
      deps.record(session, `${slow}: planned on this thread, since ${why}`);
      return manager.leg(from, to, options);
    }
    deps.record(session, `${slow}: handed to the route planner`);
    const began = performance.now();
    const { answer, on } = await out;
    const took = Math.round(performance.now() - began);
    deps.record(session, `the way to ${to} ${plannedWhere(on)}, ${took} ms`);
    return reads.routeReadDone(answer, options);
  };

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
    const from = roomId(here.map, here.number);
    const route = await planned(session, manager, from, to, {
      alternatives: true,
      first,
      drawOn: true
    });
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
