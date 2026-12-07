/**
 * How a line typed in a room search field is read, before anything is
 * searched. Main searches by it (`world/roomSearch.ts`) and the Map card's
 * field says it beside the caret, so both read a line the same way.
 *
 * A number then words is a name on that map, `12 alley`. It is also still a
 * name: a room can be called `3 Bears Inn`, so the search lists that map's
 * rooms first and the whole line's matches after them.
 */
import { asRoomReference, type RoomReference } from './world';

export type RoomQuery =
  /** `12/1075`, `12 1075`: that room alone. */
  | { kind: 'room'; at: RoomReference }
  /** `12 alley`: rooms on map 12 named so, ahead of the line read as a name. */
  | { kind: 'onMap'; map: number; text: string }
  | { kind: 'name' };

export function readRoomQuery(query: string): RoomQuery {
  const at = asRoomReference(query);
  if (at !== null) return { kind: 'room', at };
  const match = /^(\d+)\s+(\S.*)$/.exec(query.trim());
  const [, digits, text] = match ?? [];
  if (digits === undefined || text === undefined) return { kind: 'name' };
  const map = Number(digits);
  return Number.isSafeInteger(map) ? { kind: 'onMap', map, text } : { kind: 'name' };
}
