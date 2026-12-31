/**
 * What the room's `You notice ... here.` line lists that is not an item (the
 * realm's handoff to client developers, sections 4.2 and 5.1).
 *
 * A boss's drops go into a `lootbox for <Name>` per player, emptied with
 * `collect` the way a `corpse of <Name>` is emptied with `recover`. Some town
 * rooms end the line with `Adventurer's Board`. `get` answers `You don't see
 * ... here.` for all three.
 */
import { isOwnName } from './players';

const NOT_ITEMS = /^(?:corpse of \w+|lootbox for \w+|Adventurer's Board)$/i;
const LOOTBOX = /^lootbox for (?<owner>\w+)$/i;

/** Whether a floor entry is a corpse, a lootbox or the board: listed with the items, taken by no `get`. */
export function notAnItem(entry: string): boolean {
  return NOT_ITEMS.test(entry.trim());
}

/** One player's lootbox, as the room lists it. */
export function lootboxOf(owner: string): string {
  return `lootbox for ${owner}`;
}

/** Whether text the server echoed back names a lootbox; a refusal drops its last word (`lootbox for`). */
export function isLootbox(text: string): boolean {
  return /^lootbox\b/i.test(text.trim());
}

/** How many of the floor's entries are lootboxes of the character named `self`. */
export function ownLootboxes(
  floor: readonly { name: string; count?: number | null }[],
  self: string | null
): number {
  return floor.reduce((held, entry) => {
    const owner = LOOTBOX.exec(entry.name.trim())?.groups?.['owner'];
    return owner !== undefined && isOwnName(self, owner) ? held + (entry.count ?? 1) : held;
  }, 0);
}

/** The command that empties one lootbox, by its full name so no other box matches. */
export function collectCommand(owner: string): string {
  return `collect ${lootboxOf(owner.toLowerCase())}`;
}
