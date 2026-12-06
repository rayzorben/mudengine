/**
 * The ganghouse a room is part of, read off the world file (`HouseSort`). A
 * house's doors are exits a key of that house opens (`housesOf`, the key's
 * `GHouseItem`). The front door is the one with the open realm on its outer
 * side and a closed set of rooms on its inner side; a vault door has the house
 * on both. The storage rooms are the inner side in the engine's depth-first
 * order from the room past the door, through exits that ask for nothing,
 * never into the shop, and never the rubbish chamber. See
 * `mudengine-automation` › `parts/gear.md` › *Sorting the ganghouse*.
 */
import { tuning } from '../app/tuning';
import { housesOf } from '../../shared/outgrown';
import type { SortRoom } from '../../shared/houseSort';
import {
  roomId,
  type RoomId,
  type WorldExit,
  type WorldItem,
  type WorldRoom
} from '../../shared/world';
import { depthFirst } from './navigation/depthFirst';
import { sweep, type SweepRooms } from './navigation/sweep';

export interface HouseWorld {
  everyRoom(): Iterable<WorldRoom>;
  item(id: number): Pick<WorldItem, 'abilities'> | undefined;
}

export interface Ganghouse {
  /** The house's number on its keys (`GHouseItem`). */
  house: number;
  /** The room outside the front door. */
  entrance: RoomId;
  /** The storage rooms in walking order, the room past the door first. */
  rooms: SortRoom[];
}

/** The realm's word for the chamber that takes rubbish; walked through, never stored in. */
const RUBBISH = /\brubbish\b/i;

/** Tried in this order, so one house always walks the same way (P3). */
const WALK_ORDER = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw', 'u', 'd'];

interface Found extends Ganghouse {
  inside: ReadonlySet<RoomId>;
}

/**
 * The rooms reached from `from` by exits that ask for nothing, never into a
 * shop; null once more than `tuning.houseSort.openRealm` are, which no house
 * has: that is the open realm.
 */
function inside(realm: SweepRooms, from: RoomId): ReadonlySet<RoomId> | null {
  const { openRealm } = tuning().houseSort;
  const reached = sweep(realm, from, {
    lands: 'table',
    portals: false,
    rooms: openRealm,
    walks: (way) => way.direction !== 'portal' && opens(realm, way)
  });
  return reached.size > openRealm ? null : new Set(reached.keys());
}

/** An exit that asks for nothing and does not lead into a shop. */
function opens(realm: SweepRooms, way: Pick<WorldExit, 'requirement' | 'map' | 'room'>): boolean {
  return (
    way.requirement === null && realm.roomsById.get(roomId(way.map, way.room))?.shop === undefined
  );
}

/** Worked out once per realm loaded, on the first ask: every house's front door and its rooms. */
const books = new WeakMap<HouseWorld, readonly Found[]>();

function houseBook(world: HouseWorld): readonly Found[] {
  const kept = books.get(world);
  if (kept !== undefined) return kept;
  const roomsById = new Map<RoomId, WorldRoom>();
  for (const room of world.everyRoom()) roomsById.set(roomId(room.map, room.room), room);
  const realm: SweepRooms = {
    roomsById,
    portalsFrom: () => [],
    beyond: (way) => roomId(way.map, way.room)
  };
  const houseOfKey = new Map<number, number | null>();
  const keyHouse = (key: number): number | null => {
    if (!houseOfKey.has(key)) {
      const houses = new Set(housesOf(world.item(key) ?? {}));
      houseOfKey.set(key, houses.size === 1 ? [...houses][0]! : null);
    }
    return houseOfKey.get(key) ?? null;
  };
  const found: Found[] = [];
  for (const [outer, room] of roomsById) {
    for (const exit of room.exits) {
      const key = exit.requirement?.keyId;
      const house = key === undefined ? null : keyHouse(key);
      if (house === null) continue;
      const first = roomId(exit.map, exit.room);
      const rooms = inside(realm, first);
      // The front door: a closed set of rooms behind it, the open realm before it.
      if (rooms === null || rooms.has(outer) || inside(realm, outer) !== null) continue;
      const order = depthFirst(realm, first, {
        order: WALK_ORDER,
        walks: (way) => opens(realm, way) && rooms.has(roomId(way.map, way.room))
      });
      const storage = order.flatMap((id) => {
        const each = roomsById.get(id);
        return each === undefined || RUBBISH.test(each.name)
          ? []
          : [{ room: id, guarded: each.lair !== undefined }];
      });
      found.push({ house, entrance: outer, rooms: storage, inside: rooms });
    }
  }
  books.set(world, found);
  return found;
}

/** The ganghouse `here` is in, or stands at the front door of; null for any other room. */
export function ganghouseAt(world: HouseWorld, here: RoomId): Ganghouse | null {
  const house = houseBook(world).find((each) => each.inside.has(here) || each.entrance === here);
  return house === undefined
    ? null
    : { house: house.house, entrance: house.entrance, rooms: house.rooms };
}
