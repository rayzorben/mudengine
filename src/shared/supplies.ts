/**
 * The arithmetic behind the supplies list, shared by the errand in main and
 * the Self card in the renderer so the two cannot count differently.
 */
import type { CharacterState } from './character';
import { settledSupply, type SuppliesConfig, type SupplyItem } from './packConfig';
import { bareName } from './items';
import { nameAnswersTo, type RoomId } from './world';

/**
 * How many of `name` the pack holds, counted the way the server matches a
 * typed name (`nameAnswersTo`): `torch` finds every torch, lit or spare, and
 * `scroll of minor` finds the scroll. One per row, because the pack holds
 * instances — a listing's `2 torch` is already two rows. The key ring counts
 * too: `i` lists keys on their own line (`2 black star key`), so a key row read
 * only from the carried list was never held and was picked up off every floor.
 */
export function carriedCount(
  state: CharacterState,
  name: string,
  { unworn = false }: { unworn?: boolean } = {}
): number {
  const typed = bareName(name);
  if (typed.length === 0) return 0;
  let count = 0;
  for (const item of state.inventory.items) {
    if (unworn && item.equipped) continue;
    if (nameAnswersTo(bareName(item.name), typed)) count += 1;
  }
  // `unworn` asks what `hide` would take, and a key on the ring is not in the pack.
  if (unworn) return count;
  for (const key of state.inventory.keys) {
    if (nameAnswersTo(bareName(key), typed)) count += 1;
  }
  return count;
}

/** How many of a row to carry: its maximum, never under its minimum. */
export function stockCeiling(item: Pick<SupplyItem, 'min' | 'max'>): number {
  return Math.max(item.min, item.max);
}

/** Takes a row off this character's supplies list on disk (`FoundSupplies`); whether it was written. */
export interface SupplyListWriter {
  dropSupply(name: string): boolean;
}

/** The row on the list that names this item, by the same matching, or null. */
export function supplyFor(items: readonly SupplyItem[], name: string): SupplyItem | null {
  const typed = bareName(name);
  return items.find((item) => bareName(item.name) === typed) ?? null;
}

/**
 * The list with one row replaced, added or removed, by name.
 *
 * `null` removes; a bought row with no minimum, maximum or shop does nothing
 * and is dropped, though a shop chosen ahead of a minimum is kept. A collected
 * row is kept at a maximum of at least one (`settledSupply`).
 */
export function withSupply(
  items: readonly SupplyItem[],
  name: string,
  row: SupplyItem | null
): SupplyItem[] {
  const typed = bareName(name);
  const rest = items.filter((item) => bareName(item.name) !== typed);
  if (row === null) return rest;
  if (row.buy && row.min <= 0 && row.max <= 0 && row.shop.length === 0) return rest;
  return [...rest, settledSupply(row)];
}

/**
 * The supplies list with a running loop's own rows laid over it
 * (`Loop.supplies`). A row for an item the list already keeps takes the
 * larger minimum and maximum, and the loop's shop where the loop names one;
 * either side buying it makes it bought. Names match as the list matches
 * them (`supplyFor`).
 */
export function withLoopSupplies<T extends { supplies: SuppliesConfig }>(
  config: T,
  rows: readonly SupplyItem[]
): T {
  if (rows.length === 0) return config;
  const own = config.supplies;
  const items = [...own.items];
  for (const row of rows) {
    const was = supplyFor(items, row.name);
    if (was === null) {
      items.push(row);
      continue;
    }
    const named = row.shop.length > 0;
    items[items.indexOf(was)] = settledSupply({
      ...was,
      min: Math.max(was.min, row.min),
      max: Math.max(was.max, row.max),
      shop: named ? row.shop : was.shop,
      at: named ? row.at : was.at,
      buy: was.buy || row.buy,
      doneOnFound: was.doneOnFound && row.doneOnFound
    });
  }
  return { ...config, supplies: { ...own, items } };
}

/** Whether a row leaves the counter to the realm (todo 49): no shop and no room named. */
export function namesNoShop(item: Pick<SupplyItem, 'shop' | 'at'>): boolean {
  return item.at === null && item.shop.trim().length === 0;
}

/**
 * Where a supply row is bought, as the errand asks it (todo 49).
 *
 * `counter` is a shop to walk to: the row's own, or with none named the
 * nearest that sells the item, with how many moves away it is (null for a
 * named shop). `found` is a row no counter sells and a
 * monster drops, filled off the floor by `AutoLoot.stockingUp`. `nowhere` is
 * a row nothing sells or drops, said once. `refused` is a counter that cannot
 * be settled or reached now, tried again after `tuning.supplies.retryMs`.
 */
export type SupplyCounter =
  | { kind: 'counter'; room: RoomId; name: string; moves: number | null }
  | { kind: 'found' }
  | { kind: 'nowhere'; why: string }
  | { kind: 'refused'; why: string };

/** Each supply row's counter, by the row's name, as the Supplies face shows it. */
export type SupplyCounters = Readonly<Record<string, SupplyCounter>>;

/** A row with its stash mark on or off: off leaves the key out, as the file does. */
export function withStashMark(row: SupplyItem, on: boolean): SupplyItem {
  const { stash: _was, ...rest } = row;
  return on ? { ...rest, stash: true } : rest;
}
