/**
 * The room a `@where` answer with no address stands for (MegaMUD's answer, or
 * a client whose room is not placed): the rooms within `party.comebackRooms`
 * unobstructed steps of this character, its own included, that carry the name
 * and whose exits the answer's fit (`fitsExits`). One is the answer. Several
 * are said and none is picked, and so is none at all.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import type { NoticeSink } from '../../shared/decisionSettings';
import { roomNameKey, type Direction, type RoomId, type Route } from '../../shared/world';
import { fitsExits } from '../world/resolve';
import type { WorldGraph } from '../world/WorldGraph';
import { COMEBACK } from './ComeBack';

export interface DescribedRoomPort {
  world(): Pick<WorldGraph, 'byId'> | undefined;
  /** Where this character stands, or null while unplaced. */
  here(): RoomId | null;
  /** `Errands.nearestRoom`: asks `want` of each room within `steps`, nearest first, until one is taken. */
  nearestRoom(want: (room: RoomId) => boolean, steps: number): Route | null;
  /** `party.comebackRooms`. */
  rooms(): number;
  notice: NoticeSink;
}

/** How many candidates a notice names before it counts the rest. */
const NAMED = 5;

export function describedRoom(
  port: DescribedRoomPort,
  who: string,
  name: string,
  exits: readonly Direction[] | null
): RoomId | null {
  const world = port.world();
  const here = port.here();
  const rooms = port.rooms();
  if (world === undefined || here === null || rooms <= 0) {
    const said = { who, room: name };
    const why =
      world === undefined
        ? t('session.remotes.describedNoWorld', said)
        : here === null
          ? t('session.remotes.describedUnplaced', said)
          : t('session.remotes.describedNoWalkBack', said);
    port.notice(why, COMEBACK);
    return null;
  }
  const wanted = roomNameKey(name);
  const fits = (id: RoomId): boolean => {
    const room = world.byId(id);
    return (
      room !== undefined &&
      roomNameKey(room.name) === wanted &&
      (exits === null || fitsExits(exits, room))
    );
  };
  const found: RoomId[] = fits(here) ? [here] : [];
  // Every room in reach is asked and none is taken, so the sweep runs to `rooms` steps.
  port.nearestRoom((id) => {
    if (fits(id)) found.push(id);
    return false;
  }, rooms);
  if (found.length === 1) return found[0]!;
  if (found.length === 0) {
    port.notice(t('session.remotes.describedNowhere', { who, room: name, rooms }), COMEBACK);
    return null;
  }
  const more = found.length - NAMED;
  const candidates = found.slice(0, NAMED).join(', ');
  port.notice(
    more > 0
      ? t('session.remotes.describedSeveralMore', { who, room: name, candidates, more })
      : t('session.remotes.describedSeveral', { who, room: name, candidates }),
    COMEBACK
  );
  return null;
}
