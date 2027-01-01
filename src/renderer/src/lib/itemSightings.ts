/**
 * An item's sightings as the Seen face lists them: one row per room name, since
 * a gang house prints one name for many rooms, with every room behind it. Pure.
 */
import type { ItemSeen } from '@shared/itemSeen';
import type { RoomId } from '@shared/world';

/** One room, and everything seen in it, newest first. */
export interface RoomSeen {
  room: RoomId;
  sightings: readonly ItemSeen[];
}

/** One room name, newest room first. */
export interface PlaceSeen {
  name: string;
  /** The newest sighting under the name. */
  newest: ItemSeen;
  rooms: readonly RoomSeen[];
}

/** What was seen in each room, in the order given, which is newest first. */
function byRoom(seen: readonly ItemSeen[]): Map<RoomId, [ItemSeen, ...ItemSeen[]]> {
  const rooms = new Map<RoomId, [ItemSeen, ...ItemSeen[]]>();
  for (const sighting of seen) {
    const room = rooms.get(sighting.room);
    if (room === undefined) rooms.set(sighting.room, [sighting]);
    else room.push(sighting);
  }
  return rooms;
}

/**
 * The places an item was seen in, newest first. By room before by name: a
 * shop's shelf goes by the shop's name and its floor by the room's, and the two
 * are one room, named here as its newest sighting names it.
 */
export function placesSeen(seen: readonly ItemSeen[]): PlaceSeen[] {
  const places = new Map<string, { newest: ItemSeen; rooms: RoomSeen[] }>();
  for (const [room, sightings] of byRoom(seen)) {
    const [newest] = sightings;
    const place = places.get(newest.roomName);
    if (place === undefined) {
      places.set(newest.roomName, { newest, rooms: [{ room, sightings }] });
    } else {
      place.rooms.push({ room, sightings });
    }
  }
  return [...places].map(([name, place]) => ({ name, ...place }));
}

/** How many rooms an item was seen in; one seen on a floor and by searching is one. */
export function roomsSeen(seen: readonly ItemSeen[]): number {
  return byRoom(seen).size;
}
