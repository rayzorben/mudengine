/**
 * The auto-sell list (`automation.sell.items`) read and changed one item at a
 * time: by `AutoSell`, which sells what it names, and by the item panel's
 * Auto-sell choice. A row's name is matched as a drop list entry is
 * (`dropListNames`), because the `sell` it leads to is read by the same
 * server rule. `mudengine-automation` › `parts/gear.md`.
 */
import type { CarriedItem, CharacterState } from './character';
import { dropListNames } from './dropList';
import { bareName } from './items';
import type { SellRow, SupplyItem } from './packConfig';
import { stockCeiling, supplyFor } from './supplies';

/** The row that names this thing, the first where several do; null where none does. */
export function sellRowFor(list: readonly SellRow[], name: string): SellRow | null {
  return list.find((row) => dropListNames([row.name], name)) ?? null;
}

/**
 * The list with this thing's row set to keep `keep`, or taken off with null.
 *
 * Setting changes the row that names it already, or adds the realm's
 * spelling, so a second click writes nothing new. Off removes every row the
 * thing answers to, since one left behind would keep selling it.
 */
export function withSold(list: readonly SellRow[], name: string, keep: number | null): SellRow[] {
  if (keep === null) return list.filter((row) => !dropListNames([row.name], name));
  const current = sellRowFor(list, name);
  if (current === null) return [...list, { name: name.trim(), keep }];
  return list.map((row) => (row === current ? { ...row, keep } : row));
}

/** One carried thing the list sells, and how many copies of it. */
export interface SellPick {
  item: CarriedItem;
  count: number;
}

/**
 * What the list sells out of this pack: for each carried name a row answers
 * to, the unworn copies over that row's `keep`. Worn copies are never counted
 * or sold, as for a stash point (`stashPlan`): `sell <name>` takes an unworn
 * copy first and a worn one after. A row naming a prefix several carried
 * names answer to keeps its count of each. A name the supplies list buys is
 * never sold below that row's maximum, or a shop trip would buy it and this
 * sell it back on every lap; a row that only collects keeps nothing, since
 * collecting it to sell is the point.
 */
export function sellPicks(
  state: CharacterState,
  list: readonly SellRow[],
  supplies: readonly SupplyItem[]
): SellPick[] {
  if (list.length === 0) return [];
  const unworn = new Map<string, { item: CarriedItem; count: number }>();
  for (const item of state.inventory.items) {
    if (item.equipped) continue;
    const key = bareName(item.name);
    const held = unworn.get(key);
    if (held === undefined) unworn.set(key, { item, count: 1 });
    else held.count += 1;
  }
  const picks: SellPick[] = [];
  for (const { item, count } of unworn.values()) {
    const row = sellRowFor(list, item.name);
    if (row === null) continue;
    const supplied = supplyFor(supplies, item.name);
    const keep = Math.max(row.keep, supplied?.buy === true ? stockCeiling(supplied) : 0);
    if (count > keep) picks.push({ item, count: count - keep });
  }
  return picks;
}
