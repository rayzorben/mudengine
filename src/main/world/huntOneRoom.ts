/**
 * A hunting ground that is one room and no lair, as the lair row the
 * simulator prices (`src/shared/huntData.ts`): a room's own monster, written
 * into the header's `hunt` at conversion (`huntIndex.ts`), and a room a
 * session timed refilling, made while it plays. One room holding one
 * monster, with no walk to a second lair and no lair place near it.
 * See `mudengine-world` › `parts/hunting.md`.
 */
import type { HuntLair, HuntOneRoom } from '../../shared/huntData';
import { roomId } from '../../shared/world';

/** The room a one-room ground is. */
export interface GroundRoom {
  readonly map: number;
  readonly room: number;
  readonly name: string;
}

/** What `HuntLair.g` opens with for each kind, so an id says which kind it is. */
const PREFIX: Record<HuntOneRoom, string> = { resident: 'npc', seen: 'seen' };

/** The row as the conversion writes it: the walk a loop gives a place is found at load. */
function oneRoom(
  via: HuntOneRoom,
  room: GroundRoom,
  mobs: readonly number[],
  delay: number
): Omit<HuntLair, 'lw'> {
  return {
    g: `${PREFIX[via]}-${room.map}-${room.room}`,
    via,
    name: room.name,
    names: [room.name],
    mobs,
    n: 1,
    delay,
    walk: 0,
    maxes: [[1, 1]],
    delays: [[delay, 1]],
    rs: [roomId(room.map, room.room)],
    near: []
  };
}

/**
 * The room of a monster `Rooms.NPC` places. It comes back its own
 * `RegenTime` after the kill, hours the server reads as `Regen × 60` minutes
 * (`NPCRegenSlot`, `RegenSlot.cs:144-215`), and the room's `Delay` plays no part.
 */
export const residentLair = (room: GroundRoom, monster: number, hours: number) =>
  oneRoom('resident', room, [monster], hours * 60);

/** A room with no lair that was timed refilling, with the monsters seen there and its clock in minutes. */
export const seenLair = (
  room: GroundRoom,
  monsters: readonly number[],
  delayMinutes: number
): HuntLair => ({ ...oneRoom('seen', room, monsters, delayMinutes), lw: 0 });
