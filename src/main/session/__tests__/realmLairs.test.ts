import { describe, expect, it } from 'vitest';

import { realmLairs } from '../realmLairs';
import { lairKey, type WorldRoom } from '../../../shared/world';

const room = (number: number, lair?: string): WorldRoom =>
  ({
    map: 1,
    room: number,
    name: `Room ${number}`,
    exits: [],
    ...(lair ? { lair } : {})
  }) as WorldRoom;

/** A world that counts how often its rooms are walked. */
function worldOf(rooms: WorldRoom[]): { everyRoom(): IterableIterator<WorldRoom>; walks: number } {
  const world = {
    walks: 0,
    everyRoom(): IterableIterator<WorldRoom> {
      world.walks += 1;
      return rooms.values();
    }
  };
  return world;
}

/** The walk the kept list replaced: each spawn list at the first room that holds it. */
function walked(rooms: WorldRoom[]): Array<{ key: string; room: WorldRoom }> {
  const seen = new Set<string>();
  return rooms.flatMap((each) => {
    if (each.lair === undefined) return [];
    const key = lairKey(each.lair);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ key, room: each }];
  });
}

describe('realmLairs', () => {
  const rooms = [
    room(1),
    room(2, '(Max 2): 7,'),
    room(3, '(Max 2): 7,'),
    room(4, '(Max 3): 7,'),
    room(5),
    room(6, '(Max 2): 7,9,'),
    room(7, '(Max 3): 7,')
  ];

  it('lists each spawn list once, at the first room that holds it, in the realm’s order', () => {
    const lairs = realmLairs(worldOf(rooms));
    expect(lairs).toEqual(walked(rooms));
    expect(lairs.map((lair) => lair.room.room)).toEqual([2, 4, 6]);
  });

  it('walks a world once, and another world for itself', () => {
    const world = worldOf(rooms);
    const first = realmLairs(world);
    expect(realmLairs(world)).toBe(first);
    expect(world.walks).toBe(1);

    // The realm loaded again is a new world: nothing of the old one answers for it.
    const reloaded = worldOf([room(1, '(Max 1): 3,')]);
    expect(realmLairs(reloaded).map((lair) => lair.room.room)).toEqual([1]);
    expect(reloaded.walks).toBe(1);
    expect(realmLairs(world)).toBe(first);
  });

  it('lists nothing for a realm with no lairs', () => {
    expect(realmLairs(worldOf([room(1), room(2)]))).toEqual([]);
  });
});
