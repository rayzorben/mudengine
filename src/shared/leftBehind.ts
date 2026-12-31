/**
 * What a character left in rooms, as the Inventory card's Left Behind face
 * lists it: the hidden items (`stash.ts`) and the death piles
 * (`deathPile.ts`), a block a room, and what it holds of other players'
 * (`heldLoot.ts`), a block a player. The player takes a block or one item off
 * the list by its key, and can have the last one put back. Pure and
 * dependency-free like all of `shared/`.
 */
import { returnedPile, withoutPile, withoutPileItem, type DeathPiles } from './deathPile';
import { heldFor, withoutHeld, type HeldLoot, type HeldLoots } from './heldLoot';
import { stashKey, withHidden, type Stash } from './stash';

export interface LeftBehind {
  stash: Stash;
  deathPiles: DeathPiles;
  heldLoot: HeldLoots;
}

/** What identifies a death's block. A stash room's is `stashKey`, and the two never meet. */
export function pileKey(death: number): string {
  return `death:${death}`;
}

/** What identifies a player's block of what is held for them; null is the pile no list names. */
export function heldKey(player: string | null): string {
  return player === null ? 'held' : `held:${player.toLowerCase()}`;
}

/** The three lists with nothing on them: what a removal took off starts from it. */
const NOTHING: LeftBehind = { stash: [], deathPiles: [], heldLoot: [] };

/** A change to the lists asked of the tracker: the same three where it is none. */
export type LeftBehindChange = (held: LeftBehind) => LeftBehind;

/** The lists after a removal, and what it took off them. */
export interface Removal {
  left: LeftBehind;
  removed: LeftBehind;
}

/** `item` off the block `key`, or the whole block at null; null where no list has it. */
export function withoutLeft(held: LeftBehind, key: string, item: string | null): Removal | null {
  const loot = held.heldLoot.find((each) => heldKey(each.player) === key);
  if (loot !== undefined) return withoutLoot(held, loot, item);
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
      left: { ...held, deathPiles },
      removed: { ...NOTHING, deathPiles: [gone] }
    };
  }
  const gone = held.stash.filter(
    (entry) => stashKey(entry) === key && (item === null || entry.item === item)
  );
  if (gone.length === 0) return null;
  return {
    left: {
      ...held,
      stash: held.stash.filter((entry) => !gone.includes(entry))
    },
    removed: { ...NOTHING, stash: gone }
  };
}

/** What is held for one player, or one item of it, kept instead of given back. */
function withoutLoot(held: LeftBehind, loot: HeldLoot, item: string | null): Removal | null {
  const kept = loot.items.filter(
    (entry) => entry.held > 0 && (item === null || entry.name === item)
  );
  if (kept.length === 0) return null;
  const counted = kept.map(({ name, coin, held: count }) => ({ name, coin, count }));
  const heldLoot = withoutHeld(held.heldLoot, loot.player, counted, false);
  // A list that went with its last item comes back whole, with what was never picked up.
  const gone = heldFor(heldLoot, loot.player) === undefined ? loot : { ...loot, items: kept };
  return {
    left: { ...held, heldLoot },
    removed: { ...NOTHING, heldLoot: [gone] }
  };
}

/** A removed list's items held again: on the list still there, or the list as it was. */
function reheld(all: HeldLoots, removed: HeldLoot): HeldLoots {
  const now = heldFor(all, removed.player);
  if (now === undefined) return [...all, removed];
  const items = now.items.map((entry) => {
    const back = removed.items.find((each) => each.name === entry.name);
    return back === undefined
      ? entry
      : { ...entry, held: Math.min(entry.got - entry.given, entry.held + back.held) };
  });
  return all.map((each) => (each === now ? { ...now, items } : each));
}

/** The lists with `removed` back on them, beside whatever has been hidden or picked up since. */
export function withReturned(held: LeftBehind, removed: LeftBehind): LeftBehind {
  return {
    stash: removed.stash.reduce(
      (stash, { item, count, at, ...place }) => withHidden(stash, place, item, count, at),
      held.stash
    ),
    deathPiles: removed.deathPiles.reduce(returnedPile, held.deathPiles),
    heldLoot: removed.heldLoot.reduce(reheld, held.heldLoot)
  };
}
