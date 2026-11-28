/**
 * The simulator's data for one realm and one shelf of loops: the realm's
 * tables (`huntTables.ts`) with each loop as the lair rooms its lap passes,
 * and each lair place with the walk between two lairs on the loop that covers
 * it. The laps are the lap index's (`lapIndex.ts`), planned as the running
 * lap is, so a loop is priced on the rooms the character will walk.
 */
import type { HuntData, HuntLoop } from '../../shared/huntData';
import type { BuiltHunt } from './huntIndex';
import type { Lap } from './lapIndex';

/** A loop on the shelf with its planned lap; `file` is MegaMUD's path file where it came from one. */
export interface ShelfLap {
  readonly name: string;
  readonly file: string;
  readonly lap: Lap;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const lairRoomsOf = (loop: HuntLoop): number =>
  Object.values(loop.groups).reduce((rooms, n) => rooms + n, 0);

/** The lair rooms each loop passes, by place. */
export function huntLoopsOf(tables: BuiltHunt, shelf: readonly ShelfLap[]): HuntLoop[] {
  const placeOf = new Map<string, string>();
  for (const lair of tables.lairs) for (const room of lair.rs) placeOf.set(room, lair.g);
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
 */
export function huntDataOf(tables: BuiltHunt, loops: readonly HuntLoop[]): HuntData {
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
  return { ...tables, lairs, loops };
}
