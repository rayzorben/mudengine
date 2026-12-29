/**
 * The rooms round a resident's own (`Rooms.NPC`) that it can have walked off
 * to, for a hunt that finds its room empty. The server walks a monster after
 * whoever leaves its room (`Follow%`), into rooms of its own group alone, and
 * never over a map change or a hidden exit (`Mob.CanMoveThroughExit`, the
 * source). The export has no group for a room, only the rooms no group reaches
 * (`WorldRoom.noFollow`), so some of these are rooms it cannot stand in.
 * `mudengine-automation` › *A route that needs an item goes and gets it*.
 */
import { tuning } from '../../app/tuning';
import type { RoamedRoom, RoomId, WorldRoom } from '../../../shared/world';
import type { Traveller } from '../Router';
import type { WorldGraph } from '../WorldGraph';
import type { StepOutParts } from './stepOut';
import { roomRound } from './tour';

export interface RoamingParts extends Pick<StepOutParts, 'leg'> {
  world: Pick<WorldGraph, 'byId' | 'residentEntities' | 'withinSteps' | 'sweepTo'> | undefined;
  /** Who walks the round, which its order is priced for. */
  traveller: Traveller;
  /** Whether the character may lose to what lives in a room, unknown odds included. */
  risky(room: RoomId): boolean;
}

/**
 * The nearest `walk.roamRooms` rooms within `walk.roamSteps` moves of `room`,
 * in walking order from it; empty where `mob` is not its resident or stays put.
 * Every leg of the lap through them keeps to rooms the monster could walk: out
 * from `room`, stop to stop, and back.
 */
export function roamedFrom(parts: RoamingParts, room: RoomId, mob: string): RoamedRoom[] {
  const { world, traveller } = parts;
  const home = world?.byId(room);
  if (world === undefined || home === undefined) return [];
  const resident = world.residentEntities(home).find((entity) => entity.name === mob);
  if ((resident?.follows ?? 0) <= 0) return [];

  const { roamSteps, roamRooms, roamExactStops } = tuning().walk;
  const fits = (id: RoomId): boolean => id === room || standsIn(parts, home, id);
  /*
   * Every way out of the rooms in reach steps into the ring one move past them
   * first, so with it and the unfit rooms walled each search ends within a few
   * rooms. Unwalled, a room with no way home was looked for across the realm
   * (a second for the warrior spirit's, 1/2231).
   */
  const out = [...world.withinSteps(room, roamSteps + 1, traveller)];
  const shut = out.filter(([id, moves]) => moves > roamSteps || !fits(id)).map(([id]) => id);
  const kept: Traveller = {
    ...traveller,
    walled: new Set([...(traveller.walled ?? []), ...shut])
  };
  // The sweep comes to the nearest rooms first.
  const near = [...world.withinSteps(room, roamSteps, kept).keys()]
    .filter((id) => id !== room && world.withinSteps(id, 2 * roamSteps, kept).has(room))
    .slice(0, roamRooms);
  const order = roomRound(world, room, near, roamExactStops, kept);

  // The lap's own legs are not walled, so each is read as it will be walked.
  const clear = (from: RoomId, to: RoomId): boolean => {
    const way = parts.leg(from, to);
    return (
      typeof way !== 'string' &&
      !way.blocked &&
      way.steps.every(
        ({ direction, requirement, to: into }) =>
          direction !== 'portal' && requirement?.kind !== 'hidden' && fits(into)
      )
    );
  };
  const lap: RoamedRoom[] = [];
  let last = room;
  for (const id of order?.rooms ?? []) {
    // Each stop has a clear way home, so leaving one out never strands the lap.
    if (!clear(last, id) || !clear(id, room)) continue;
    lap.push({ id, name: world.byId(id)?.name ?? id });
    last = id;
  }
  return lap;
}

/**
 * Whether a room is one to look for the monster in: on its map, and one some
 * group reaches. A room with a resident of its own is left out too, so a hunt
 * for one boss never walks in on the next, and so is a risky one.
 */
function standsIn({ world, risky }: RoamingParts, home: WorldRoom, id: RoomId): boolean {
  const room = world?.byId(id);
  return (
    room !== undefined &&
    room.map === home.map &&
    room.noFollow !== true &&
    room.npcId === undefined &&
    !risky(id)
  );
}
