/**
 * The way a line typed in a room takes: one of its exits, by the direction or
 * by the exit's own words (`go crimson`), or one of the room's commands that
 * moves whoever says it (`jump down`). Read by the MegaMUD path import and by
 * what is readied before the player's own move (`session/RoomAhead.ts`).
 */
import {
  asSpokenDirection,
  commandMoves,
  type RoomCommand,
  type WorldExit,
  type WorldRoom
} from './world';

export type TypedWay = { exit: WorldExit } | { command: RoomCommand };

/** Null for a line that moves nobody from this room, a direction with no exit included. */
export function wayTyped(
  room: Pick<WorldRoom, 'exits' | 'commands'>,
  line: string
): TypedWay | null {
  const text = line.trim().toLowerCase().replace(/\s+/g, ' ');
  if (text.length === 0) return null;
  const direction = asSpokenDirection(text);
  const exit =
    direction !== null
      ? room.exits.find((entry) => entry.direction === direction)
      : room.exits.find((entry) => entry.requirement?.commands?.includes(text));
  if (exit !== undefined) return { exit };
  if (direction !== null) return null;
  const command = room.commands?.find((entry) => commandMoves(entry) && entry.say.includes(text));
  return command === undefined ? null : { command };
}
