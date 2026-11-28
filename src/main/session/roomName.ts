/**
 * A room as a person reads it: the realm's name for it, else its address,
 * which is all there is while no world database is loaded or the room is not
 * in it. One spelling for every sentence that names a room by its id.
 */
import type { RoomId } from '../../shared/world';

/** The one lookup a name needs of the world. */
export interface RoomNames {
  byId(room: RoomId): { name: string } | undefined;
}

export function roomNameOf(world: RoomNames | undefined, room: RoomId): string {
  return world?.byId(room)?.name ?? room;
}
