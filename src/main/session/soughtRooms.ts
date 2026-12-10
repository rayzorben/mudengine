/**
 * The rooms a way out to a loop's stop does not go round (`Traveller.sought`):
 * those where every monster that may meet the character also waits at the
 * stop, which the lap is walked there to fight. See `mudengine-world` ›
 * `parts/routing.md` › *The way out to a loop does not go round the monsters
 * at its stop*.
 */
import { roomId, type RoomId, type WorldRoom } from '../../shared/world';

/**
 * Whether a room's monsters are all among those at `stop`, by name as
 * `threatsIn` reads them (`Errands.threatsIn`). Each room is read once and
 * kept by the room itself, since the router asks on every edge it relaxes.
 * A stop with no monster, or a room with none, is no such room.
 */
export function soughtRooms(
  threatsIn: (id: RoomId) => readonly string[],
  stop: RoomId
): (room: WorldRoom) => boolean {
  const there = new Set(threatsIn(stop));
  const kept = new WeakMap<WorldRoom, boolean>();
  return (room) => {
    if (there.size === 0) return false;
    const known = kept.get(room);
    if (known !== undefined) return known;
    const here = threatsIn(roomId(room.map, room.room));
    const sought = here.length > 0 && here.every((name) => there.has(name));
    kept.set(room, sought);
    return sought;
  };
}
