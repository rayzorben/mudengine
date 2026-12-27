/**
 * What a character left in rooms, as the Inventory card's Left Behind face
 * lists it: the hidden items (`stash.ts`) and the death piles
 * (`deathPile.ts`), a block a room. The player takes a block or one item off
 * the list by its key, and can have the last one put back. Pure and
 * dependency-free like all of `shared/`.
 */
import { returnedPile, withoutPile, withoutPileItem, type DeathPiles } from './deathPile';
import { stashKey, withHidden, type Stash } from './stash';

export interface LeftBehind {
  stash: Stash;
  deathPiles: DeathPiles;
}

/** What identifies a death's block. A stash room's is `stashKey`, and the two never meet. */
export function pileKey(death: number): string {
  return `death:${death}`;
}

/** A change to the lists asked of the tracker: the same two where it is none. */
export type LeftBehindChange = (held: LeftBehind) => LeftBehind;

/** The lists after a removal, and what it took off them. */
export interface Removal {
  left: LeftBehind;
  removed: LeftBehind;
}

/** `item` off the block `key`, or the whole block at null; null where neither list has it. */
export function withoutLeft(held: LeftBehind, key: string, item: string | null): Removal | null {
  const pile = held.deathPiles.find((each) => pileKey(each.at) === key);
  if (pile !== undefined) {
    const deathPiles =
      item === null
        ? withoutPile(held.deathPiles, pile.at)
        : withoutPileItem(held.deathPiles, pile.at, item);
    if (deathPiles === held.deathPiles) return null;
    // A list that went with its last item comes back whole, with what was picked up off it.
    const gone = deathPiles.some((each) => each.at === pile.at)
      ? { ...pile, items: pile.items.filter((each) => each.name === item) }
      : pile;
    return {
      left: { stash: held.stash, deathPiles },
      removed: { stash: [], deathPiles: [gone] }
    };
  }
  const gone = held.stash.filter(
    (entry) => stashKey(entry) === key && (item === null || entry.item === item)
  );
  if (gone.length === 0) return null;
  return {
    left: {
      stash: held.stash.filter((entry) => !gone.includes(entry)),
      deathPiles: held.deathPiles
    },
    removed: { stash: gone, deathPiles: [] }
  };
}

/** The lists with `removed` back on them, beside whatever has been hidden or picked up since. */
export function withReturned(held: LeftBehind, removed: LeftBehind): LeftBehind {
  return {
    stash: removed.stash.reduce(
      (stash, { item, count, at, ...place }) => withHidden(stash, place, item, count, at),
      held.stash
    ),
    deathPiles: removed.deathPiles.reduce(returnedPile, held.deathPiles)
  };
}
