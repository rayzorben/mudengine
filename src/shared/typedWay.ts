/**
 * The way a line typed in a room takes: one of its exits, by the direction or
 * by the exit's own words (`go crimson`), or one of the room's commands that
 * moves whoever says it (`jump down`). Read by the MegaMUD path import and by
 * what is readied before the player's own move (`session/RoomAhead.ts`).
 */
import {
  asSpokenDirection,
  commandMoves,
  phraseKey,
  type Direction,
  type RoomCommand,
  type WorldExit,
  type WorldRoom
} from './world';

export type TypedWay = { exit: WorldExit } | { command: RoomCommand };

/**
 * The direction of the one exit of `here` whose own words are the whole typed
 * line, or null: none, or two exits in different directions. The parser asks
 * this as a command goes out, to credit the room that answers it.
 */
export function exitTyped(here: Pick<WorldRoom, 'exits'>, command: string): Direction | null {
  const typed = phraseKey(command);
  if (typed.length === 0) return null;

  let found: Direction | null = null;
  for (const exit of here.exits) {
    const accepts = exit.requirement?.commands ?? [];
    if (!accepts.some((phrase) => phraseKey(phrase) === typed)) continue;
    // A second match is an ambiguity, not a better answer.
    if (found !== null && found !== exit.direction) return null;
    found = exit.direction as Direction;
  }
  return found;
}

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
