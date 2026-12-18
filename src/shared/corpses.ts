/**
 * Where this character's corpses lie (the user, 2026-11-30).
 *
 * A death leaves a corpse in the room the character stood in, and every map
 * wears a gravestone on each. It goes when one of the items the character died
 * holding is taken in that room, or `corpse.hours` after the character is
 * first seen outside the room it woke in (the user, 2026-12-18). Every death is kept,
 * one per room, in the character's record (`Belongings`), so a restart keeps
 * them. A death in a room the client could not place is not kept: there is
 * nowhere to draw it. Pure and dependency-free like all of `shared/`.
 */
import type { Room } from './character';
import { certainRoom } from './descriptions';
import { sameItem } from './items';
import { roomId, type RoomId } from './world';

/** One corpse: the room's realm numbers and printed name, and when the character died there. */
export interface Corpse {
  map: number;
  room: number;
  name: string | null;
  at: number;
  /** What the character died holding, one name a copy, or null where the pack was never listed. */
  gear: readonly string[] | null;
  /** The first room the character was placed in after the death, not the corpse's, or null before. */
  wokeIn: RoomId | null;
  /** When the character was first placed outside `wokeIn`, or null before: the hours count from here. */
  movedAt: number | null;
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

/** A death in `room` holding `gear`: its corpse added, replacing an older one there. Unchanged where unplaced. */
export function withCorpse(
  corpses: Corpses,
  room: Placed,
  gear: readonly string[] | null,
  at: number
): Corpses {
  if (room.map === null || room.number === null) return corpses;
  const corpse: Corpse = {
    map: room.map,
    room: room.number,
    name: room.name,
    at,
    gear,
    wokeIn: null,
    movedAt: null
  };
  return [...corpses.filter((held) => !inRoom(held, room)), corpse];
}

/**
 * A corpse with the character placed in `here` at `at`: the first room
 * outside the corpse's is where the realm woke the dead, and the first after
 * that starts its hours. The same corpse where neither moved.
 */
function counted(corpse: Corpse, here: RoomId, at: number): Corpse {
  if (corpse.movedAt !== null || here === roomId(corpse.map, corpse.room)) return corpse;
  if (corpse.wokeIn === null) return { ...corpse, wokeIn: here };
  return here === corpse.wokeIn ? corpse : { ...corpse, movedAt: at };
}

/**
 * The corpses with the character in `room` at `at`, each held `lastMs` from
 * the character's first move out of the room it woke in, and a corpse held
 * that long gone. A room the state only guesses at (`certainRoom`) starts
 * nothing. The same list where nothing moved.
 */
export function corpsesLeft(corpses: Corpses, room: Room, at: number, lastMs: number): Corpses {
  if (corpses.length === 0) return corpses;
  const here = certainRoom(room)?.room ?? null;
  const started = here === null ? corpses : corpses.map((corpse) => counted(corpse, here, at));
  const left = started.filter((corpse) => corpse.movedAt === null || at - corpse.movedAt < lastMs);
  return left.length === corpses.length && left.every((corpse, i) => corpse === corpses[i])
    ? corpses
    : left;
}

/** `corpsesLeft` applied to a state: the same state where nothing moved. */
export function withCorpsesLeft<S extends { corpses: Corpses; room: Room }>(
  s: S,
  at: number,
  lastMs: number
): S {
  const corpses = corpsesLeft(s.corpses, s.room, at, lastMs);
  return corpses === s.corpses ? s : { ...s, corpses };
}

/**
 * The corpses once `item` was taken in `room`: the one there goes when the
 * character died holding it. A corpse whose pack was never listed, or a room
 * the state only guesses at, keeps its gravestone until its hours run out.
 */
export function corpsesAfterTaking(corpses: Corpses, room: Room, item: string): Corpses {
  if (certainRoom(room) === null) return corpses;
  const gathered = (corpse: Corpse): boolean =>
    inRoom(corpse, room) && corpse.gear?.some((name) => sameItem(name, item)) === true;
  return corpses.some(gathered) ? corpses.filter((corpse) => !gathered(corpse)) : corpses;
}

/** The rooms the map marks. */
export function corpseRooms(corpses: Corpses): RoomId[] {
  return corpses.map((corpse) => roomId(corpse.map, corpse.room));
}

/** The corpses as the activity log writes them: each room, and when its hours started. */
export function corpsesText(corpses: Corpses): string {
  if (corpses.length === 0) return 'none';
  return corpses
    .map((corpse) => {
      const room = roomId(corpse.map, corpse.room);
      return corpse.movedAt === null
        ? room
        : `${room} from ${new Date(corpse.movedAt).toISOString()}`;
    })
    .join(' ');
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
    Number.isFinite(corpse.at) &&
    (corpse.gear === null ||
      (Array.isArray(corpse.gear) && corpse.gear.every((name) => typeof name === 'string'))) &&
    (corpse.wokeIn === null || typeof corpse.wokeIn === 'string') &&
    (corpse.movedAt === null ||
      (typeof corpse.movedAt === 'number' && Number.isFinite(corpse.movedAt)))
  );
}
