/**
 * `@get-all`'s work and the typed `get all`'s (todo 83): one `get` per item
 * the room listing names, each copy of a counted row (`3 etched adamant
 * warhammer`) its own, up to `max` (`automation.remotes.maxGets`), each handed
 * to the caller's way of sending it. Never a literal `get all`: GreaterMUD
 * reads `all` as an item's name (`GetCommand.cs`), and MajorMUD takes no count
 * before a name (the user, 2026-12-21). Beside `restoreKit`, its `equip all`
 * twin; each caller words its own notices.
 */
import type { CharacterState } from '../../shared/character';

export interface Taken {
  /** How many `get`s went to `send`. */
  sent: number;
  /** How many items the room listing names, each copy counted. */
  listed: number;
  /** The cap the `get`s were held to. */
  max: number;
}

export function takeFloor(
  state: CharacterState,
  max: number,
  /** `copy` counts from 1 within one name, so a caller keying its sends keeps them apart. */
  send: (command: string, copy: number) => void
): Taken {
  // The names, because `get` takes a name.
  const gets = state.room.items.flatMap((item) =>
    Array.from({ length: item.count ?? 1 }, (_, at) => ({ name: item.name, copy: at + 1 }))
  );
  const taken = gets.slice(0, max);
  for (const { name, copy } of taken) send(`get ${name}`, copy);
  return { sent: taken.length, listed: gets.length, max };
}
