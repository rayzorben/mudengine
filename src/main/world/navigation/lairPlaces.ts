/**
 * The places a lair group covers, and which places sit close to each other,
 * worked out on the engine's one sweep (`sweep.ts`) at conversion
 * (`huntIndex.ts`). The world database groups lair rooms by what they make,
 * so one group can be two places far apart, and a monster walks in from a
 * place a few rooms off. `mudengine-world` › `parts/hunting.md`.
 */
import type { RoomId } from '../../../shared/world';
import { sweep, type SweepRooms } from './sweep';

/**
 * A group's rooms as the separate places they make, the largest first: rooms
 * within `apart` moves of one another, by exits and by where a typed phrase
 * takes the character, are one place.
 */
export function lairPlacesOf(
  realm: SweepRooms,
  rooms: readonly RoomId[],
  apart: number
): RoomId[][] {
  const members = new Set(rooms);
  const parent = new Map(rooms.map((room) => [room, room]));
  const find = (room: RoomId): RoomId => {
    let at = room;
    for (let up = parent.get(at); up !== undefined && up !== at; up = parent.get(at)) at = up;
    return at;
  };
  for (const start of rooms) {
    for (const reached of sweep(realm, start, {
      lands: 'table',
      portals: true,
      steps: apart
    }).keys()) {
      if (reached !== start && members.has(reached)) parent.set(find(reached), find(start));
    }
  }
  const places = new Map<RoomId, RoomId[]>();
  for (const room of rooms) {
    const root = find(room);
    const held = places.get(root);
    if (held === undefined) places.set(root, [room]);
    else held.push(room);
  }
  return [...places.values()].sort((a, b) => b.length - a.length);
}

/**
 * For each place, the other places with a room within `near` moves by plain
 * exits, as `[place, moves]`, nearest first.
 */
export function placesNear(
  realm: SweepRooms,
  places: ReadonlyArray<readonly RoomId[]>,
  near: number
): Array<Array<[number, number]>> {
  const placeOf = new Map<RoomId, number>();
  places.forEach((rooms, place) => rooms.forEach((room) => placeOf.set(room, place)));
  return places.map((rooms, self) => {
    const found = new Map<number, number>();
    for (const start of rooms) {
      for (const [reached, moves] of sweep(realm, start, {
        lands: 'table',
        portals: false,
        steps: near
      })) {
        const place = placeOf.get(reached);
        if (place === undefined || place === self) continue;
        if (moves < (found.get(place) ?? Infinity)) found.set(place, moves);
      }
    }
    return [...found.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  });
}
