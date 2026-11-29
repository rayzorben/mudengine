/**
 * The simulator's data for one realm and one shelf of loops: the realm's
 * tables (`huntTables.ts`) with each loop as the lair rooms its lap passes,
 * each lair place with the walk between two lairs on the loop that covers
 * it, and what a session learned while playing (`HuntExtra`). The laps are
 * the lap index's (`lapIndex.ts`), planned as the running lap is, so a loop
 * is priced on the rooms the character will walk.
 */
import { isLairGroup, type HuntData, type HuntLair, type HuntLoop } from '../../shared/huntData';
import type { Loop } from '../../shared/loops';
import type { BuiltHunt } from './huntIndex';
import type { Lap } from './lapIndex';

/** A loop on the shelf with its planned lap; `file` is MegaMUD's path file where it came from one. */
export interface ShelfLap {
  readonly name: string;
  readonly file: string;
  readonly lap: Lap;
  /** The loop as it is filed, which a hunt runs as it stands. */
  readonly loop: Loop;
}

/**
 * What a session adds to its realm's tables: the rooms it timed refilling
 * with no lair, as one-room rows (`seenLair`), and the refill it timed for a
 * row, in minutes by `HuntLair.g`, which outranks the stated delay.
 */
export interface HuntExtra {
  readonly lairs: readonly HuntLair[];
  readonly delays: Readonly<Record<string, number>>;
}

/** A session that has learned nothing. */
export const NO_HUNT_EXTRA: HuntExtra = Object.freeze({
  lairs: Object.freeze([]),
  delays: Object.freeze({})
});

const round2 = (value: number): number => Math.round(value * 100) / 100;
const lairRoomsOf = (loop: HuntLoop): number =>
  Object.values(loop.groups).reduce((rooms, n) => rooms + n, 0);

/** The lair rooms each loop passes, by place. */
export function huntLoopsOf(tables: BuiltHunt, shelf: readonly ShelfLap[]): HuntLoop[] {
  const placeOf = new Map<string, string>();
  // Lair groups alone: a lap is priced on its lair rooms, and a room's own monster shares its room with one.
  for (const lair of tables.lairs) {
    if (!isLairGroup(lair)) continue;
    for (const room of lair.rs) placeOf.set(room, lair.g);
  }
  return shelf.map(({ name, file, lap }) => {
    const groups: Record<string, number> = {};
    for (const room of lap.rooms) {
      const place = placeOf.get(room);
      if (place !== undefined) groups[place] = (groups[place] ?? 0) + 1;
    }
    return { name, file, steps: lap.steps, groups };
  });
}

/**
 * The tables with these loops. A place's walk is the recorded steps shared
 * over the lair rooms of the loop that passes at least half of it, most of
 * its rooms first and then the loop that spends least of itself elsewhere.
 * The database's own figure is the distance to the nearest lair, which a loop
 * does not walk (Rayzor on TUBELOOP: 4.4 rooms a lair in the log, 2.1 there).
 * The session's rows go after the tables', whose `near` counts from the
 * start, and a timed refill makes the row one class of rooms on that clock.
 */
export function huntDataOf(
  tables: BuiltHunt,
  loops: readonly HuntLoop[],
  extra: HuntExtra
): HuntData {
  const sized = loops.map((loop) => ({ loop, lairRooms: lairRoomsOf(loop) }));
  const lairs = tables.lairs.map((lair) => {
    const cover = sized
      .filter(
        ({ loop, lairRooms }) => (loop.groups[lair.g] ?? 0) * 2 >= lair.rs.length && lairRooms > 0
      )
      .sort(
        (a, b) =>
          (b.loop.groups[lair.g] ?? 0) - (a.loop.groups[lair.g] ?? 0) || a.lairRooms - b.lairRooms
      )[0];
    return { ...lair, lw: cover === undefined ? 0 : round2(cover.loop.steps / cover.lairRooms) };
  });
  const timed = (lair: HuntLair): HuntLair => {
    const delay = extra.delays[lair.g];
    return delay === undefined ? lair : { ...lair, delay, delays: [[delay, lair.n]] };
  };
  return { ...tables, lairs: [...lairs, ...extra.lairs].map(timed), loops };
}
