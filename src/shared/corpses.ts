/**
 * Where this character's corpses lie (the user, 2026-11-30).
 *
 * A death leaves a corpse in the room the character stood in
 * (`CorpseManager`), and the Map card wears a gravestone on each until the
 * character walks back into that room. Every death is kept, one per room,
 * in the character's record (`Belongings`), so a restart keeps them. A death
 * in a room the client could not place is not kept: there is nowhere to draw
 * it and no room to walk into. Pure and dependency-free like all of `shared/`.
 */
import type { Room } from './character';
import { certainRoom } from './descriptions';
import { roomId, type RoomId } from './world';

/** One corpse: the room's realm numbers and printed name, and when the character died there. */
export interface Corpse {
  map: number;
  room: number;
  name: string | null;
  at: number;
}

export type Corpses = readonly Corpse[];

/** The room as the state placed it. */
interface Placed {
  map: number | null;
  number: number | null;
  name: string | null;
}

const inRoom = (corpse: Corpse, room: Placed): boolean =>
  corpse.map === room.map && corpse.room === room.number;

/** A death in `room`: its corpse added, replacing an older one there. Unchanged where unplaced. */
export function withCorpse(corpses: Corpses, room: Placed, at: number): Corpses {
  if (room.map === null || room.number === null) return corpses;
  const corpse: Corpse = { map: room.map, room: room.number, name: room.name, at };
  return [...corpses.filter((held) => !inRoom(held, room)), corpse];
}

/**
 * The corpses left once the character has moved from `before` into `after`:
 * the one in `after` goes. The same list where the room did not change, so a
 * death, which writes a corpse into the room stood in, keeps it; and where
 * `after` is a pick among rooms of one name, a reckoning or a memory
 * (`certainRoom`), since the record outlives the guess.
 */
export function corpsesLeft(corpses: Corpses, before: Placed, after: Room): Corpses {
  if (corpses.length === 0) return corpses;
  if (before.map === after.map && before.number === after.number) return corpses;
  if (certainRoom(after) === null) return corpses;
  return corpses.some((corpse) => inRoom(corpse, after))
    ? corpses.filter((corpse) => !inRoom(corpse, after))
    : corpses;
}

/** `corpsesLeft` applied to a state that moved from `before`: the same state where nothing went. */
export function withCorpsesLeft<S extends { corpses: Corpses; room: Room }>(
  s: S,
  before: Placed
): S {
  const corpses = corpsesLeft(s.corpses, before, s.room);
  return corpses === s.corpses ? s : { ...s, corpses };
}

/** The rooms the map marks. */
export function corpseRooms(corpses: Corpses): RoomId[] {
  return corpses.map((corpse) => roomId(corpse.map, corpse.room));
}

/** A record read back from disk, for `Belongings`. */
export function isCorpse(value: unknown): value is Corpse {
  if (typeof value !== 'object' || value === null) return false;
  const corpse = value as Partial<Corpse>;
  return (
    Number.isInteger(corpse.map) &&
    Number.isInteger(corpse.room) &&
    (corpse.name === null || typeof corpse.name === 'string') &&
    typeof corpse.at === 'number' &&
    Number.isFinite(corpse.at)
  );
}
