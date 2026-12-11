/**
 * What the room's `You notice ... here.` line lists that is not an item (the
 * realm's handoff to client developers, 2026-12-06, sections 4.2 and 5.1; no
 * capture until the test realm opens, 2026-12-20).
 *
 * A boss's drops go into a `lootbox for <Name>` per player, emptied with
 * `collect` the way a `corpse of <Name>` is emptied with `recover`. Some town
 * rooms end the line with `Adventurer's Board`. `get` answers `You don't see
 * ... here.` for all three.
 */

const NOT_ITEMS = /^(?:corpse of \w+|lootbox for \w+|Adventurer's Board)$/i;

/** Whether a floor entry is a corpse, a lootbox or the board: listed with the items, taken by no `get`. */
export function notAnItem(entry: string): boolean {
  return NOT_ITEMS.test(entry.trim());
}

/** The command that empties one lootbox, by its full name so no other box matches. */
export function collectCommand(owner: string): string {
  return `collect lootbox for ${owner.toLowerCase()}`;
}
