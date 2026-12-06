/**
 * An item's row as the ganghouse sort's rules read it (`shared/houseSort.ts`):
 * its kind, slot, armour and weapon codes, charges, `CastsSp`, the classes it
 * is limited to by name, and the most any shop restocks of it at a time
 * (`Shops.Amount-n` on a restocking slot, the realm's supply). See
 * `mudengine-automation` › `parts/gear.md` › *Sorting the ganghouse*.
 */
import { HAZARD_ABILITY } from '../../shared/abilities';
import type { SortRow } from '../../shared/houseSort';
import type { WorldItem } from '../../shared/world';
import type { WorldSupply } from './supply';

export interface SortRowWorld {
  supply(): WorldSupply;
  namedClasses(): Record<number, string>;
}

/** Item id → the most a shop restocks of it at once, built once per realm loaded. */
const shelves = new WeakMap<SortRowWorld, ReadonlyMap<number, number>>();

function shelfBook(world: SortRowWorld): ReadonlyMap<number, number> {
  const kept = shelves.get(world);
  if (kept !== undefined) return kept;
  const book = new Map<number, number>();
  for (const shelf of world.supply().shelves) {
    book.set(shelf.item, Math.max(book.get(shelf.item) ?? 0, shelf.amount));
  }
  shelves.set(world, book);
  return book;
}

export function sortRowOf(world: SortRowWorld, item: WorldItem): SortRow {
  const classes = world.namedClasses();
  return {
    kind: item.kind ?? null,
    worn: item.worn ?? null,
    armourKind: item.armour?.kind ?? null,
    weaponKind: item.weapon?.kind ?? null,
    weaponMax: item.weapon?.max ?? null,
    uses: item.uses ?? null,
    castsSpell: (item.abilities ?? []).some(([id]) => id === HAZARD_ABILITY.castsSpell),
    classes: (item.classes ?? []).flatMap((id) => {
      const name = classes[id];
      return name === undefined ? [] : [name.toLowerCase()];
    }),
    shelfMax: shelfBook(world).get(item.id) ?? 0
  };
}
