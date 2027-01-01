/**
 * Which of a lookup's items a name the client recorded is: a floor's, a shelf's,
 * a search's (`itemSeen`) or a player's worn gear (`itemWorn`). See
 * `mudengine-world` › `parts/lore.md` › *What lies on a floor is kept per realm*.
 */
import { sameItem } from '../../shared/items';
import type { WorldItem } from '../../shared/world';

/** What the match reads of the realm; `WorldGraph` is one. */
export interface SeenWorld {
  itemIdNamed(name: string): number | null;
}

/**
 * The rows a recorded name is, among `items`.
 *
 * A recorded name is the item when it is the same spelling, or when the
 * realm's index settles it to the item's row (a plural the index confirms,
 * `Catalogue.itemIdNamed`). Several rows sharing a name are each answered,
 * since the wire never said which row it was.
 */
export function itemMatcher(
  items: readonly Pick<WorldItem, 'id' | 'name'>[],
  world: SeenWorld
): (name: string) => readonly number[] {
  // A record of thousands of rows repeats its names; each is matched once.
  const matched = new Map<string, number[]>();
  return (name) => {
    const kept = matched.get(name);
    if (kept !== undefined) return kept;
    const row = world.itemIdNamed(name);
    const ids = items
      .filter((item) => sameItem(name, item.name) || row === item.id)
      .map((item) => item.id);
    matched.set(name, ids);
    return ids;
  };
}
